import { clean, compare, lt } from "semver";

/** A tag as a list holds it: its name, or a ref naming it, as `TagRef` does. */
export type Tagged = string | { tag: string };

/** A version tag read: the folder it releases, null for a plain tag, and the version inside it. */
export interface TagReading {
	folder: string | null;
	version: string;
}

/**
 * Reads a plain tag, one `semver.clean` reads (`v1.2.3`, `1.2.3`), or mint's
 * folder tag `<folder>/v<version>`, split at its last `/` so a folder may hold
 * `/v` itself. A folder tag's version starts with a digit straight after the
 * `v`, as mint writes it: `clean` alone would also read `laravel/vv0.2.9`.
 * Anything else (`laravel/0.2.9`, `web-v1.4.0`) is no version tag.
 */
export function readTag(tag: string): TagReading | null {
	const plain = clean(tag);
	if (plain !== null) {
		return { folder: null, version: plain };
	}
	const slash = tag.lastIndexOf("/");
	const release = tag.slice(slash + 1);
	const version = /^v\d/.test(release) ? clean(release.slice(1)) : null;
	return slash > 0 && version !== null
		? { folder: tag.slice(0, slash), version }
		: null;
}

/** The version inside a plain or folder tag; null for any other tag. */
export function tagVersion(tag: string): string | null {
	return readTag(tag)?.version ?? null;
}

/** The folders released on their own: those with at least one folder tag. */
export function releasables(tags: readonly Tagged[]): Set<string> {
	const folders = new Set<string>();
	for (const tag of tags) {
		const folder = readTag(nameOf(tag))?.folder;
		if (folder) {
			folders.add(folder);
		}
	}
	return folders;
}

/**
 * The releasable an item at `path` (repo-relative, `""` for the root) reads
 * its versions from: the deepest releasable equal to the path or holding it.
 * None at or above the path, the root's included, is null.
 */
export function releasableOf(
	tags: readonly Tagged[],
	path: string,
): string | null {
	const holders = [...releasables(tags)].filter(
		(folder) => path === folder || path.startsWith(`${folder}/`),
	);
	return holders.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * The version tags of an item at `path`: its releasable's folder tags with
 * the plain tags below its lowest folder version, its history from before it
 * released on its own; else the plain tags.
 */
export function itemTags<T extends Tagged>(
	tags: readonly T[],
	path: string,
): T[] {
	const releasable = releasableOf(tags, path);
	const read = tags.map((tag) => ({ tag, reading: readTag(nameOf(tag)) }));
	const released = read.flatMap(({ reading }) =>
		reading !== null && reading.folder === releasable ? [reading.version] : [],
	);
	const lowest = releasable === null ? null : released.sort(compare)[0]!;
	return read
		.filter(
			({ reading }) =>
				reading !== null &&
				(reading.folder === releasable ||
					(reading.folder === null &&
						lowest !== null &&
						lt(reading.version, lowest))),
		)
		.map(({ tag }) => tag);
}

function nameOf(tag: Tagged): string {
	return typeof tag === "string" ? tag : tag.tag;
}
