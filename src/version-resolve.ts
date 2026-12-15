import { compare, gt, gte, maxSatisfying } from "semver";
import {
	itemTags,
	readTag,
	releasableOf,
	type TagReading,
	tagVersion,
} from "./release-tags.js";

/**
 * The version tags of the item at `path` keyed by the version inside each, the
 * root's by default, which reads the plain tags alone. Where two plain tags
 * hold one version the `v` form wins.
 */
export function normalizeTags(tags: string[], path = ""): Map<string, string> {
	const result = new Map<string, string>();

	for (const tag of itemTags(tags, path)) {
		const version = tagVersion(tag)!;
		const existing = result.get(version);
		if (existing === undefined || (isVForm(tag) && !isVForm(existing))) {
			result.set(version, tag);
		}
	}

	return result;
}

function isVForm(tag: string): boolean {
	return tag.trimStart().startsWith("v");
}

// A ref is "tag-based" when it holds a version, as a plain tag ("v2.0.0",
// "1.4.2") or a folder tag ("laravel/v0.2.9"). Branch names and HEAD-tracking
// refs don't, so this distinguishes a version-pinned install (which can switch
// to any other tag) from one tracking a moving ref (which can't).
export function isVersionTag(ref: string | null): boolean {
	return ref !== null && tagVersion(ref) !== null;
}

/** The old/new refs and commits a version move is rendered from. */
export interface VersionMoveInput {
	oldRef: string | null;
	newRef: string | null;
	oldCommit: string | null;
	newCommit: string;
}

/** A version move's two ends, as {@link versionMove} words them. */
export interface VersionMove {
	from: string;
	to: string;
}

/**
 * The SINGLE tag-vs-hash decision for a version move, shared by the update
 * rows and every sentence that words a move. Its ends are the refs when
 * BOTH are version tags, plain or folder, AND the ref actually moved (`oldRef
 * !== newRef`); otherwise short (7-char) commit hashes, with `unknown` for a
 * null old commit. The signal is never the string shape alone — {@link
 * isVersionTag} reads the version inside a ref, so a `v4` branch (none inside)
 * and a `v4.0.0` branch whose only the commit moved (`oldRef === newRef`) both
 * land on the hash path.
 */
export function versionMove(input: VersionMoveInput): VersionMove {
	if (
		isVersionTag(input.oldRef) &&
		isVersionTag(input.newRef) &&
		input.oldRef !== input.newRef
	) {
		return { from: input.oldRef!, to: input.newRef! };
	}
	const from = input.oldCommit ? input.oldCommit.slice(0, 7) : "unknown";
	return { from, to: input.newCommit.slice(0, 7) };
}

/** {@link versionMove} as one string, the ` -> ` ASCII arrow verbatim. */
export function formatVersionMove(input: VersionMoveInput): string {
	const { from, to } = versionMove(input);
	return `${from} -> ${to}`;
}

/** Where a move lands, whatever it moves from: the new ref when it's a tag, else the short new commit. */
export function moveTarget(newRef: string | null, newCommit: string): string {
	return isVersionTag(newRef) ? newRef! : newCommit.slice(0, 7);
}

/** The intent a group or entry tracks: its constraint, else its ref, else HEAD. */
export function intentMeta(intent: string | null): string {
	return intent ?? "HEAD";
}

export interface VersionOverrides {
	newRef: string;
	newCommit: string;
}

export interface ResolvedVersion {
	tag: string;
	version: string;
}

/** The best match for `constraint` among the tags of the item at `path`, the root's by default. */
export function resolveVersion(
	constraint: string,
	tags: string[],
	path = "",
): ResolvedVersion | null {
	const normalized = normalizeTags(tags, path);
	const cleanedVersions = [...normalized.keys()];

	const matched = maxSatisfying(cleanedVersions, constraint);
	if (matched === null) {
		return null;
	}

	const tag = normalized.get(matched);
	if (tag === undefined) {
		return null;
	}

	return { tag, version: matched };
}

/** The newest stable version among the tags of the item at `path`, the root's by default. */
export function resolveLatestVersion(
	tags: string[],
	path = "",
): ResolvedVersion | null {
	return resolveVersion("*", tags, path);
}

/**
 * The tags of the item at `path` holding a greater version than `pin`, oldest
 * first by version, never by their place in the list (`ls-remote` puts
 * `v0.10.0` before `v0.2.0`). A plain pin under a folder that has since gained
 * tags is told of the folder's. A pin at another folder's tag is told of the
 * item's tags at its version too.
 *
 * A pin with no version inside (`v1.0`, `v4`, `release-1.0`) can't be
 * compared, so it is told of the tags listed after it, folder tags left out,
 * and of none where the list doesn't hold it.
 */
export function newerTags(tags: string[], pin: string, path = ""): string[] {
	const pinned = readTag(pin);
	if (pinned === null) {
		return listedAfter(tags, pin);
	}
	const newer = isForeignPin(pinned, tags, path) ? gte : gt;
	return [...normalizeTags(tags, path)]
		.filter(([version]) => newer(version, pinned.version))
		.sort(([a], [b]) => compare(a, b))
		.map(([, tag]) => tag);
}

/**
 * A pin at another folder's tag, as a pick under a menu over releasables
 * records: no version of the item's, so the item's tag at its version is newer.
 */
function isForeignPin(
	pinned: TagReading,
	tags: readonly string[],
	path: string,
): boolean {
	return pinned.folder !== null && pinned.folder !== releasableOf(tags, path);
}

function listedAfter(tags: string[], pin: string): string[] {
	const at = tags.indexOf(pin);
	if (at === -1) {
		return [];
	}
	return tags.slice(at + 1).filter((tag) => !readTag(tag)?.folder);
}

/**
 * The newest tag of a newer-tags list — its last element. These lists are
 * ascending (oldest-first) as produced by the update-check surface, so the
 * newest is the tail, NOT the head; this helper is the single place that
 * assumption is encoded (replacing the scattered `[...tags].reverse()[0]!`
 * idiom). Callers reach here only with a non-empty "newer tags available"
 * list, so the last element is asserted present — an empty list surfaces the
 * same way the reverse-first-element idiom did before.
 */
export function newestTag(tags: string[]): string {
	return tags[tags.length - 1]!;
}

/** Whether `currentRef` holds a version at or above the one inside `candidateTag`. */
export function isAtOrAboveVersion(
	currentRef: string | null,
	candidateTag: string,
): boolean {
	const current = currentRef === null ? null : tagVersion(currentRef);
	const candidate = tagVersion(candidateTag);
	return current !== null && candidate !== null && gte(current, candidate);
}
