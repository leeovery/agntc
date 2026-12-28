import {
	type Claim,
	computeClaims,
	describeClash,
	findTargetClashes,
} from "./compute-incoming-files.js";
import type { FoundPack, FoundSkill } from "./discover.js";
import { joinWithAnd } from "./summary.js";

/** One thing `add` installs as one manifest entry: a lone skill or a whole pack. */
export type InstallItem =
	| { kind: "skill"; skill: FoundSkill }
	| { kind: "pack"; pack: FoundPack };

/** The manifest key an item installs under, and the path recorded beside it. */
export interface ItemKey {
	key: string;
	/** The item's repo-relative path, recorded only when the key doesn't spell it. */
	sourceSubpath?: string;
}

/** An item with the manifest key it installs under. */
export interface KeyedItem extends ItemKey {
	item: InstallItem;
	/** The install paths copying the item would claim. */
	claims: Claim[];
}

export type KeyItemsResult =
	| { ok: true; items: KeyedItem[] }
	| { ok: false; message: string };

export function itemPath(item: InstallItem): string {
	return item.kind === "skill" ? item.skill.path : item.pack.path;
}

/** How a repo-relative path is shown: the path, or the root's name. */
export function pathLabel(path: string, rootName: string): string {
	return path || rootName;
}

export function itemLabel(item: InstallItem, rootName: string): string {
	return pathLabel(itemPath(item), rootName);
}

/** A pack holding no skills, support folders, agents or hooks has nothing to install. */
export function isEmptyPack(pack: FoundPack): boolean {
	return (
		pack.skills.length === 0 &&
		pack.supportFolders.length === 0 &&
		pack.assetDirs.length === 0
	);
}

/**
 * Keys each item under the source key ({@link keyItem}). Refuses, naming the
 * paths, when an item's own folders or two items would install to one place
 * or, failing that, two items share a key. `root` is the source root the
 * items' paths are relative to.
 */
export async function keyItems(
	items: InstallItem[],
	sourceKey: string,
	rootName: string,
	root: string,
): Promise<KeyItemsResult> {
	const keyed = await Promise.all(
		items.map(async (item) => ({
			item,
			...keyItem(item, sourceKey),
			claims: await computeClaims(item, root),
		})),
	);
	const clashes = clashLines(keyed, rootName);
	if (clashes.length > 0) {
		return { ok: false, message: clashes.join("\n") };
	}
	return { ok: true, items: keyed };
}

/**
 * Why keyed items can't install together, a line each: an item's own folders
 * or two items installing to one place or, failing that, two items sharing a
 * key. None where they can.
 */
export function clashLines(
	keyed: readonly KeyedItem[],
	rootName: string,
): string[] {
	const own = ownClashes(keyed, rootName);
	return own.length > 0
		? own
		: sharedClashes(keyed, rootName).map((clash) => `${clash} — choose one`);
}

/**
 * Why `item` can't install beside `others`, which install together: its own
 * folders, or its and another's, claiming one place, or a key one of them
 * has. Null where it can.
 */
export function clashWith(
	item: KeyedItem,
	others: readonly KeyedItem[],
	rootName: string,
): string | null {
	const own = ownClashes([item], rootName);
	const clashes =
		own.length > 0 ? own : sharedClashes([...others, item], rootName);
	return clashes.length === 0 ? null : clashes.join("; ");
}

/**
 * The key `add` gives an item from the source keyed `sourceKey`: a root item
 * takes the source key, a skill appends its folder name and a pack its path.
 */
export function keyItem(item: InstallItem, sourceKey: string): ItemKey {
	const path = itemPath(item);
	const suffix = itemKeySuffix(item);
	return {
		key: suffix === "" ? sourceKey : `${sourceKey}/${suffix}`,
		...(path !== suffix ? { sourceSubpath: path } : {}),
	};
}

function itemKeySuffix(item: InstallItem): string {
	if (item.kind === "pack" || item.skill.path === "") {
		return itemPath(item);
	}
	return item.skill.name;
}

/**
 * The items whose own folders would install to one place: no choice of items
 * mends that, so such an item can't be installed as it stands.
 */
function ownClashes(keyed: readonly KeyedItem[], rootName: string): string[] {
	return keyed.flatMap(({ item, claims }) =>
		findTargetClashes(claims).map(
			(clash) =>
				`${itemLabel(item, rootName)} can't be installed as it stands: ${describeClash(clash)}`,
		),
	);
}

/** Two items claiming one place or, failing that, sharing a key. */
function sharedClashes(
	keyed: readonly KeyedItem[],
	rootName: string,
): string[] {
	const targets = findTargetClashes(keyed.flatMap(({ claims }) => claims));
	return targets.length > 0
		? targets.map(describeClash)
		: findKeyClashes(keyed, rootName);
}

function findKeyClashes(
	keyed: readonly KeyedItem[],
	rootName: string,
): string[] {
	const labelsByKey = new Map<string, string[]>();
	for (const { item, key } of keyed) {
		const labels = labelsByKey.get(key) ?? [];
		labelsByKey.set(key, [...labels, itemLabel(item, rootName)]);
	}
	return [...labelsByKey]
		.filter(([, labels]) => labels.length > 1)
		.map(
			([key, labels]) => `${joinWithAnd(labels)} would share the key ${key}`,
		);
}
