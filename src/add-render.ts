import { posix } from "node:path";
import { type AssetCounts, skillFolderName } from "./asset-targets.js";
import { heldDetail, type SkillNote } from "./choose-items.js";
import type { Clearance } from "./clear-conflicts.js";
import { folderName } from "./discover.js";
import { type InstallItem, itemPath } from "./install-item.js";
import { homeShortened } from "./scope.js";
import { memberName } from "./source-parser.js";
import {
	formatPackCounts,
	formatRefLabel,
	type ItemOutcome,
	joinWithAnd,
	pluralize,
} from "./summary.js";
import { ASIDE_JOIN } from "./terminal/layout.js";
import { LOOKS } from "./terminal/tally.js";
import type {
	BlockSubject,
	Child,
	Row,
	RowHead,
	Status,
} from "./terminal/types.js";
import type { AddTally, Choice } from "./ui.js";

/** The version a source was read at, as its row shows it. */
export interface SourceVersion {
	ref: string | null;
	commit: string | null;
	constraint?: string;
}

/**
 * An item's outcome, with the version it resolved to on its own where each
 * pick resolves apart, and the keys of the packs that brought a companion.
 */
export type AddOutcome = ItemOutcome & {
	version?: SourceVersion;
	companionOf?: string[];
};

/** A companion the run left as it was already installed, and the keys of the packs naming it. */
export interface KeptCompanion {
	path: string;
	by: readonly string[];
}

/** The source's row head: what it's named by, then its ref and any constraint, dim. */
export function sourceHead(subject: string, version: SourceVersion): RowHead {
	return { subject, meta: versionLabel(version) };
}

/**
 * The source's row head where each pick resolves its own version: the menu's
 * read, its tag where it was read at one, else the default branch's short
 * commit.
 */
export function menuReadHead(
	subject: string,
	ref: string | null,
	commit: string,
): RowHead {
	return { subject, meta: ref ?? commit.slice(0, 7) };
}

/** A version as a row shows it: its ref, then any constraint. */
function versionLabel({ ref, commit, constraint }: SourceVersion): string {
	return [formatRefLabel(ref, commit), constraint ?? ""]
		.filter((part) => part !== "")
		.join(" ");
}

/** An item as add's rows name it: its folder's name, and the folder it sits in where that tells it apart. */
export type ItemName = Pick<Child, "name" | "aside">;

/** How a row names the item at a path in the source. */
type ItemNames = (path: string) => ItemName;

/**
 * Names each of `paths` by its folder's name, as `update` and `list` do.
 * Where two of them share a name, each carries the folder it sits in as its
 * aside: its path without the name the aside would repeat. One at the top
 * of the source, or the source itself, has none.
 */
export function itemNames(
	paths: readonly string[],
	rootName: string,
): ItemNames {
	const seen = new Map<string, Set<string>>();
	for (const path of paths) {
		const name = folderName(path, rootName);
		seen.set(name, (seen.get(name) ?? new Set()).add(path));
	}
	return (path) => {
		const name = folderName(path, rootName);
		const aside = posix.dirname(path);
		return (seen.get(name)?.size ?? 0) > 1 && aside !== "."
			? { name, aside }
			: { name };
	};
}

/** A pack's kind and what it installs, as its menu option and its installed row say it. */
export function packKind(counts: AssetCounts): string {
	return `pack · ${formatPackCounts(counts)}`;
}

/** An item offered, with what its option says of it after its name. */
export interface Offer {
	item: InstallItem;
	hint?: string;
}

/**
 * The menu's and `--list`'s choices: each item by name ({@link itemNames},
 * among those offered), then its hint: a pack's kind and what it installs
 * ({@link packKind}), or a skill's description.
 */
export function offerChoices(
	offers: readonly Offer[],
	rootName: string,
): Choice<InstallItem>[] {
	const names = itemNames(
		offers.map(({ item }) => itemPath(item)),
		rootName,
	);
	return offers.map(({ item, hint }) => {
		const { name, aside } = names(itemPath(item));
		return {
			value: item,
			label: name,
			...(aside === undefined ? {} : { aside }),
			...(hint ? { hint } : {}),
		};
	});
}

/** What a source offers, counted as `add` counts it: `3 packs · 2 skills`, none left out at 0. */
export function holdings(items: readonly InstallItem[]): string {
	const packs = items.filter((item) => item.kind === "pack").length;
	const counts = (
		[
			[packs, "pack"],
			[items.length - packs, "skill"],
		] as const
	)
		.filter(([count]) => count > 0)
		.map(([count, noun]) => pluralize(count, noun));
	return counts.length === 0 ? "no skills or packs" : counts.join(" · ");
}

/** What the source's row says after a menu: how many of the items it offered installed. */
export function pickedDetail(
	outcomes: readonly ItemOutcome[],
	offered: number,
): string {
	const installed = outcomes.filter(
		({ status }) => status === "installed",
	).length;
	return `${installed} of ${offered} installed`;
}

/**
 * What a block measures the source's row from: its head, the items at
 * `paths` it may hang beneath it, and every skill left out it may tell of,
 * as asked and as told, each by name, as asides never widen a column. A
 * left-out skill carries its glyph, and so do items where there's more than
 * one, as items that end differently do.
 */
export function sourceSubject(
	head: RowHead,
	paths: readonly string[],
	notes: readonly SkillNote[],
	rootName: string,
): BlockSubject {
	const items = [...new Set(paths)].map((path) => folderName(path, rootName));
	const status: Status | undefined = items.length > 1 ? "done" : undefined;
	const told = new Set([
		...leftOut(notes).map(({ path }) => folderName(path, rootName)),
		...askedNotes(notes, rootName).map(({ name }) => name),
	]);
	return {
		...head,
		children: [
			...items.map((name) => ({ name, ...(status ? { status } : {}) })),
			...[...told].map((name) => ({ name, status: "note" as const })),
		],
	};
}

/**
 * The source as its menu asks about it: what it holds, and the skills left
 * off the menu, those one installed pack holds counted as one line, as the
 * row shares the screen with the question.
 */
export function askedRow(
	head: RowHead,
	held: string,
	notes: readonly SkillNote[],
	rootName: string,
): Row {
	return {
		status: "done",
		...head,
		detail: held,
		...withChildren(askedNotes(notes, rootName)),
	};
}

/**
 * The source as a run that stopped leaves it, with every skill the choice
 * left out: unchanged, or failed when the stop came once files may be on disk.
 */
export function stoppedRow(
	head: RowHead,
	held: string,
	notes: readonly SkillNote[],
	rootName: string,
	status: "unchanged" | "failed",
): Row {
	return {
		status,
		...head,
		detail: held,
		...withChildren(noteChildren(leftOut(notes), rootName)),
	};
}

/**
 * The skills the choice left out, as an installed pack holds them: what a row
 * tells of its own. A skill taken from its pack is told under the item, once
 * it installed.
 */
function leftOut(notes: readonly SkillNote[]): SkillNote[] {
	return notes.filter(({ heldBy }) => heldBy !== undefined);
}

/** `--list`: the source and everything it offers, as its menu would offer it ({@link offerChoices}). */
export function listedRow(
	head: RowHead,
	held: string,
	choices: readonly Choice<InstallItem>[],
): Row {
	return {
		status: "done",
		...head,
		detail: held,
		...withChildren(
			choices.map(({ label, aside, hint }) => ({
				name: label,
				...(aside === undefined ? {} : { aside }),
				...(hint === undefined ? {} : { detail: hint }),
			})),
		),
	};
}

/**
 * What `add` did with the source: each item's outcome beneath it, a skill
 * taken from its pack and installed with its note under its kind, then the
 * skills left out, each named among those the row shows ({@link itemNames}).
 * Glyph by its worst outcome, or nothing to do when there's none. Outcomes
 * that ended alike carry no glyph of their own; a note always carries its
 * own. A local entry cleared out of an item's way is named as its row named
 * it, shortened against `home`. A companion says which packs brought it, and
 * one in `kept`, already installed, comes last as a note.
 */
export function addedRow(
	head: RowHead,
	detail: string,
	outcomes: readonly AddOutcome[],
	notes: readonly SkillNote[],
	rootName: string,
	home: string,
	kept: readonly KeptCompanion[] = [],
): Row {
	const statuses = outcomes.map(outcomeStatus);
	const alike = new Set(statuses).size <= 1;
	const told = leftOut(notes);
	const names = itemNames(
		[...outcomes, ...told, ...kept].map(({ path }) => path),
		rootName,
	);
	return {
		status: worstOf(statuses),
		...head,
		detail,
		...withChildren([
			...outcomes.map((outcome, index) => ({
				...withPacks(names(outcome.path), outcome.companionOf),
				detail: outcomeLines(outcome, notes, home).join("\n"),
				...(alike ? {} : { status: statuses[index] }),
			})),
			...told.map((note) => noteChild(note, names)),
			...kept.map(({ path, by }) => ({
				...withPacks(names(path), by),
				detail: "already installed",
				status: "note" as const,
			})),
		]),
	};
}

/** A companion's name, the packs that brought it by name in its aside, after any folder telling it apart. */
function withPacks(name: ItemName, packs: readonly string[] = []): ItemName {
	if (packs.length === 0) {
		return name;
	}
	const brought = `with ${joinWithAnd(packs.map(memberName))}`;
	const aside = [name.aside, brought]
		.filter((part) => part !== undefined)
		.join(ASIDE_JOIN);
	return { ...name, aside };
}

function withChildren(children: Child[]): Pick<Row, "children"> {
	return children.length === 0 ? {} : { children };
}

/** The notes as children, each named among them. */
function noteChildren(notes: readonly SkillNote[], rootName: string): Child[] {
	const names = itemNames(
		notes.map(({ path }) => path),
		rootName,
	);
	return notes.map((note) => noteChild(note, names));
}

function noteChild({ path, detail }: SkillNote, names: ItemNames): Child {
	return { ...names(path), detail, status: "note" };
}

/**
 * The skills left out as a question's row tells them: those one installed
 * pack holds as one line counting them, a lone one by name.
 */
function askedNotes(notes: readonly SkillNote[], rootName: string): Child[] {
	const byPack = new Map<string, SkillNote[]>();
	for (const note of leftOut(notes)) {
		const pack = note.heldBy ?? "";
		byPack.set(pack, [...(byPack.get(pack) ?? []), note]);
	}
	const lone = [...byPack.values()].flatMap((packed) =>
		packed.length === 1 ? packed : [],
	);
	const names = itemNames(
		lone.map(({ path }) => path),
		rootName,
	);
	return [...byPack].map(([pack, packed]) =>
		packed.length === 1 && packed[0] !== undefined
			? noteChild(packed[0], names)
			: {
					name: pluralize(packed.length, "skill"),
					detail: heldDetail(pack),
					status: "note" as const,
				},
	);
}

/**
 * Its kind and counts, led by its own version where it has one, or why it
 * didn't install, then what was cleared out of its way, a line each; an
 * installed skill taken from its pack with that pack's note under its kind.
 */
function outcomeLines(
	outcome: AddOutcome,
	notes: readonly SkillNote[],
	home: string,
): string[] {
	return [
		...resultLines(outcome, notes),
		...(outcome.cleared ?? []).map((each) => clearedWords(each, home)),
	];
}

function resultLines(
	outcome: AddOutcome,
	notes: readonly SkillNote[],
): string[] {
	if (outcome.status !== "installed") {
		return [outcome.message?.detail ?? outcome.reason];
	}
	const taken = notes.find(
		(note) => note.heldBy === undefined && note.path === outcome.path,
	);
	const kind = [
		...(outcome.version === undefined ? [] : [versionLabel(outcome.version)]),
		outcome.kind === "pack" ? packKind(outcome.assetCounts) : "skill",
	].join(" · ");
	return taken === undefined ? [kind] : [kind, taken.detail];
}

/**
 * What went out of an item's way, and its files ({@link namedFiles}):
 * another entry, removed, named as the question's row named it, or files
 * agntc didn't install, replaced.
 */
export function clearedWords(clearance: Clearance, home: string): string {
	const files = namedFiles(clearance.files);
	return clearance.kind === "entry"
		? `removed ${homeShortened(clearance.key, home)}, whose files were in the way: ${files}`
		: `replaced files agntc didn't install: ${files}`;
}

/** How many files a cleared line names before counting the rest. */
const NAMED_FILES = 3;

/**
 * Paths by name, once each: a skill folder's by its folder, any other by its
 * last segment; past a few, how many more.
 */
function namedFiles(paths: readonly string[]): string {
	const names = [...new Set(paths.map(fileName))];
	return names.length <= NAMED_FILES
		? joinWithAnd(names)
		: `${names.slice(0, NAMED_FILES).join(", ")} and ${names.length - NAMED_FILES} more`;
}

function fileName(path: string): string {
	return (
		skillFolderName(path) ??
		path
			.split("/")
			.filter((segment) => segment !== "")
			.at(-1) ??
		path
	);
}

export function outcomeStatus({ status }: ItemOutcome): Status {
	return LOOKS.add[status].status;
}

const SEVERITY: Status[] = ["failed", "attention", "done"];

/** Failed, then needing a look, then done; with no outcome, nothing to do. */
function worstOf(statuses: readonly Status[]): Status {
	return SEVERITY.find((status) => statuses.includes(status)) ?? "unchanged";
}

/** The run's outcomes counted by add's tally categories. */
export function addTally(outcomes: readonly ItemOutcome[]): AddTally {
	const counts: AddTally = {};
	for (const { status } of outcomes) {
		counts[status] = (counts[status] ?? 0) + 1;
	}
	return counts;
}
