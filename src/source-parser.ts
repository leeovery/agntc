import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { validRange } from "semver";
import { assertSubpathWithinClone, PathTraversalError } from "./copy-safety.js";
import type { ManifestEntry } from "./manifest.js";

interface RemoteSource {
	owner: string;
	repo: string;
	ref: string | null;
	constraint: string | null;
	manifestKey: string;
	cloneUrl: string;
	/** Repo-relative folder the discovery walk starts at; absent for the root. */
	startPath?: string;
	/**
	 * Set for a URL whose repo was taken as its first two segments though more
	 * followed, with no `.git` or `/-/` to say where it ends: the form a repo in
	 * a subgroup can't be named by.
	 */
	unmarked?: true;
}

interface GitHubShorthandSource extends RemoteSource {
	type: "github-shorthand";
}

interface HttpsUrlSource extends RemoteSource {
	type: "https-url";
}

interface SshUrlSource extends RemoteSource {
	type: "ssh-url";
}

interface TreeUrlSource extends RemoteSource {
	type: "tree-url";
	ref: string;
	constraint: null;
	startPath: string;
}

interface LocalPathSource {
	type: "local-path";
	resolvedPath: string;
	ref: null;
	constraint: null;
	manifestKey: string;
}

export type ParsedSource =
	| GitHubShorthandSource
	| HttpsUrlSource
	| SshUrlSource
	| TreeUrlSource
	| LocalPathSource;

function isLocalPath(input: string): boolean {
	return (
		input.startsWith("./") ||
		input.startsWith("../") ||
		input.startsWith("/") ||
		input.startsWith("~") ||
		input === "." ||
		input === ".."
	);
}

export async function parseSource(raw: string): Promise<ParsedSource> {
	const trimmed = raw.trim();

	if (trimmed === "") {
		throw new Error("source cannot be empty");
	}

	let result: ParsedSource;

	if (isLocalPath(trimmed)) {
		result = await parseLocalPath(trimmed);
	} else if (trimmed.startsWith("https://")) {
		const withoutProtocol = trimmed.slice("https://".length);
		if (hasTreePath(withoutProtocol)) {
			result = parseTreeUrl(trimmed);
		} else {
			result = parseHttpsUrl(trimmed);
		}
	} else if (trimmed.startsWith("git@")) {
		result = parseSshUrl(trimmed);
	} else {
		result = parseGitHubShorthand(trimmed);
	}

	if (result.constraint !== null) {
		validateConstraint(result.constraint);
	}

	return result;
}

/**
 * A local source is the real folder the path leads to, so a linked folder
 * installs and is keyed as the folder it links to.
 */
async function parseLocalPath(input: string): Promise<LocalPathSource> {
	const expanded = input.startsWith("~") ? homedir() + input.slice(1) : input;
	const path = resolve(expanded);
	const resolvedPath = await realDirectory(path);
	if (resolvedPath === null) {
		throw new Error(`Path ${path} does not exist or is not a directory`);
	}

	return {
		type: "local-path",
		resolvedPath,
		ref: null,
		constraint: null,
		manifestKey: resolvedPath,
	};
}

async function realDirectory(path: string): Promise<string | null> {
	try {
		const real = await realpath(path);
		return (await stat(real)).isDirectory() ? real : null;
	} catch {
		return null;
	}
}

function hasTreePath(withoutProtocol: string): boolean {
	// Check if the path portion (after the host) contains /tree/
	const slashIndex = withoutProtocol.indexOf("/");
	if (slashIndex === -1) return false;
	const pathPart = withoutProtocol.slice(slashIndex);
	return pathPart.includes("/tree/") || pathPart.endsWith("/tree/");
}

function parseTreeUrl(input: string): TreeUrlSource {
	const withoutProtocol = input.slice("https://".length);
	const slashIndex = withoutProtocol.indexOf("/");
	const host = withoutProtocol.slice(0, slashIndex);
	const rawPath = withoutProtocol.slice(slashIndex + 1);

	// Reject @ref suffix on tree URLs — only check the path after the hostname,
	// so that authenticated URLs (e.g., https://user@host/...) are not rejected.
	if (rawPath.includes("@")) {
		throw new Error("tree URLs cannot have @ref suffix");
	}

	const treeIndex = rawPath.indexOf("/tree/");
	const ownerRepoPath = rawPath.slice(0, treeIndex);
	const afterTree = rawPath
		.slice(treeIndex + "/tree/".length)
		.replace(/\/+$/, "");

	const repoPath = splitRepoPath(ownerRepoPath);
	if (repoPath === null) {
		throw new Error(
			`invalid tree URL: expected owner/repo before /tree/, got "${ownerRepoPath}"`,
		);
	}
	const { owner, repo, unmarked } = repoPath;

	const afterTreeSegments = afterTree.split("/").filter((s) => s !== "");

	if (afterTreeSegments.length === 0) {
		throw new Error("invalid tree URL: missing ref and path");
	}

	if (afterTreeSegments.length === 1) {
		throw new Error("invalid tree URL: missing path after ref");
	}

	return {
		type: "tree-url",
		owner,
		repo,
		ref: afterTreeSegments[0]!,
		constraint: null,
		manifestKey: `${owner}/${repo}`,
		cloneUrl: `https://${host}/${owner}/${repo}.git`,
		startPath: afterTreeSegments.slice(1).join("/"),
		...(unmarked ? { unmarked } : {}),
	};
}

function parseSshUrl(input: string): SshUrlSource {
	const withoutPrefix = input.slice("git@".length);

	const colonIndex = withoutPrefix.indexOf(":");
	if (colonIndex === -1) {
		throw new Error(
			`invalid SSH URL: expected git@host:owner/repo format, got "${input}"`,
		);
	}

	const host = withoutPrefix.slice(0, colonIndex);
	const afterColon = withoutPrefix.slice(colonIndex + 1);

	if (afterColon === "") {
		throw new Error(`invalid SSH URL: missing owner/repo path in "${input}"`);
	}

	const { urlPart: pathPart, ref: rawRef } = extractRef(afterColon);
	const repoPath = splitRepoPath(pathPart);

	if (repoPath === null) {
		throw new Error(
			`invalid SSH URL: expected owner/repo path, got "${pathPart}"`,
		);
	}

	const { owner, repo } = repoPath;
	const { ref, constraint } = classifyRefOrConstraint(rawRef);

	return {
		type: "ssh-url",
		...repoPath,
		ref,
		constraint,
		manifestKey: `${owner}/${repo}`,
		cloneUrl: `git@${host}:${owner}/${repo}.git`,
	};
}

function parseHttpsUrl(input: string): HttpsUrlSource {
	const withoutProtocol = input.slice("https://".length);

	// The host ends at the first `/`, so a login (`user@host`) stays in it and
	// only an `@` in the path starts the ref.
	const slashIndex = withoutProtocol.indexOf("/");
	if (slashIndex === -1) {
		throw new Error(
			`invalid HTTPS URL: no path segments in "https://${withoutProtocol}"`,
		);
	}

	const host = withoutProtocol.slice(0, slashIndex);
	const { urlPart: rawPathPart, ref: rawRef } = extractRef(
		withoutProtocol.slice(slashIndex + 1),
	);
	const pathPart = rawPathPart.replace(/\/+$/, "");
	const repoPath = splitRepoPath(pathPart);

	if (repoPath === null) {
		throw new Error(
			`invalid HTTPS URL: expected owner/repo path, got "${pathPart}"`,
		);
	}

	const { owner, repo } = repoPath;
	const { ref, constraint } = classifyRefOrConstraint(rawRef);

	return {
		type: "https-url",
		...repoPath,
		ref,
		constraint,
		manifestKey: `${owner}/${repo}`,
		cloneUrl: `https://${host}/${owner}/${repo}.git`,
	};
}

interface RepoPath {
	owner: string;
	repo: string;
	startPath?: string;
	unmarked?: true;
}

/**
 * A URL's path as its repo and the start path in it. The repo ends at the
 * first segment ending `.git`, or before GitLab's `-` separator, whichever
 * comes first; with neither, it is the first two segments, as in
 * `owner/repo/path` shorthand. Its last segment is the repo, those before it
 * (a GitLab group and its subgroups) the owner. Null when either is missing.
 */
function splitRepoPath(pathPart: string): RepoPath | null {
	const segments = pathPart.split("/").filter((s) => s !== "");
	const { repoEnd, pathStart, marked } = repoBounds(segments);
	const names = segments.slice(0, repoEnd);
	const repo = (names.pop() ?? "").replace(/\.git$/, "");
	if (names.length === 0 || repo === "") {
		return null;
	}
	const startPath = segments.slice(pathStart).join("/");
	return {
		owner: names.join("/"),
		repo,
		...(startPath !== "" ? { startPath } : {}),
		...(!marked && segments.length > 2 ? { unmarked: true } : {}),
	};
}

/** A URL path segment that ends the repo: one ending `.git`, or GitLab's `-`. */
function isRepoMarker(segment: string): boolean {
	return segment === "-" || segment.endsWith(".git");
}

/** Where a URL path's repo segments end, and its start path's begin. */
function repoBounds(segments: string[]): {
	repoEnd: number;
	pathStart: number;
	marked: boolean;
} {
	const marker = segments.findIndex(isRepoMarker);
	if (marker === -1) {
		return { repoEnd: 2, pathStart: 2, marked: false };
	}
	const repoEnd = segments[marker] === "-" ? marker : marker + 1;
	return { repoEnd, pathStart: marker + 1, marked: true };
}

function extractRef(input: string): { urlPart: string; ref: string | null } {
	const atIndex = input.indexOf("@");

	if (atIndex === -1) {
		return { urlPart: input, ref: null };
	}

	const ref = input.slice(atIndex + 1);
	if (ref === "") {
		throw new Error("ref cannot be empty when @ is present");
	}

	return { urlPart: input.slice(0, atIndex), ref };
}

function validateConstraint(constraint: string): void {
	if (validRange(constraint) === null) {
		throw new Error(`invalid version constraint: ${constraint}`);
	}
}

function isConstraintPrefix(suffix: string): boolean {
	return suffix.startsWith("^") || suffix.startsWith("~");
}

function classifyRefOrConstraint(rawRef: string | null): {
	ref: string | null;
	constraint: string | null;
} {
	if (rawRef !== null && isConstraintPrefix(rawRef)) {
		return { ref: null, constraint: rawRef };
	}
	return { ref: rawRef, constraint: null };
}

function parseGitHubShorthand(input: string): GitHubShorthandSource {
	const [pathPart, ...refParts] = input.split("@");
	const rawRef = refParts.length > 0 ? refParts.join("@") : null;

	if (rawRef === "") {
		throw new Error("ref cannot be empty when @ is present");
	}

	const [owner = "", repo, ...pathSegments] = pathPart!.split("/");

	if (repo === undefined) {
		throw new Error(
			`source must be in owner/repo[/path] format, got "${pathPart}"`,
		);
	}

	if (owner === "") {
		throw new Error("owner cannot be empty");
	}

	if (repo === "") {
		throw new Error("repo cannot be empty");
	}

	const { ref, constraint } = classifyRefOrConstraint(rawRef);
	const startPath = pathSegments.join("/").replace(/\/+$/, "");

	return {
		type: "github-shorthand",
		owner,
		repo,
		ref,
		constraint,
		manifestKey: `${owner}/${repo}`,
		cloneUrl: `https://github.com/${owner}/${repo}.git`,
		...(startPath !== "" ? { startPath } : {}),
	};
}

export function buildParsedSourceFromKey(
	key: string,
	ref: string | null,
	cloneUrl: string | null,
): ParsedSource {
	const repoPath = repoFromKey(key, cloneUrl);
	const slash = repoPath.lastIndexOf("/");
	const owner = repoPath.slice(0, slash);
	const repo = repoPath.slice(slash + 1);

	if (cloneUrl !== null) {
		return {
			type: "https-url",
			owner,
			repo,
			ref,
			constraint: null,
			manifestKey: repoPath,
			cloneUrl,
		};
	}

	return {
		type: "github-shorthand",
		owner,
		repo,
		ref,
		constraint: null,
		manifestKey: repoPath,
		cloneUrl: `https://github.com/${repoPath}.git`,
	};
}

/**
 * The repo a remote manifest key installs from: as many of its leading
 * segments as its clone URL's path has, so `group/sub/repo/<item>` from a
 * GitLab subgroup is `group/sub/repo`. With no clone URL recorded the entry is
 * GitHub's, from before they were, and its repo is the first two segments.
 */
export function repoFromKey(key: string, cloneUrl: string | null): string {
	return key.split("/").slice(0, repoLength(cloneUrl)).join("/");
}

/** How many segments name a key's repo: its clone URL's path's, else GitHub's two. */
function repoLength(cloneUrl: string | null): number {
	const path = cloneUrl === null ? undefined : splitCloneUrl(cloneUrl)?.path;
	return path === undefined || path === "" ? 2 : path.split("/").length;
}

const URL_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

/**
 * A clone URL's host, as written, and its repo path without `.git`: the path
 * after `https://host/`, or after `git@host:` for an SSH clone. Null for a URL
 * without a host.
 */
export function splitCloneUrl(
	cloneUrl: string,
): { host: string; path: string } | null {
	const scheme = URL_SCHEME.exec(cloneUrl)?.[0];
	const rest = cloneUrl.slice(scheme?.length ?? 0);
	const hostEnd = rest.indexOf(scheme === undefined ? ":" : "/");
	if (hostEnd === -1) {
		return null;
	}
	const path = rest
		.slice(hostEnd + 1)
		.replace(/^\/+|\/+$/g, "")
		.replace(/\.git$/, "");
	return { host: rest.slice(0, hostEnd), path };
}

/**
 * The member basename of a manifest key — its last `/`-segment. For a
 * standalone `owner/repo` key this is the repo name; for an entry from a multi-item repo
 * `owner/repo/<member>` it is `<member>`. The single home of this key→basename
 * transform.
 */
export function memberName(key: string): string {
	return key.split("/").pop()!;
}

export function resolveCloneUrl(parsed: ParsedSource): string {
	if (parsed.type === "local-path") {
		throw new Error("Cannot resolve clone URL for local path source");
	}
	return parsed.cloneUrl;
}

export function deriveCloneUrlFromKey(
	key: string,
	cloneUrl: string | null,
): string {
	return cloneUrl ?? `https://github.com/${repoFromKey(key, null)}.git`;
}

/**
 * The folder a local entry was added from. A local key is that folder's path,
 * plus the item's name for an item recorded with a `sourceSubpath`.
 */
export function localSourceRoot(
	key: string,
	sourceSubpath: string | undefined,
): string {
	return sourceSubpath ? dirname(key) : key;
}

/** The repo-relative path a remote key spells after its repo ({@link repoFromKey}); empty for the repo itself. */
export function keySubpath(key: string, cloneUrl: string | null): string {
	return key.split("/").slice(repoLength(cloneUrl)).join("/");
}

/** Where an entry's item sits in its repo: its recorded path, else the path its key spells. */
export function entryItemPath(
	key: string,
	entry: Pick<ManifestEntry, "sourceSubpath" | "cloneUrl">,
): string {
	return entry.sourceSubpath || keySubpath(key, entry.cloneUrl);
}

/**
 * The source `add` takes to reach a remote key's repo again: `owner/repo`
 * shorthand for GitHub over HTTPS (or no recorded clone URL), else the clone
 * URL, which takes a path and version as shorthand does. A two-segment repo's
 * drops its `.git`; a repo of more, in a GitLab subgroup, keeps it, as only
 * the `.git` says where such a repo ends.
 */
export function addSourceFor(key: string, cloneUrl: string | null): string {
	const repo = repoFromKey(key, cloneUrl);
	const url = cloneUrl?.replace(/\.git$/, "");
	if (url === undefined || url === `https://github.com/${repo}`) {
		return repo;
	}
	return repoLength(cloneUrl) > 2 ? `${url}.git` : url;
}

/** `source[/path][@version]`, the form `add` reads a start path and version in. */
export function locateSource(
	source: string,
	path: string,
	version?: string,
): string {
	const located =
		path === "" ? source : `${markedSource(source, path)}/${path}`;
	return version === undefined ? located : `${located}@${version}`;
}

/**
 * A URL source before a path holding a segment that would end the repo keeps
 * its `.git`, so the repo still ends where it does.
 */
function markedSource(source: string, path: string): string {
	const url = source.startsWith("https://") || source.startsWith("git@");
	return url && !source.endsWith(".git") && path.split("/").some(isRepoMarker)
		? `${source}.git`
		: source;
}

/**
 * The single home of the per-member path-traversal containment guard paired
 * with source-dir resolution — composed by BOTH clone entry points
 * (`reinstallEntry`'s remote branch and the group orchestrator's
 * `reinstallMember`). This is a security invariant (symlink / `../` escape
 * rejection), a preservation constraint rather than a design choice; authoring
 * it once here means a future change to the escape rule or its error mapping
 * provably reaches both entry points instead of silently leaving one unguarded.
 *
 * It runs the lexical guard ({@link assertSubpathWithinClone}) against the whole
 * clone root, then discriminates the outcome: a {@link PathTraversalError} is
 * narrowed to `{ ok: false, message }` (the error's message verbatim, for the
 * caller's clean clone-failed pre-flight abort — no nuke, no copy, install
 * intact), while ANY other error RETHROWS unchanged (never swallowed as a
 * failure result). On success it returns `{ ok: true, sourceDir }`: the
 * recorded `sourceSubpath` below the clone root, else the key's own suffix (a
 * skill keyed by name that lives at `<clone>/skills/<name>` records the
 * former). The guard covers whichever of the two the dir is read from, as a
 * hand-edited key could point outside the clone.
 */
export function resolveGuardedSourceDir(
	cloneRoot: string,
	key: string,
	entry: Pick<ManifestEntry, "sourceSubpath" | "cloneUrl">,
): GuardedSourceDir {
	return guardSourceDir(cloneRoot, entryItemPath(key, entry));
}

export type GuardedSourceDir =
	| { ok: true; sourceDir: string }
	| { ok: false; message: string };

/** `root/path`, unless `path` leads outside `root`. */
export function guardSourceDir(root: string, path: string): GuardedSourceDir {
	try {
		assertSubpathWithinClone(root, path);
	} catch (err) {
		if (err instanceof PathTraversalError) {
			return { ok: false, message: err.message };
		}
		throw err;
	}
	return { ok: true, sourceDir: join(root, path) };
}
