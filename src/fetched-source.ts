import { join } from "node:path";
import type { SourceVersion } from "./add-render.js";
import { offeredItems } from "./choose-items.js";
import { PathTraversalError } from "./copy-safety.js";
import { discover, PackConflictError, StartPathError } from "./discover.js";
import {
	installedFrom,
	isSameSource,
	type SourceId,
	sourceIdOf,
} from "./entry-source.js";
import { reachError } from "./git-clone.js";
import { fetchRemoteTags } from "./git-utils.js";
import { type InstallItem, itemPath, pathLabel } from "./install-item.js";
import type { Manifest, ManifestEntry } from "./manifest.js";
import type { SubjectMessage } from "./message.js";
import { readTag, releasableOf, releasables } from "./release-tags.js";
import { agntcCommand, type ScopeName } from "./scope.js";
import { type ParsedSource, resolveCloneUrl } from "./source-parser.js";
import type { ItemIdentity } from "./summary.js";
import { resolveLatestVersion, resolveVersion } from "./version-resolve.js";

/** A source ready to install from: its files on disk and how it is recorded. */
export interface FetchedSource {
	/** The manifest key prefix: `owner/repo`, or the local path. */
	key: string;
	root: string;
	startPath?: string;
	rootName: string;
	/** The `@ref` or `@constraint` the user typed, for suggested commands. */
	version?: string;
	/** The newest semver tag a remote add with no version typed resolved to. */
	latestRelease?: string;
	ref: string | null;
	commit: string | null;
	cloneUrl: string | null;
	constraint: string | undefined;
	/** The repo to list the tags of and clone at another ref; none for a local source. */
	repo?: TaggedSource;
	/** The repo's tags, where resolving the source listed them. */
	tags?: string[];
	/** Set where each pick resolves its own version and installs from a clone of its own. */
	releases?: Releases;
}

export interface TagResolutionResult {
	parsed: ParsedSource;
	constraint: string | undefined;
	/** The repo's tags, where they were listed. */
	tags?: string[];
	/** Set where releasables sit below the added path, which is then read at the default branch's head. */
	releases?: Releases;
}

/**
 * Where releasables sit below the added path: the source as given and the
 * repo's tags, over which each pick resolves its own version.
 */
export interface Releases {
	given: TaggedSource;
	tags: string[];
}

/** A source whose versions resolve over the repo's tags: a remote one, but for a tree URL, whose ref is given. */
export type TaggedSource = Exclude<
	ParsedSource,
	{ type: "local-path" | "tree-url" }
>;

/** A version resolved: its ref, null to track HEAD, and any constraint it records. */
export interface Resolved {
	ref: string | null;
	constraint: string | undefined;
}

/** A constraint none of an item's tags satisfies. */
export interface Unmet {
	unmet: string;
}

/** What reading a source throws for a path or pack it can't read as asked. */
const ENGINE_ERRORS = [StartPathError, PathTraversalError, PackConflictError];

export function isEngineError(err: unknown): boolean {
	return ENGINE_ERRORS.some((engineError) => err instanceof engineError);
}

/**
 * Versions resolve over the tags of the added path's releasable, its folder
 * tags else the plain tags. Where releasables sit below the added path, a
 * bare add, a constraint or a plain version resolves apart for each pick,
 * the source read at that version's tag where the repo has it, else at the
 * default branch's head; any other ref is read as given.
 */
export async function resolveTagConstraint(
	parsed: ParsedSource,
): Promise<TagResolutionResult> {
	if (parsed.type === "local-path" || parsed.type === "tree-url") {
		return { parsed, constraint: undefined };
	}
	const listed = await listTags(parsed);
	const tags = listed ?? [];
	const known = listed === null ? {} : { tags: listed };
	const given = { ...parsed, ref: heldForm(parsed.ref, tags) };
	const path = given.startPath ?? "";
	if (releasedBelow(tags, path) && resolvesPerPick(given.ref)) {
		return {
			parsed: { ...given, ref: menuRef(given.ref, tags) },
			constraint: undefined,
			...known,
			releases: { given, tags },
		};
	}
	const resolved = resolveOver(given, tags, path);
	if ("unmet" in resolved) {
		throw new Error(noTagsSatisfy(resolved.unmet, given.manifestKey));
	}
	return {
		parsed: { ...given, ref: resolved.ref },
		constraint: resolved.constraint,
		...known,
	};
}

/**
 * A plain version ref as the listing holds it: given without its `v` where
 * only the `v` form is a tag (`0.2.8` for `v0.2.8`), or with it where only
 * the bare form is. Any other ref, a folder's tag included, as given.
 */
function heldForm(ref: string | null, tags: readonly string[]): string | null {
	if (ref === null) {
		return null;
	}
	return forms(ref).find((form) => tags.includes(form)) ?? ref;
}

/** A ref, then, for a plain version, its other form: `v0.2.8` and `0.2.8`, either way round. */
function forms(ref: string): string[] {
	if (readTag(ref)?.folder !== null) {
		return [ref];
	}
	return [ref, ref.startsWith("v") ? ref.slice(1) : `v${ref}`];
}

/** Null where a ref add's listing fails, which mustn't break it: the ref is taken as given. */
function listTags(parsed: TaggedSource): Promise<string[] | null> {
	const listing = listRepoTags(parsed);
	return parsed.ref === null ? listing : listing.catch(() => null);
}

export async function listRepoTags(repo: TaggedSource): Promise<string[]> {
	try {
		return await fetchRemoteTags(resolveCloneUrl(repo));
	} catch (err) {
		throw reachError(repo, err);
	}
}

/** The repo a remote source names, any ref given left behind; a tree URL's too. */
export function repoOf(parsed: ParsedSource): TaggedSource | undefined {
	switch (parsed.type) {
		case "local-path":
			return undefined;
		case "tree-url":
			return { ...parsed, type: "https-url", ref: null };
		default:
			return { ...parsed, ref: null, constraint: null };
	}
}

/** A bare add or a constraint, or a ref holding a plain version: not a branch, a commit or a folder's own tag. */
function resolvesPerPick(ref: string | null): boolean {
	return ref === null || readTag(ref)?.folder === null;
}

/** The ref the menu reads: a plain version given where the repo has it as a tag, else the default branch's head. */
function menuRef(ref: string | null, tags: readonly string[]): string | null {
	return ref !== null && tags.includes(ref) ? ref : null;
}

function releasedBelow(tags: readonly string[], path: string): boolean {
	return [...releasables(tags)].some(
		(folder) => path === "" || folder.startsWith(`${path}/`),
	);
}

/**
 * The version `given` asks for, over the tags of the item at `path`: a bare
 * add's newest stable version with its caret, else HEAD where it has none; a
 * constraint's best match, unmet where none matches; a ref as its releasable's
 * `<folder>/<ref>` where the repo has that tag, else as given.
 */
export function resolveOver(
	given: TaggedSource,
	tags: string[],
	path: string,
): Resolved | Unmet {
	if (given.ref !== null) {
		return { ref: releaseRef(tags, given.ref, path), constraint: undefined };
	}
	if (given.constraint !== null) {
		const match = resolveVersion(given.constraint, tags, path);
		return match === null
			? { unmet: given.constraint }
			: { ref: match.tag, constraint: given.constraint };
	}
	return latestRelease(tags, path);
}

/** The newest stable version over the tags of the item at `path`, with its caret, else HEAD. */
export function latestRelease(tags: string[], path: string): Resolved {
	const latest = resolveLatestVersion(tags, path);
	return latest === null
		? { ref: null, constraint: undefined }
		: { ref: latest.tag, constraint: `^${latest.version}` };
}

/** A ref as the item at `path` reads it: its releasable's tag of it, in whichever form the folder holds a plain version, else as given. */
function releaseRef(
	tags: readonly string[],
	ref: string,
	path: string,
): string {
	const releasable = releasableOf(tags, path);
	if (releasable === null) {
		return ref;
	}
	return (
		forms(ref)
			.map((form) => `${releasable}/${form}`)
			.find((tag) => tags.includes(tag)) ?? ref
	);
}

export function noTagsSatisfy(constraint: string, key: string): string {
	return `No tags satisfy constraint ${constraint} for ${key}`;
}

export function sourceIdOfFetched(src: FetchedSource): SourceId {
	return src.cloneUrl === null
		? { kind: "local", root: src.root, exact: true }
		: { kind: "remote", cloneUrl: src.cloneUrl };
}

export function versionOf({
	ref,
	commit,
	constraint,
}: FetchedSource): SourceVersion {
	return { ref, commit, constraint };
}

/**
 * The item of `kind` at `path` in the source as fetched: the walk from there
 * must give that one item at that very path. Null where it doesn't.
 */
export async function itemAt(
	from: FetchedSource,
	path: string,
	kind: InstallItem["kind"],
	forcePack = false,
): Promise<InstallItem | null> {
	const found = await discover(from.root, {
		startPath: path,
		forcePack,
		rootName: from.rootName,
	}).catch((err: unknown) => {
		if (isEngineError(err)) {
			return null;
		}
		throw err;
	});
	const [item, ...others] = found === null ? [] : offeredItems(found);
	return item !== undefined &&
		others.length === 0 &&
		item.kind === kind &&
		itemPath(item) === path
		? item
		: null;
}

/**
 * Why the item can't install under its key: the entry already there isn't an
 * earlier install of it, being from another repo (keys don't name the host),
 * another type or another path. Replacing that entry is the user's call:
 * remove it, then add, as its remedy says.
 */
export function keyTaken(
	{ key, kind, path }: ItemIdentity,
	src: FetchedSource,
	manifest: Manifest,
	scope: ScopeName,
): SubjectMessage | null {
	const holder = manifest[key];
	if (holder === undefined) {
		return null;
	}
	const type = holder.type ?? "skill";
	const from = installedFrom(key, holder);
	const otherRepo = otherRemoteSource(key, holder, src);
	if (otherRepo === null && type === kind && from === sourcePathOf(path, src)) {
		return null;
	}
	const where = otherRepo ?? pathLabel(from, src.rootName);
	const remove = agntcCommand(scope, "remove", [key]);
	const detail = `already installed from ${where}, as a ${type}`;
	const text = `${key} is ${detail}`;
	return {
		subject: key,
		detail,
		text,
		remedy: {
			lead: "To replace it:",
			steps: [{ command: remove }, { words: "then add again" }],
		},
		plain: `${text}; to replace it: ${remove}, then add again`,
	};
}

/** The clone URL a remote entry was installed from, when it isn't `src`'s repo. */
function otherRemoteSource(
	key: string,
	holder: ManifestEntry,
	src: FetchedSource,
): string | null {
	const held = sourceIdOf(key, holder);
	if (held.kind !== "remote" || src.cloneUrl === null) {
		return null;
	}
	return isSameSource(held, sourceIdOfFetched(src)) ? null : held.cloneUrl;
}

/** Where an item comes from, as `installedFrom` gives it for an entry. */
function sourcePathOf(path: string, src: FetchedSource): string {
	return src.commit === null ? join(src.root, path) : path;
}
