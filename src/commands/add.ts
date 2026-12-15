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
import { cleanupTempDir, cloneSource, reachError } from "../git-clone.js";
import { fetchDefaultBranch, fetchRemoteTags } from "../git-utils.js";
import {
	clashLines,
	type InstallItem,
	itemPath,
	type KeyedItem,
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

/** A source ready to install from: its files on disk and how it is recorded. */
interface FetchedSource {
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
	/** Set where each pick resolves its own version and installs from a clone of its own. */
	releases?: Releases;
}

interface TagResolutionResult {
	parsed: ParsedSource;
	constraint: string | undefined;
	/** Set where releasables sit below the added path, which is then read at the default branch's head. */
	releases?: Releases;
}

/**
 * Where releasables sit below the added path: the source as given and the
 * repo's tags, over which each pick resolves its own version.
 */
interface Releases {
	given: TaggedSource;
	tags: string[];
}

/** A source whose versions resolve over the repo's tags: a remote one, but for a tree URL, whose ref is given. */
type TaggedSource = Exclude<ParsedSource, { type: "local-path" | "tree-url" }>;

/** A version resolved: its ref, null to track HEAD, and any constraint it records. */
interface Resolved {
	ref: string | null;
	constraint: string | undefined;
}

/** A constraint none of an item's tags satisfies. */
interface Unmet {
	unmet: string;
}

const ENGINE_ERRORS = [StartPathError, PathTraversalError, PackConflictError];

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
	const tags = await listTags(parsed);
	const given = { ...parsed, ref: heldForm(parsed.ref, tags) };
	const path = given.startPath ?? "";
	if (releasedBelow(tags, path) && resolvesPerPick(given.ref)) {
		return {
			parsed: { ...given, ref: menuRef(given.ref, tags) },
			constraint: undefined,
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

/** A listing that fails mustn't break a ref add: the ref is taken as given. */
function listTags(parsed: TaggedSource): Promise<string[]> {
	const listing = fetchRemoteTags(resolveCloneUrl(parsed)).catch(
		(err: unknown) => {
			throw reachError(parsed, err);
		},
	);
	return parsed.ref === null ? listing : listing.catch((): string[] => []);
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
function resolveOver(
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

function noTagsSatisfy(constraint: string, key: string): string {
	return `No tags satisfy constraint ${constraint} for ${key}`;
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
		const row = sourceRow(src, chosen, ui);
		const policy = conflictPolicy(options.overwrite === true, ui.mode);
		await owingRow(row, ui, async (ui) => {
			const picked = await pickItems(chosen, src, row, ui);
			const placed = await placePicks(picked, src, {
				scope: scope.name,
				row,
				ui,
				forcePack: selection.selection.kind === "pack",
				tempDirs,
			});
			await installItems(
				placed,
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
	{ parsed, constraint, releases }: TagResolutionResult,
	fetched: { root: string; commit: string | null },
): FetchedSource {
	const version = typed.constraint ?? typed.ref;
	const common = {
		key: parsed.manifestKey,
		root: fetched.root,
		ref: parsed.ref,
		commit: fetched.commit,
		constraint,
		...(version !== null ? { version } : {}),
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

function sourceIdOfFetched(src: FetchedSource): SourceId {
	return src.cloneUrl === null
		? { kind: "local", root: src.root, exact: true }
		: { kind: "remote", cloneUrl: src.cloneUrl };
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
 * install and every skill it says something of.
 */
function sourceRow(
	src: FetchedSource,
	{ outcome, discovery }: Chosen,
	ui: Ui,
): SourceRow {
	const offered = offeredItems(discovery);
	const head = headOf(src, offered);
	const notes = notesOf(outcome).map(shownHeld);
	const items = choiceItems(outcome).map(itemPath);
	return new SourceRow(
		ui.block([sourceSubject(head, items, notes, src.rootName)]),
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
		if (ENGINE_ERRORS.some((engineError) => err instanceof engineError)) {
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
}

interface PlaceContext {
	scope: ScopeName;
	row: SourceRow;
	ui: Ui;
	/** Whether `--pack` was given: its one pick, at the added path, is walked again as a pack. */
	forcePack: boolean;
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
	if (releases === undefined) {
		return {
			...picked,
			placements: picked.items.map((keyed) => ({ keyed, src })),
			versions: new Map(),
		};
	}
	const resolved = picked.items.map((keyed) => ({
		keyed,
		version: resolveOver(releases.given, releases.tags, itemPath(keyed.item)),
	}));
	const clones = await cloneRefs(
		resolved.flatMap(({ version }) =>
			"unmet" in version ? [] : (cloneRef(version, src) ?? []),
		),
		src,
		releases,
		ctx,
	);
	const placements: Placement[] = [];
	const versions = new Map<string, SourceVersion>();
	for (const { keyed, version } of resolved) {
		const placed = await placePick(keyed, version, clones, src, ctx);
		placements.push(placed.placement);
		versions.set(keyed.key, placed.version);
	}
	const clashes = clashLines(
		placements.flatMap((placement) =>
			"keyed" in placement ? [placement.keyed] : [],
		),
		src.rootName,
	);
	if (clashes.length > 0) {
		return refuse(src, clashes.join("\n"), ctx.ui);
	}
	return { ...picked, placements, versions };
}

/** Each distinct ref cloned once, under progress in the source's row: the source at it, or why its clone failed. */
async function cloneRefs(
	refs: readonly string[],
	src: FetchedSource,
	releases: Releases,
	{ row, tempDirs }: PlaceContext,
): Promise<Map<string, FetchedSource | string>> {
	const clones = new Map<string, FetchedSource | string>();
	for (const ref of new Set(refs)) {
		const cloning = row.block.task({ ...row.head, text: `cloning ${ref}…` });
		try {
			const { tempDir, commit } = await cloneSource({
				...releases.given,
				ref,
			});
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
	clones: ReadonlyMap<string, FetchedSource | string>,
	src: FetchedSource,
	ctx: PlaceContext,
): Promise<{ placement: Placement; version: SourceVersion }> {
	if ("unmet" in resolved) {
		return {
			placement: failedPick(keyed, noTagsSatisfy(resolved.unmet, keyed.key)),
			version: { ref: null, commit: null, constraint: resolved.unmet },
		};
	}
	const ref = cloneRef(resolved, src);
	if (ref === null) {
		return { placement: { keyed, src }, version: versionOf(src) };
	}
	const clone = clones.get(ref)!;
	if (typeof clone === "string") {
		return {
			placement: failedPick(keyed, clone),
			version: { ...resolved, commit: null },
		};
	}
	const from = { ...clone, constraint: resolved.constraint };
	const found = await refind(keyed, from, ctx.forcePack);
	return {
		placement:
			found === null
				? failedPick(keyed, await missingPick(keyed, from, ctx))
				: { keyed: found, src: from },
		version: versionOf(from),
	};
}

/** The ref a pick clones apart; null where it resolved to the menu's own read, HEAD or the tag given. */
function cloneRef(resolved: Resolved, src: FetchedSource): string | null {
	return resolved.ref === src.ref ? null : resolved.ref;
}

function versionOf({ ref, commit, constraint }: FetchedSource): SourceVersion {
	return { ref, commit, constraint };
}

/**
 * The pick as its clone holds it: the walk from its path there must give one
 * item of its kind at that path, keyed as before and claiming what it holds
 * there. Null where it doesn't.
 */
async function refind(
	keyed: KeyedItem,
	from: FetchedSource,
	forcePack: boolean,
): Promise<KeyedItem | null> {
	const path = itemPath(keyed.item);
	const found = await discover(from.root, {
		startPath: path,
		forcePack,
		rootName: from.rootName,
	}).catch((err: unknown) => {
		if (ENGINE_ERRORS.some((engineError) => err instanceof engineError)) {
			return null;
		}
		throw err;
	});
	const items = found === null ? [] : offeredItems(found);
	const item = items.length === 1 ? items[0] : undefined;
	if (
		item === undefined ||
		item.kind !== keyed.item.kind ||
		itemPath(item) !== path
	) {
		return null;
	}
	return { ...keyed, item, claims: await computeClaims(item, from.root) };
}

/** Why a pick isn't in its clone, and how to add it from the default branch, as a start path missing from a release says it. */
async function missingPick(
	{ item, key }: KeyedItem,
	from: FetchedSource,
	{ scope, forcePack }: PlaceContext,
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
	{ items, offered, placements, versions }: Placed,
	src: FetchedSource,
	installed: Manifest,
	context: InstallContext,
	row: SourceRow,
): Promise<void> {
	const { ui, home } = context;
	const outcomes = (
		await checkAndCopy(placements, src, installed, context, row)
	).map((outcome) => withVersion(outcome, versions));
	row.draw(
		addedRow(
			row.head,
			offered === undefined ? row.held : pickedDetail(outcomes, offered),
			inItemOrder(outcomes, items),
			row.notes,
			row.rootName,
			home,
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

/**
 * Every item is checked, against the source it installs from, before any
 * install is touched; then those clear to copy are copied, under progress in
 * the source's row, and the manifest written. The outcomes, in the order they
 * came.
 */
async function checkAndCopy(
	placements: readonly Placement[],
	src: FetchedSource,
	installed: Manifest,
	{ policy, scope, ui, home }: InstallContext,
	row: SourceRow,
): Promise<ItemOutcome[]> {
	const installRoot = scope.root;
	let manifest = installed;
	const outcomes: ItemOutcome[] = [];
	const cleared: ClearedItem[] = [];
	const ctx = {
		policy,
		ui,
		home,
		source: sourceIdOfFetched(src),
		scope: scope.name,
	};

	for (const placement of placements) {
		if ("outcome" in placement) {
			outcomes.push(placement.outcome);
			continue;
		}
		const { keyed, src: from } = placement;
		const checked = await checkItem(keyed, from, manifest, installRoot, ctx);
		manifest = checked.manifest;
		if (checked.outcome === null) {
			cleared.push({
				keyed,
				src: from,
				absorbs: checked.absorbs,
				cleared: checked.cleared,
			});
		} else {
			outcomes.push(checked.outcome);
		}
	}

	if (cleared.length > 0) {
		row.copying();
	}
	const notes: string[] = [];
	for (const item of cleared) {
		const installed = await installKeyedItem(item, manifest, installRoot);
		manifest = installed.manifest;
		outcomes.push(installed.outcome);
		notes.push(...installed.notes);
	}
	for (const note of notes) {
		ui.note(sentence(note));
	}

	await writeManifest(installRoot, manifest);
	return outcomes;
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
	installRoot: string,
	{ policy, ui, home, source, scope }: CheckContext,
): Promise<CheckedItem> {
	const identity = identify(keyed);
	const refusal =
		keyTaken(keyed, src, manifest, scope) ??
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
	const isAbsorbed = installPathMatcher(
		absorbs.flatMap((key) => manifest[key]?.files ?? []),
	);
	const conflicts = await clearConflicts(
		{
			incomingFiles: incoming.filter((file) => !isAbsorbed(file)),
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

/**
 * Why the item can't install under its key: the entry already there isn't an
 * earlier install of it, being from another repo (keys don't name the host),
 * another type or another path. Replacing that entry is the user's call:
 * remove it, then add, as its remedy says.
 */
function keyTaken(
	{ key, item }: KeyedItem,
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
	if (
		otherRepo === null &&
		type === item.kind &&
		from === sourcePathOf(item, src)
	) {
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
function sourcePathOf(item: InstallItem, src: FetchedSource): string {
	const path = itemPath(item);
	return src.commit === null ? join(src.root, path) : path;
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
	.option("--overwrite", "Replace files in the way without asking")
	.addOption(new Option("--plugin", "Renamed to --pack").hideHelp())
	.addOption(globalOption())
	.addOption(jsonOption())
	.action(
		commandAction("add", (ui, scope, source: string, options: AddOptions) =>
			runAdd(source, options, ui, scope),
		),
	);
