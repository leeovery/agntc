import { join, posix } from "node:path";
import type { SourceVersion } from "./add-render.js";
import { checkFileCollisions } from "./collision-check.js";
import { computeClaims } from "./compute-incoming-files.js";
import { readWith } from "./config.js";
import { errorMessage } from "./errors.js";
import {
	type FetchedSource,
	itemAt,
	keyTaken,
	latestRelease,
	listRepoTags,
	type Resolved,
	versionOf,
} from "./fetched-source.js";
import { clashWith, type KeyedItem, keyItem } from "./install-item.js";
import type { Manifest } from "./manifest.js";
import type { SubjectMessage } from "./message.js";
import type { ScopeName } from "./scope.js";
import { memberName } from "./source-parser.js";
import { joinWithAnd } from "./summary.js";

/** A pack the run installs, and the source root it installs from. */
export interface NamingPack {
	key: string;
	path: string;
	root: string;
}

/** A pack others of its source name to install with them. */
export interface Companion {
	key: string;
	path: string;
	/** The keys of the packs naming it. */
	by: string[];
	/** Why no pack can bring what the path names. */
	refusal?: string;
}

/** A pack added as a local source's root, which has nothing beside it, and what it names. */
export interface Unreached {
	key: string;
	paths: string[];
}

export interface NamedCompanions {
	companions: Companion[];
	unreached: Unreached[];
}

/** What a companion installs from, that it was installed before the run, or why it can't install. */
export type CompanionPlacement =
	| { kind: "ready"; keyed: KeyedItem; src: FetchedSource }
	| { kind: "installed" }
	| { kind: "failed"; reason: string | SubjectMessage };

export interface PlacedCompanion extends Companion {
	placement: CompanionPlacement;
	/** Its own version; a local one has none apart from its source's. */
	version?: SourceVersion;
}

/** Each read of the source by the ref it was read at, or why its clone failed. */
export type Clones = ReadonlyMap<string | null, FetchedSource | string>;

/**
 * The companions `packs` name in their `with`, each path once, in the order
 * named. One of the run's own picks, whose paths are `picked`, is only a pick.
 * A path one pack can't bring but another can is the other's alone.
 */
export async function namedCompanions(
	packs: readonly NamingPack[],
	picked: ReadonlySet<string>,
	src: Pick<FetchedSource, "key" | "commit">,
	onWarn?: (message: string) => void,
): Promise<NamedCompanions> {
	const companions = new Map<string, Companion>();
	const unreached: Unreached[] = [];
	for (const pack of packs) {
		const paths = await readPaths(pack, onWarn);
		if (paths.length > 0 && src.commit === null && pack.path === "") {
			unreached.push({ key: pack.key, paths });
			continue;
		}
		for (const path of paths) {
			const refusal = refusalOf(path, pack.path);
			if (refusal === undefined && picked.has(path)) {
				continue;
			}
			const known = companions.get(path);
			if (known !== undefined && known.refusal === undefined && refusal) {
				continue;
			}
			const by = known?.refusal === refusal ? (known?.by ?? []) : [];
			companions.set(path, {
				key: path === "" ? src.key : `${src.key}/${path}`,
				path,
				by: [...by, pack.key],
				...(refusal === undefined ? {} : { refusal }),
			});
		}
	}
	return { companions: [...companions.values()], unreached };
}

/** The paths a pack's `with` holds, normalised, once each; none, with a warning, where it isn't a list of strings. */
async function readPaths(
	{ key, path, root }: NamingPack,
	onWarn?: (message: string) => void,
): Promise<string[]> {
	const value = await readWith(join(root, path));
	if (value === undefined) {
		return [];
	}
	if (!isStringList(value)) {
		onWarn?.(
			`Ignoring "with" in the agntc.json of ${memberName(key)}: it must be a list of paths`,
		);
		return [];
	}
	return [...new Set(value.map(normalisedPath))];
}

function isStringList(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((each) => typeof each === "string")
	);
}

function normalisedPath(path: string): string {
	const normal = posix.normalize(path);
	return normal === "." || normal === "./"
		? ""
		: normal.replace(/(.)\/+$/, "$1");
}

/** Why `path`, named by the pack at `namer`, can be no companion of it. */
function refusalOf(path: string, namer: string): string | undefined {
	if (path === "") {
		return "an empty path names no pack";
	}
	if (path.startsWith("/") || path === ".." || path.startsWith("../")) {
		return `${path} leads outside the source`;
	}
	if (path === namer) {
		return "a pack can't be its own companion";
	}
	if (namer === "" || path.startsWith(`${namer}/`)) {
		return `${path} is inside the pack that names it`;
	}
	return undefined;
}

/** What finding companions needs of the run. */
export interface PlacingContext {
	src: FetchedSource;
	manifest: Manifest;
	scope: ScopeName;
	/** Clones each ref not cloned yet, giving every read of the source. */
	clone: (refs: readonly (string | null)[]) => Promise<Clones>;
}

/**
 * Finds each companion at the version a bare add of its own path resolves,
 * whatever version the packs were added at. One installed already is left
 * unresolved, and nothing is listed or cloned where none is left to find. A
 * failure is the companion's alone.
 */
export async function placeCompanions(
	companions: readonly Companion[],
	ctx: PlacingContext,
): Promise<PlacedCompanion[]> {
	const settled = companions.map((companion) => ({
		companion,
		placement: settledPlacement(companion, ctx),
	}));
	const versions = await resolveVersions(
		settled.flatMap(({ companion, placement }) =>
			placement === null ? [companion.path] : [],
		),
		ctx.src,
	);
	const clones = await ctx.clone(
		[...versions.values()].flatMap((version) =>
			typeof version === "string" ? [] : [version.ref],
		),
	);
	return Promise.all(
		settled.map(({ companion, placement }) =>
			placement === null
				? findCompanion(companion, versions.get(companion.path)!, clones, ctx)
				: { ...companion, placement, ...unresolved(ctx.src) },
		),
	);
}

/** Where a companion stands without reading the source for it; null where it's to be found. */
function settledPlacement(
	{ key, path, refusal }: Companion,
	{ src, manifest, scope }: PlacingContext,
): CompanionPlacement | null {
	if (refusal !== undefined) {
		return { kind: "failed", reason: refusal };
	}
	if (manifest[key] === undefined) {
		return null;
	}
	const taken = keyTaken({ key, kind: "pack", path }, src, manifest, scope);
	return taken === null
		? { kind: "installed" }
		: { kind: "failed", reason: taken };
}

/** The version of each path, or why the repo's tags couldn't be listed; a local source's is the source's own. */
async function resolveVersions(
	paths: readonly string[],
	src: FetchedSource,
): Promise<Map<string, Resolved | string>> {
	const { repo } = src;
	if (paths.length === 0) {
		return new Map();
	}
	if (repo === undefined) {
		return new Map(
			paths.map((path) => [path, { ref: src.ref, constraint: undefined }]),
		);
	}
	const tags = src.tags ?? (await listRepoTags(repo).catch(errorMessage));
	return new Map(
		paths.map((path) => [
			path,
			typeof tags === "string" ? tags : latestRelease(tags, path),
		]),
	);
}

async function findCompanion(
	companion: Companion,
	version: Resolved | string,
	clones: Clones,
	{ src }: PlacingContext,
): Promise<PlacedCompanion> {
	const failed = (reason: string, at?: SourceVersion): PlacedCompanion => ({
		...companion,
		placement: { kind: "failed", reason },
		...(at !== undefined && src.repo !== undefined
			? { version: at }
			: unresolved(src)),
	});
	if (typeof version === "string") {
		return failed(version);
	}
	const clone = clones.get(version.ref)!;
	if (typeof clone === "string") {
		return failed(clone, { ...version, commit: null });
	}
	const from = { ...clone, constraint: version.constraint };
	try {
		const item = await itemAt(from, companion.path, "pack");
		if (item === null) {
			return failed(noPack(companion.path, from), versionOf(from));
		}
		const claims = await computeClaims(item, from.root);
		return {
			...companion,
			placement: {
				kind: "ready",
				keyed: { item, ...keyItem(item, src.key), claims },
				src: from,
			},
			...(src.repo === undefined ? {} : { version: versionOf(from) }),
		};
	} catch (err) {
		return failed(errorMessage(err), versionOf(from));
	}
}

function noPack(path: string, { ref, commit }: FetchedSource): string {
	const read = commit === null ? "the source" : (ref ?? "the default branch");
	return `there's no pack to install at ${path} in ${read}`;
}

/** A remote companion's version where none was resolved. */
function unresolved({ repo }: FetchedSource): { version?: SourceVersion } {
	return repo === undefined ? {} : { version: { ref: null, commit: null } };
}

/** The companions the packs keyed `clear` still bring, each naming only those packs. */
export function broughtBy<T extends Companion>(
	companions: readonly T[],
	clear: ReadonlySet<string>,
): T[] {
	return companions
		.map((companion) => ({
			...companion,
			by: companion.by.filter((key) => clear.has(key)),
		}))
		.filter(({ by }) => by.length > 0);
}

/** What else the run installs or keeps, which a companion never replaces, whatever the policy. */
export interface Beside {
	/** The picks, and the companions clear to copy so far. */
	items: readonly KeyedItem[];
	/** The keys of the entries the run leaves as they are, those of companions installed already among them. */
	kept: readonly string[];
	manifest: Manifest;
}

/**
 * A companion's placement beside the rest of the run: failed where it can't
 * install there. One installed before the run fails too, as it's asked of
 * only where the run removed it.
 */
export function placeBeside(
	placement: CompanionPlacement,
	{ items, kept, manifest }: Beside,
): Exclude<CompanionPlacement, { kind: "installed" }> {
	if (placement.kind === "installed") {
		return {
			kind: "failed",
			reason:
				"its files were in the way of what this run adds, and were removed",
		};
	}
	if (placement.kind === "failed") {
		return placement;
	}
	const { keyed, src } = placement;
	const reason =
		clashWith(keyed, items, src.rootName) ?? keptFiles(keyed, kept, manifest);
	return reason === null ? placement : { kind: "failed", reason };
}

/** Which of a companion's install paths the entries keyed `kept` hold. */
export function keptFiles(
	{ key, claims }: KeyedItem,
	kept: readonly string[],
	manifest: Manifest,
): string | null {
	const held = [
		...checkFileCollisions(
			claims.map(({ target }) => target),
			manifest,
			key,
		),
	].filter(([holder]) => kept.includes(holder));
	return held.length === 0
		? null
		: `files in the way belong to ${joinWithAnd(held.map(([holder]) => holder))}, which this run keeps: ${held.flatMap(([, files]) => files).join(", ")}`;
}

/** Why the companions of a pack added by its own local folder didn't come. */
export function unreachedNote({ key, paths }: Unreached): string {
	const name = memberName(key);
	return `${name} names ${joinWithAnd(paths)} to install with it, but only ${name}'s own folder was added, so nothing beside it could be reached`;
}

/** What machine mode says of a companion left as it's installed. */
export function installedNote({ key, by }: Companion): string {
	return `${key}, a companion of ${joinWithAnd(by)}, is already installed`;
}
