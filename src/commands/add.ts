import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Command, Option } from "commander";
import {
	absorptionNote,
	claimFiles,
	skillsInInstalledPacks,
	takenOverRemoved,
} from "../absorb.js";
import {
	type AddOutcome,
	addedRow,
	addTally,
	askedRow,
	holdings,
	listedRow,
	menuReadHead,
	offerChoices,
	packKind,
	pickedDetail,
	type SourceVersion,
	sourceHead,
	sourceSubject,
	stoppedRow,
} from "../add-render.js";
import {
	type ChoiceContext,
	type ChoiceOutcome,
	chooseItems,
	heldDetail,
	offeredItems,
	type Selection,
	type SelectionFlags,
	type SkillNote,
	type StrayNotice,
	selectionFromFlags,
	skillHint,
	strayNotices,
	unansweredMenu,
} from "../choose-items.js";
import {
	type Clearance,
	type ConflictPolicy,
	clearConflicts,
	conflictPolicy,
} from "../clear-conflicts.js";
import { commandAction, globalOption, jsonOption } from "../command-action.js";
import {
	broughtBy,
	type Clones,
	installedNote,
	keptFiles,
	type NamingPack,
	namedCompanions,
	type PlacedCompanion,
	placeBeside,
	placeCompanions,
	type Unreached,
	unreachedNote,
} from "../companions.js";
import { computeClaims } from "../compute-incoming-files.js";
import { checkItemLinks, copyItem } from "../copy-item.js";
import { packCounts } from "../copy-pack.js";
import { type CopySource, PathTraversalError } from "../copy-safety.js";
import {
	type Discovery,
	discover,
	PackConflictError,
	StartPathError,
} from "../discover.js";
import { addBody, listingBody, type SourceJson } from "../documents.js";
import { entryHead } from "../entry-head.js";
import {
	installedFrom,
	isSameSource,
	type SourceId,
	sourceIdOf,
} from "../entry-source.js";
import { errorMessage } from "../errors.js";
import { ExitSignal } from "../exit-signal.js";
import {
	type FetchedSource,
	isEngineError,
	itemAt,
	keyTaken,
	noTagsSatisfy,
	type Resolved,
	repoOf,
	resolveOver,
	resolveTagConstraint,
	sourceIdOfFetched,
	type TagResolutionResult,
	type Unmet,
	versionOf,
} from "../fetched-source.js";
import { cleanupTempDir, cloneSource, reachError } from "../git-clone.js";
import { fetchDefaultBranch, fetchRemoteTags } from "../git-utils.js";
import {
	clashLines,
	type InstallItem,
	itemPath,
	type KeyedItem,
	keyItem,
	keyItems,
	pathLabel,
} from "../install-item.js";
import { installPathMatcher } from "../install-paths.js";
import { promptForItems } from "../item-menu.js";
import {
	addEntry,
	buildManifestEntry,
	type Manifest,
	type ManifestEntry,
	readManifest,
	removeEntry,
	writeManifest,
} from "../manifest.js";
import {
	failure,
	machineOnly,
	plainText,
	type SubjectMessage,
	sentence,
} from "../message.js";
import { nukeManifestFiles } from "../nuke-files.js";
import { readTag, releasableOf, releasables } from "../release-tags.js";
import {
	agntcCommand,
	homeShortened,
	projectScope,
	type Scope,
	type ScopeName,
} from "../scope.js";
import {
	addSourceFor,
	locateSource,
	type ParsedSource,
	parseSource,
	resolveCloneUrl,
} from "../source-parser.js";
import type { ItemIdentity, ItemOutcome } from "../summary.js";
import { adviceItem, remedyItem } from "../terminal/next.js";
import type { Row, RowHead } from "../terminal/types.js";
import {
	type Block,
	type BlockTask,
	type Choice,
	stoppingUi,
	type Ui,
} from "../ui.js";
import { resolveLatestVersion, resolveVersion } from "../version-resolve.js";

export interface AddOptions extends SelectionFlags {
	/** Replace files in the way without asking. */
	overwrite?: boolean;
}

/** The flags that answer the menu when there's no terminal to show it on. */
const MENU_FLAGS = ["--skill", "--pack", "--all"];

const COPYING = "copying…";

/**
 * The source's row, drawn once: in the block it hangs in, measured from every
 * item it may hold, its head, what the source holds and what the choice said
 * of its skills. Its outcome settles the copying when that spins; a run that
 * stops first draws the source as the stop leaves it.
 */
class SourceRow {
	private drawn = false;
	private copy: BlockTask | undefined;

	constructor(
		readonly block: Block,
		readonly head: RowHead,
		readonly held: string,
		readonly notes: readonly SkillNote[],
		readonly rootName: string,
	) {}

	copying(): void {
		this.copy = this.block.task({ ...this.head, text: COPYING });
	}

	draw(row: Row): void {
		if (this.drawn) {
			return;
		}
		this.drawn = true;
		if (this.copy === undefined) {
			this.block.row(row);
		} else {
			this.copy.settle(row);
		}
	}

	/** Unchanged before the copy begins; failed once it has, as files may be on disk. */
	stop(): void {
		const status = this.copy === undefined ? "unchanged" : "failed";
		this.draw(
			stoppedRow(this.head, this.held, this.notes, this.rootName, status),
		);
	}
}

/** What the choice offers, as read from the source. */
interface Chosen {
	outcome: ChoiceOutcome;
	discovery: Discovery;
}

/** The items picked to install, keyed, and how many the menu offered when there was one. */
interface Picked {
	items: KeyedItem[];
	offered?: number;
}

export async function runAdd(
	source: string,
	options: AddOptions,
	ui: Ui,
	scope: Scope = projectScope(),
): Promise<void> {
	ui.header();

	if (options.plugin) {
		ui.note(sentence("--plugin is now --pack"));
	}
	const selection = selectionFromFlags(options);
	if (!selection.ok) {
		return ui.fail(failure(selection.message));
	}

	const tempDirs: string[] = [];

	try {
		const typed = await parseSource(source);
		const read = await resolveTagConstraint(typed);
		const fetched = await fetchSource(read.parsed, ui);
		if (fetched.tempDir !== undefined) {
			tempDirs.push(fetched.tempDir);
		}

		const src = describeSource(typed, read, fetched);
		if (options.list) {
			await listSource(src, selection.selection, scope.name, ui);
			return;
		}
		const installed = await readManifest(scope.root);
		const chosen = await choose(src, selection.selection, installed, scope, ui);
		const row = await sourceRow(src, chosen, options.alone === true, ui);
		const policy = conflictPolicy(options.overwrite === true, ui.mode);
		await owingRow(row, ui, async (ui) => {
			const picked = await pickItems(chosen, src, row, ui);
			const ctx = {
				scope: scope.name,
				row,
				ui,
				forcePack: selection.selection.kind === "pack",
				alone: options.alone === true,
				tempDirs,
			};
			const placed = await placePicks(picked, src, ctx);
			const brought = ctx.alone
				? NONE_BROUGHT
				: await bringCompanions(placed, src, installed, ctx);
			await installItems(
				placed,
				brought,
				src,
				installed,
				{ policy, scope, ui, home: homedir() },
				row,
			);
		});
	} catch (err) {
		if (err instanceof ExitSignal) {
			throw err;
		}
		ui.fail(failure(errorMessage(err)));
	} finally {
		for (const tempDir of tempDirs) {
			await cleanupTempDir(tempDir).catch(() => {});
		}
	}
}

/** A remote source clones under progress of its own, which clears however the clone ends. */
async function fetchSource(
	parsed: ParsedSource,
	ui: Ui,
): Promise<{ root: string; commit: string | null; tempDir?: string }> {
	if (parsed.type === "local-path") {
		return { root: parsed.resolvedPath, commit: null };
	}

	const cloning = ui.block([]).task({ text: `cloning ${parsed.manifestKey}…` });
	try {
		const { tempDir, commit } = await cloneSource(parsed);
		return { root: tempDir, commit, tempDir };
	} finally {
		cloning.clear();
	}
}

/**
 * `typed` is the source as the user wrote it, `parsed` the same source with
 * its version resolved.
 */
function describeSource(
	typed: ParsedSource,
	{ parsed, constraint, tags, releases }: TagResolutionResult,
	fetched: { root: string; commit: string | null },
): FetchedSource {
	const version = typed.constraint ?? typed.ref;
	const repo = repoOf(parsed);
	const common = {
		key: parsed.manifestKey,
		root: fetched.root,
		ref: parsed.ref,
		commit: fetched.commit,
		constraint,
		...(version !== null ? { version } : {}),
		...(repo !== undefined ? { repo } : {}),
		...(tags !== undefined ? { tags } : {}),
		...(releases !== undefined ? { releases } : {}),
	};
	if (parsed.type === "local-path") {
		return {
			...common,
			rootName: basename(parsed.resolvedPath),
			cloneUrl: null,
		};
	}
	return {
		...common,
		rootName: parsed.repo,
		cloneUrl: parsed.cloneUrl,
		...(parsed.startPath !== undefined ? { startPath: parsed.startPath } : {}),
		...(version === null && parsed.ref !== null
			? { latestRelease: parsed.ref }
			: {}),
	};
}

function choiceContext(
	src: FetchedSource,
	scope: ScopeName,
	packed?: ReadonlyMap<string, string>,
): ChoiceContext {
	return {
		source:
			src.cloneUrl === null ? src.key : addSourceFor(src.key, src.cloneUrl),
		rootName: src.rootName,
		scope,
		...(src.version !== undefined ? { version: src.version } : {}),
		...(packed !== undefined ? { packed } : {}),
	};
}

function sourceJson(src: FetchedSource): SourceJson {
	return {
		source: src.key,
		ref: src.ref,
		commit: src.commit,
		constraint: src.constraint ?? null,
	};
}

/**
 * The source's row head: its key, a local one's folder shortened against the
 * home folder. A walk from a start path that offers nothing names the path,
 * as the rest of the source may hold plenty.
 */
function headOf(src: FetchedSource, items: readonly InstallItem[]): RowHead {
	const key =
		items.length === 0 && src.startPath !== undefined
			? `${src.key}/${src.startPath}`
			: src.key;
	const subject = src.cloneUrl === null ? homeShortened(key, homedir()) : key;
	return src.releases === undefined
		? sourceHead(subject, src)
		: menuReadHead(subject, src.ref, src.commit!);
}

/** Shows what the source holds, as the menu would offer it, and installs nothing. */
async function listSource(
	src: FetchedSource,
	selection: Selection,
	scope: ScopeName,
	ui: Ui,
): Promise<void> {
	const discovery = await discoverSource(src, selection, ui);
	const items = offeredItems(discovery);
	// The listing's own strays tell machine mode of them, never its warnings.
	if (ui.mode === "interactive") {
		tellStrays(strayNotices(discovery, choiceContext(src, scope)), ui);
	}
	const row = listedRow(
		headOf(src, items),
		holdings(items),
		await itemChoices(items, src),
	);
	ui.block([row]).row(row);
	ui.close({ command: "add", counts: {} });
	ui.report(listingBody(sourceJson(src), items, discovery.strays));
}

/**
 * A stray's `--pack` line goes to Next, its words to machine mode alone; a
 * stray with none is a warning.
 */
function tellStrays(notices: readonly StrayNotice[], ui: Ui): void {
	for (const notice of notices) {
		if ("subject" in notice) {
			ui.warn(machineOnly(notice.plain));
			ui.next(adviceItem(notice, homedir()));
		} else {
			ui.warn(notice);
		}
	}
}

/** Reads the source and decides what it offers, telling its strays. */
async function choose(
	src: FetchedSource,
	selection: Selection,
	manifest: Manifest,
	scope: Scope,
	ui: Ui,
): Promise<Chosen> {
	const discovery = await discoverSource(src, selection, ui);
	const packed = await skillsInInstalledPacks(
		discovery,
		manifest,
		sourceIdOfFetched(src),
		scope.root,
	);
	const choice = chooseItems(
		discovery,
		selection,
		choiceContext(src, scope.name, packed),
	);
	tellStrays(choice.strayNotices, ui);
	return { outcome: choice.outcome, discovery };
}

/**
 * Runs what follows reading the source with its row owed: a stop of any
 * kind, a refusal or cancel through the Ui, an exit or a crash, draws the row
 * first unless it's drawn.
 */
async function owingRow(
	row: SourceRow,
	ui: Ui,
	run: (ui: Ui) => Promise<void>,
): Promise<void> {
	try {
		await run(stoppingUi(ui, () => row.stop()));
	} catch (err) {
		row.stop();
		throw err;
	}
}

async function pickItems(
	{ outcome, discovery }: Chosen,
	src: FetchedSource,
	row: SourceRow,
	ui: Ui,
): Promise<Picked> {
	const picked = await settle(outcome, src, discovery, row, ui);
	const keyed = await keyItems(picked, src.key, src.rootName, src.root);
	if (!keyed.ok) {
		return refuse(src, keyed.message, ui);
	}
	return {
		items: keyed.items,
		...(outcome.kind === "menu" ? { offered: outcome.items.length } : {}),
	};
}

/**
 * The source's row, its block measured from every item the choice may
 * install, the companions its packs name as read here, and every skill it
 * says something of.
 */
async function sourceRow(
	src: FetchedSource,
	{ outcome, discovery }: Chosen,
	alone: boolean,
	ui: Ui,
): Promise<SourceRow> {
	const offered = offeredItems(discovery);
	const head = headOf(src, offered);
	const notes = notesOf(outcome).map(shownHeld);
	const items = choiceItems(outcome);
	const paths = items.map(itemPath);
	const { companions } = await namedCompanions(
		alone ? [] : namingPacks(items.map((item) => ({ item, src }))),
		new Set(paths),
		src,
	);
	const shown = [...paths, ...companions.map(({ path }) => path)];
	return new SourceRow(
		ui.block([sourceSubject(head, shown, notes, src.rootName)]),
		head,
		holdings(offered),
		notes,
		src.rootName,
	);
}

/** The items as the menu and `--list` offer them, a pack counted as its copy will count it. */
async function itemChoices(
	items: readonly InstallItem[],
	src: FetchedSource,
): Promise<Choice<InstallItem>[]> {
	const offers = await Promise.all(
		items.map(async (item) => ({
			item,
			hint:
				item.kind === "pack"
					? packKind(await packCounts(item.pack, src.root))
					: skillHint(item.skill),
		})),
	);
	return offerChoices(offers, src.rootName);
}

/** A held skill's note as the terminal tells it: a local pack's key shortened against the home folder. */
function shownHeld(note: SkillNote): SkillNote {
	if (note.heldBy === undefined) {
		return note;
	}
	const pack = homeShortened(note.heldBy, homedir());
	return { ...note, heldBy: pack, detail: heldDetail(pack) };
}

/** What a choice may install: its items, or everything its menu offers. */
function choiceItems(outcome: ChoiceOutcome): InstallItem[] {
	switch (outcome.kind) {
		case "install":
			return outcome.items;
		case "menu":
			return outcome.items;
		case "refuse":
			return [];
	}
}

function notesOf(outcome: ChoiceOutcome): SkillNote[] {
	return outcome.kind === "refuse" ? [] : outcome.notes;
}

/** Machine mode's notes; at a terminal, the source's row tells them. */
function tellNotes(notes: readonly SkillNote[], ui: Ui): void {
	for (const { plain } of notes) {
		ui.note(machineOnly(plain));
	}
}

async function discoverSource(
	src: FetchedSource,
	selection: Selection,
	ui: Ui,
): Promise<Discovery> {
	try {
		return await discover(src.root, {
			...(src.startPath !== undefined ? { startPath: src.startPath } : {}),
			forcePack: selection.kind === "pack",
			rootName: src.rootName,
			onWarn: (message) => ui.warn(sentence(message)),
		});
	} catch (err) {
		if (err instanceof StartPathError) {
			return refuse(src, await startPathMessage(err, src), ui);
		}
		if (isEngineError(err)) {
			return refuse(src, errorMessage(err), ui);
		}
		throw err;
	}
}

/**
 * A start path that isn't at the latest release, which an add with no version
 * resolves to, may be on the default branch already: says how to add it from
 * there. Naming that branch takes an `ls-remote`, never a second clone.
 */
async function startPathMessage(
	err: StartPathError,
	src: FetchedSource,
): Promise<string> {
	if (src.latestRelease === undefined || src.cloneUrl === null) {
		return err.message;
	}
	const branch = await fetchDefaultBranch(src.cloneUrl).catch(() => null);
	const fromBranch = locateSource(
		addSourceFor(src.key, src.cloneUrl),
		src.startPath ?? "",
		branch ?? "<branch>",
	);
	return `${err.message} at ${src.latestRelease}, the latest release — to add it from the default branch, use ${fromBranch}, or name a version`;
}

/** The items to install: the choice's, or the menu's pick under the source's row. */
async function settle(
	outcome: ChoiceOutcome,
	src: FetchedSource,
	discovery: Discovery,
	row: SourceRow,
	ui: Ui,
): Promise<InstallItem[]> {
	switch (outcome.kind) {
		case "refuse":
			return refuse(src, outcome.message, ui);
		case "install":
			tellNotes(outcome.notes, ui);
			return outcome.items;
		case "menu": {
			tellNotes(outcome.notes, ui);
			if (ui.mode === "machine") {
				ui.report(
					listingBody(sourceJson(src), outcome.items, discovery.strays),
				);
				return refuse(
					src,
					unansweredMenu(outcome.items, src.rootName),
					ui,
					MENU_FLAGS,
				);
			}
			const asked = askedRow(row.head, row.held, row.notes, row.rootName);
			const choices = await itemChoices(outcome.items, src);
			const picked = await promptForItems(choices, asked, row.block);
			if (picked.length === 0) {
				ui.cancel("Cancelled — nothing selected");
				throw new ExitSignal(0);
			}
			return picked;
		}
	}
}

function refuse(
	src: FetchedSource,
	message: string,
	ui: Ui,
	flags?: string[],
): never {
	return ui.fail(
		failure(`${src.key}: ${message}`),
		flags !== undefined ? { flags } : {},
	);
}

/** What a pick installs from, or why it can't install. */
type Placement =
	| { keyed: KeyedItem; src: FetchedSource }
	| { outcome: ItemOutcome };

/** The picks placed, with the version each resolved to on its own, by key. */
interface Placed extends Picked {
	placements: Placement[];
	versions: ReadonlyMap<string, SourceVersion>;
	/** Every read of the source so far. */
	clones: Clones;
}

interface PlaceContext {
	scope: ScopeName;
	row: SourceRow;
	ui: Ui;
	/** Whether `--pack` was given: its one pick, at the added path, is walked again as a pack. */
	forcePack: boolean;
	/** Whether `--alone` was given, which a suggested add then keeps. */
	alone: boolean;
	/** Every clone the run makes, removed when it ends. */
	tempDirs: string[];
}

/**
 * Where releasables sit below the added path, each pick resolves its version
 * over its own tags and installs from a clone at that version, one clone per
 * distinct ref; a pick tracking HEAD installs from the menu's. Elsewhere every
 * pick installs from the source as read.
 */
async function placePicks(
	picked: Picked,
	src: FetchedSource,
	ctx: PlaceContext,
): Promise<Placed> {
	const { releases } = src;
	const read: Clones = new Map([[src.ref, src]]);
	if (releases === undefined) {
		return {
			...picked,
			placements: picked.items.map((keyed) => ({ keyed, src })),
			versions: new Map(),
			clones: read,
		};
	}
	const resolved = picked.items.map((keyed) => ({
		keyed,
		version: resolveOver(releases.given, releases.tags, itemPath(keyed.item)),
	}));
	const clones = await cloneRefs(
		resolved.flatMap(({ version }) =>
			"unmet" in version ? [] : [version.ref],
		),
		read,
		src,
		ctx,
	);
	const placements: Placement[] = [];
	const versions = new Map<string, SourceVersion>();
	for (const { keyed, version } of resolved) {
		const placed = await placePick(keyed, version, clones, src, ctx);
		placements.push(placed.placement);
		versions.set(keyed.key, placed.version);
	}
	const clashes = clashLines(readyItems(placements), src.rootName);
	if (clashes.length > 0) {
		return refuse(src, clashes.join("\n"), ctx.ui);
	}
	return { ...picked, placements, versions, clones };
}

/**
 * `read`, with each ref it lacks cloned once, under progress in the source's
 * row: the source at that ref, or why its clone failed.
 */
async function cloneRefs(
	refs: readonly (string | null)[],
	read: Clones,
	src: FetchedSource,
	{ row, tempDirs }: PlaceContext,
): Promise<Clones> {
	const clones = new Map(read);
	for (const ref of refs) {
		if (clones.has(ref)) {
			continue;
		}
		const cloning = row.block.task({
			...row.head,
			text: `cloning ${ref ?? "the default branch"}…`,
		});
		try {
			const { tempDir, commit } = await cloneSource({ ...src.repo!, ref });
			tempDirs.push(tempDir);
			clones.set(ref, { ...src, root: tempDir, ref, commit });
		} catch (err) {
			clones.set(ref, errorMessage(err));
		} finally {
			cloning.clear();
		}
	}
	return clones;
}

/**
 * A pick at the version it resolved to: from the menu's clone where that's
 * the menu's own, else found again in its own clone. It fails where no tag of its
 * satisfies the constraint, its clone failed, or its clone doesn't hold it.
 */
async function placePick(
	keyed: KeyedItem,
	resolved: Resolved | Unmet,
	clones: Clones,
	src: FetchedSource,
	ctx: PlaceContext,
): Promise<{ placement: Placement; version: SourceVersion }> {
	if ("unmet" in resolved) {
		return {
			placement: failedPick(keyed, noTagsSatisfy(resolved.unmet, keyed.key)),
			version: { ref: null, commit: null, constraint: resolved.unmet },
		};
	}
	if (resolved.ref === src.ref) {
		return { placement: { keyed, src }, version: versionOf(src) };
	}
	const clone = clones.get(resolved.ref)!;
	if (typeof clone === "string") {
		return {
			placement: failedPick(keyed, clone),
			version: { ...resolved, commit: null },
		};
	}
	const from = { ...clone, constraint: resolved.constraint };
	const { kind } = keyed.item;
	const found = await itemAt(from, itemPath(keyed.item), kind, ctx.forcePack);
	return {
		placement:
			found === null
				? failedPick(keyed, await missingPick(keyed, from, ctx))
				: {
						keyed: {
							...keyed,
							item: found,
							claims: await computeClaims(found, from.root),
						},
						src: from,
					},
		version: versionOf(from),
	};
}

/** Why a pick isn't in its clone, and how to add it from the default branch, as a start path missing from a release says it. */
async function missingPick(
	{ item, key }: KeyedItem,
	from: FetchedSource,
	{ scope, forcePack, alone }: PlaceContext,
): Promise<SubjectMessage> {
	const path = itemPath(item);
	const branch = await fetchDefaultBranch(from.cloneUrl!).catch(() => null);
	const add = agntcCommand(scope, "add", [
		locateSource(
			addSourceFor(from.key, from.cloneUrl),
			path,
			branch ?? "<branch>",
		),
		...(forcePack ? ["--pack"] : []),
		...(alone ? ["--alone"] : []),
	]);
	const detail = `isn't at ${pathLabel(path, from.rootName)} in ${from.ref}`;
	const text = `${key} ${detail}`;
	const lead = "to add it from the default branch:";
	return {
		subject: key,
		detail,
		text,
		remedy: { lead, steps: [{ command: add }] },
		plain: `${text}; ${lead} ${add}`,
	};
}

/** The companions the picked packs name, placed, and those a pack added alone couldn't reach. */
interface Brought {
	companions: PlacedCompanion[];
	unreached: Unreached[];
}

const NONE_BROUGHT: Brought = { companions: [], unreached: [] };

/** Finds the companions of every placed pack, named as each pack is where it installs from. */
async function bringCompanions(
	{ items, placements, clones }: Placed,
	src: FetchedSource,
	manifest: Manifest,
	ctx: PlaceContext,
): Promise<Brought> {
	const { companions, unreached } = await namedCompanions(
		namingPacks(readyItems(placements)),
		new Set(items.map(({ item }) => itemPath(item))),
		src,
		(message) => ctx.ui.warn(sentence(message)),
	);
	return {
		companions: await placeCompanions(companions, {
			src,
			manifest,
			scope: ctx.scope,
			clone: (refs) => cloneRefs(refs, clones, src, ctx),
		}),
		unreached,
	};
}

/** The packs among items to install: only a pack brings companions. */
function namingPacks(
	items: readonly { item: InstallItem; src: FetchedSource }[],
): NamingPack[] {
	return items
		.filter(({ item }) => item.kind === "pack")
		.map(({ item, src }) => ({
			key: keyItem(item, src.key).key,
			path: itemPath(item),
			root: src.root,
		}));
}

function readyItems(
	placements: readonly Placement[],
): (KeyedItem & { src: FetchedSource })[] {
	return placements.flatMap((placement) =>
		"keyed" in placement ? [{ ...placement.keyed, src: placement.src }] : [],
	);
}

function failedPick(
	keyed: KeyedItem,
	reason: string | SubjectMessage,
): Placement {
	return { outcome: failedOutcome(identify(keyed), reason) };
}

/** A failed item's outcome: why, and the remedy apart where the reason has one. */
function failedOutcome(
	identity: ItemIdentity,
	reason: string | SubjectMessage,
): ItemOutcome {
	return {
		...identity,
		status: "failed",
		reason: plainText(reason),
		...(typeof reason === "string" ? {} : { message: reason }),
	};
}

/**
 * Installs each item as its own manifest entry, then draws the source's row.
 * An item that fails or is stopped doesn't stop the others, and the command
 * exits non-zero after the close if any did.
 */
async function installItems(
	placed: Placed,
	brought: Brought,
	src: FetchedSource,
	installed: Manifest,
	context: InstallContext,
	row: SourceRow,
): Promise<void> {
	const { ui, home } = context;
	const { items, offered, versions } = placed;
	const ended = await checkAndCopy(
		placed,
		brought,
		src,
		installed,
		context,
		row,
	);
	const picks = ended.picks.map((outcome) => withVersion(outcome, versions));
	const outcomes = [...picks, ...ended.companions];
	row.draw(
		addedRow(
			row.head,
			offered === undefined ? row.held : pickedDetail(picks, offered),
			[...inItemOrder(picks, items), ...ended.companions],
			row.notes,
			row.rootName,
			home,
			ended.kept,
		),
	);
	queueRemedies(outcomes, ui, home);
	ui.close({ command: "add", counts: addTally(outcomes) });
	ui.report(addBody(sourceJson(src), outcomes));

	if (outcomes.some(failsTheRun)) {
		throw new ExitSignal(1);
	}
}

/** An outcome with the version its item resolved to on its own, where it did. */
function withVersion(
	outcome: ItemOutcome,
	versions: ReadonlyMap<string, SourceVersion>,
): AddOutcome {
	const version = versions.get(outcome.key);
	return version === undefined ? outcome : { ...outcome, version };
}

/** What became of the run's items: the picks in the order they came, the companions in the order named. */
interface Ended {
	picks: ItemOutcome[];
	companions: AddOutcome[];
	/** The companions left as they were already installed. */
	kept: PlacedCompanion[];
}

/**
 * Every item is checked, against the source it installs from, before any
 * install is touched, the companions of the picks clear to copy after the
 * picks; then those clear are copied, under progress in the source's row, and
 * the manifest written.
 */
async function checkAndCopy(
	placed: Placed,
	brought: Brought,
	src: FetchedSource,
	installed: Manifest,
	{ policy, scope, ui, home }: InstallContext,
	row: SourceRow,
): Promise<Ended> {
	const ctx = {
		policy,
		ui,
		home,
		source: sourceIdOfFetched(src),
		scope: scope.name,
		installRoot: scope.root,
		leaving: [],
	};
	const picks = await checkPicks(placed.placements, installed, ctx);
	const clear = new Set(picks.cleared.map(({ keyed }) => keyed.key));
	const coming = broughtBy(brought.companions, clear);
	const companions = await checkCompanions(coming, placed, picks, ctx);

	if (picks.cleared.length > 0) {
		row.copying();
	}
	const copiedPicks = await copyCleared(
		picks.cleared,
		companions.manifest,
		scope.root,
	);
	const copiedCompanions = await copyCleared(
		companions.cleared,
		copiedPicks.manifest,
		scope.root,
		placed.items.map(({ key }) => key),
	);
	for (const note of [...copiedPicks.notes, ...copiedCompanions.notes]) {
		ui.note(sentence(note));
	}
	for (const unreached of brought.unreached) {
		if (clear.has(unreached.key)) {
			ui.note(sentence(unreachedNote(unreached)));
		}
	}
	for (const companion of companions.kept) {
		ui.note(machineOnly(installedNote(companion)));
	}

	await writeManifest(scope.root, copiedCompanions.manifest);
	return {
		picks: [...picks.outcomes, ...copiedPicks.outcomes],
		companions: companionOutcomes(coming, [
			...companions.outcomes,
			...copiedCompanions.outcomes,
		]),
		kept: companions.kept,
	};
}

/** Items checked: those clear to copy, the outcomes of the rest, and the manifest without what was cleared. */
interface Checked {
	manifest: Manifest;
	cleared: ClearedItem[];
	outcomes: ItemOutcome[];
}

async function checkPicks(
	placements: readonly Placement[],
	installed: Manifest,
	ctx: CheckContext,
): Promise<Checked> {
	const checked: Checked = { manifest: installed, cleared: [], outcomes: [] };
	for (const placement of placements) {
		if ("outcome" in placement) {
			checked.outcomes.push(placement.outcome);
		} else {
			await checkInto(checked, placement.keyed, placement.src, ctx);
		}
	}
	return checked;
}

/** Checks an item, adding what it comes to to `checked`. */
async function checkInto(
	checked: Checked,
	keyed: KeyedItem,
	src: FetchedSource,
	ctx: CheckContext,
): Promise<void> {
	const { manifest, outcome, absorbs, cleared } = await checkItem(
		keyed,
		src,
		checked.manifest,
		ctx,
	);
	checked.manifest = manifest;
	if (outcome === null) {
		checked.cleared.push({ keyed, src, absorbs, cleared });
	} else {
		checked.outcomes.push(outcome);
	}
}

/**
 * Checks each companion as an item of its own, once it's clear of the run: of
 * every pick, of the companions before it, and of the entries the run keeps,
 * being a pick's that isn't replaced or a companion's already installed. What
 * a pick's earlier install leaves behind isn't in its way.
 */
async function checkCompanions(
	coming: readonly PlacedCompanion[],
	placed: Placed,
	picks: Checked,
	ctx: CheckContext,
): Promise<Checked & { kept: PlacedCompanion[] }> {
	const checked: Checked = {
		manifest: picks.manifest,
		cleared: [],
		outcomes: [],
	};
	const kept = coming.filter(
		({ key, placement }) =>
			placement.kind === "installed" && picks.manifest[key] !== undefined,
	);
	const clear = picks.cleared.map(({ keyed }) => keyed.key);
	const keptKeys = [...placed.items, ...kept]
		.map(({ key }) => key)
		.filter((key) => !clear.includes(key));
	const leaving = clear.flatMap((key) => picks.manifest[key]?.files ?? []);

	for (const companion of coming.filter((each) => !kept.includes(each))) {
		const fail = (reason: string | SubjectMessage) => {
			checked.outcomes.push(failedOutcome(identityOf(companion), reason));
		};
		const placement = placeBeside(companion.placement, {
			items: [
				...readyItems(placed.placements),
				...checked.cleared.map(({ keyed }) => keyed),
			],
			kept: keptKeys,
			manifest: checked.manifest,
		});
		if (placement.kind === "failed") {
			fail(placement.reason);
			continue;
		}
		try {
			await checkInto(checked, placement.keyed, placement.src, {
				...ctx,
				leaving,
			});
		} catch (err) {
			if (err instanceof ExitSignal) {
				throw err;
			}
			fail(errorMessage(err));
		}
	}
	return { ...checked, kept };
}

function identityOf({ key, path }: PlacedCompanion): ItemIdentity {
	return { key, kind: "pack", path };
}

/** The companions' outcomes in the order named, each with its version and the packs that brought it. */
function companionOutcomes(
	coming: readonly PlacedCompanion[],
	outcomes: readonly ItemOutcome[],
): AddOutcome[] {
	return coming.flatMap(({ key, by, version }) => {
		const outcome = outcomes.find((each) => each.key === key);
		return outcome === undefined
			? []
			: [
					{
						...outcome,
						companionOf: by,
						...(version === undefined ? {} : { version }),
					},
				];
	});
}

/**
 * Copies the items clear to. One that files of an entry in `kept` are still
 * in the way of, as an earlier install that couldn't be removed leaves them,
 * fails untouched.
 */
async function copyCleared(
	cleared: readonly ClearedItem[],
	before: Manifest,
	installRoot: string,
	kept: readonly string[] = [],
): Promise<{ manifest: Manifest; outcomes: ItemOutcome[]; notes: string[] }> {
	let manifest = before;
	const outcomes: ItemOutcome[] = [];
	const notes: string[] = [];
	for (const item of cleared) {
		const inTheWay = keptFiles(item.keyed, kept, manifest);
		if (inTheWay !== null) {
			outcomes.push({
				...failedOutcome(identify(item.keyed), inTheWay),
				...withCleared(item.cleared),
			});
			continue;
		}
		const installed = await installKeyedItem(item, manifest, installRoot);
		manifest = installed.manifest;
		outcomes.push(installed.outcome);
		notes.push(...installed.notes);
	}
	return { manifest, outcomes, notes };
}

/** The outcomes in the order of the items they're about, as the menu listed them. */
function inItemOrder(
	outcomes: readonly AddOutcome[],
	items: readonly KeyedItem[],
): AddOutcome[] {
	const order = new Map(items.map(({ key }, index) => [key, index]));
	return [...outcomes].sort(
		(a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0),
	);
}

/** What the reader can do about an item that didn't install, under Next. */
function queueRemedies(
	outcomes: readonly ItemOutcome[],
	ui: Ui,
	home: string,
): void {
	for (const outcome of outcomes) {
		const item =
			outcome.status !== "installed" && outcome.message !== undefined
				? remedyItem(outcome.message, home)
				: null;
		if (item !== null) {
			ui.next(item);
		}
	}
}

/** A failed item, or one stopped for want of a flag, makes the run exit non-zero. */
function failsTheRun(outcome: ItemOutcome): boolean {
	if (outcome.status === "installed") {
		return false;
	}
	return outcome.status === "failed" || outcome.flags !== undefined;
}

function identify({ item, key }: KeyedItem): ItemIdentity {
	return {
		key,
		kind: item.kind,
		path: itemPath(item),
	};
}

interface InstallContext {
	policy: ConflictPolicy;
	scope: Scope;
	ui: Ui;
	/** The home folder a row shortens a local key against. */
	home: string;
}

interface CheckContext {
	policy: ConflictPolicy;
	ui: Ui;
	home: string;
	/** Where the items come from, for what a pack absorbs. */
	source: SourceId;
	scope: ScopeName;
	installRoot: string;
	/** Install paths the run empties before the item is copied, which are never in its way. */
	leaving: readonly string[];
}

/** An item clear to copy, the source it copies from, the loose skills it takes over and what was cleared out of its way. */
interface ClearedItem {
	keyed: KeyedItem;
	src: FetchedSource;
	absorbs: string[];
	cleared: Clearance[];
}

interface CheckedItem {
	manifest: Manifest;
	/** Why the item won't be copied, or null when it's clear to copy. */
	outcome: ItemOutcome | null;
	/** The loose skills from its own source a pack takes over. */
	absorbs: string[];
	/** What was cleared out of its way. */
	cleared: Clearance[];
}

/**
 * Clears an item for copying: its key, the symlink-escape scan, then whatever
 * files are in its way, under the conflict policy. Files recorded under the
 * item's own key count as its own, so a reinstall doesn't trip either check,
 * and so do a pack's loose skills from its own source, which it absorbs.
 */
async function checkItem(
	keyed: KeyedItem,
	src: FetchedSource,
	manifest: Manifest,
	{ policy, ui, home, source, scope, installRoot, leaving }: CheckContext,
): Promise<CheckedItem> {
	const identity = identify(keyed);
	const refusal =
		keyTaken(identity, src, manifest, scope) ??
		(await escapingSymlink(keyed, src));
	if (refusal !== null) {
		return {
			manifest,
			outcome: failedOutcome(identity, refusal),
			absorbs: [],
			cleared: [],
		};
	}

	const incoming = keyed.claims.map(({ target }) => target);
	const absorbs =
		keyed.item.kind === "pack"
			? claimFiles(keyed.item.pack, incoming, manifest, keyed.key, source)
					.absorbed
			: [];
	const isLeaving = installPathMatcher([
		...absorbs.flatMap((key) => manifest[key]?.files ?? []),
		...leaving,
	]);
	const conflicts = await clearConflicts(
		{
			incomingFiles: incoming.filter((file) => !isLeaving(file)),
			manifest,
			key: keyed.key,
			projectDir: installRoot,
			head: entryHead(keyed.key, src.cloneUrl === null, home),
			home,
		},
		policy,
		ui,
	);
	return {
		manifest: conflicts.manifest,
		outcome:
			conflicts.stop === null
				? null
				: {
						...identity,
						...withCleared(conflicts.cleared),
						...conflicts.stop,
					},
		absorbs,
		cleared: conflicts.cleared,
	};
}

/** What was cleared out of an item's way, for its outcome, when anything was. */
function withCleared(cleared: Clearance[]): Pick<ItemOutcome, "cleared"> {
	return cleared.length === 0 ? {} : { cleared };
}

async function escapingSymlink(
	{ item }: KeyedItem,
	src: FetchedSource,
): Promise<string | null> {
	const check = await checkItemLinks(item, copySourceOf(src));
	return check.ok ? null : check.message;
}

/** What an item is copied from: a fetched source with no commit is a local folder. */
function copySourceOf(src: FetchedSource): CopySource {
	return { root: src.root, local: src.commit === null };
}

interface InstalledItem {
	manifest: Manifest;
	outcome: ItemOutcome;
	notes: string[];
}

/**
 * Removes the files of an earlier install under the item's key and of the
 * loose skills it absorbs, then copies the item. Once their files are removed
 * the absorbed entries go, copy or no copy, and a failed copy drops the key's
 * entry too. A failed removal keeps every entry, so whatever is left stays
 * tracked.
 */
async function installKeyedItem(
	{ keyed, src, absorbs, cleared }: ClearedItem,
	manifest: Manifest,
	installRoot: string,
): Promise<InstalledItem> {
	const { item, key, sourceSubpath } = keyed;
	const identity = {
		...identify(keyed),
		...withCleared(cleared),
	};
	const failed = (reason: string): ItemOutcome => ({
		...identity,
		status: "failed",
		reason,
	});

	const existing = manifest[key];
	const replaced = [key, ...absorbs].flatMap((k) => manifest[k]?.files ?? []);
	if (replaced.length > 0) {
		try {
			await nukeManifestFiles(installRoot, replaced);
		} catch (err) {
			return {
				manifest,
				outcome: failed(
					`couldn't remove its earlier install: ${errorMessage(err)}`,
				),
				notes: [],
			};
		}
	}
	const rest = absorbs.reduce(removeEntry, manifest);

	try {
		const { copiedFiles, assetCounts } = await copyItem(
			item,
			copySourceOf(src),
			installRoot,
		);
		const entry = buildManifestEntry({
			ref: src.ref,
			commit: src.commit,
			files: copiedFiles,
			type: item.kind,
			cloneUrl: src.cloneUrl,
			constraint: src.constraint,
			sourceSubpath,
			localRoot: src.cloneUrl === null ? src.root : undefined,
		});
		return {
			manifest: addEntry(rest, key, entry),
			outcome: {
				...identity,
				status: "installed",
				assetCounts,
				files: copiedFiles,
			},
			notes: absorbs.map((looseKey) => absorptionNote(key, looseKey)),
		};
	} catch (err) {
		const removed = [
			...(existing ? ["its earlier install was removed"] : []),
			...(absorbs.length > 0 ? [takenOverRemoved(absorbs)] : []),
		];
		return {
			manifest: removeEntry(rest, key),
			outcome: failed([errorMessage(err), ...removed].join("; ")),
			notes: [],
		};
	}
}

export const addCommand = new Command("add")
	.description("Install skills and packs from a git repo or local path")
	.argument("<source>", "Git repo (owner/repo[/path]) or local path")
	.option("--skill <names...>", "Install only the named skills")
	.option("--pack", "Install the source path as one pack")
	.option("--all", "Install everything found")
	.option("--list", "Show what the source holds without installing anything")
	.option("--alone", "Leave out the companions a pack names")
	.option("--overwrite", "Replace files in the way without asking")
	.addOption(new Option("--plugin", "Renamed to --pack").hideHelp())
	.addOption(globalOption())
	.addOption(jsonOption())
	.action(
		commandAction("add", (ui, scope, source: string, options: AddOptions) =>
			runAdd(source, options, ui, scope),
		),
	);
