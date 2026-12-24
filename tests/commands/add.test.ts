import { createHash } from "node:crypto";
import {
	access,
	chmod,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: vi.fn(actual.homedir) };
});

vi.mock("../../src/git-clone.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/git-clone.js")>()),
	cloneSource: vi.fn(),
	cleanupTempDir: vi.fn(),
}));

vi.mock("../../src/git-utils.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/git-utils.js")>()),
	fetchRemoteTags: vi.fn(),
	fetchDefaultBranch: vi.fn(),
}));

vi.mock("../../src/collision-resolve.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/collision-resolve.js")>()),
	resolveCollisions: vi.fn(),
}));

vi.mock("../../src/unmanaged-resolve.js", () => ({
	resolveUnmanagedConflicts: vi.fn(),
}));

vi.mock("../../src/nuke-files.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/nuke-files.js")>()),
	nukeManifestFiles: vi.fn(),
	removePathsInTheWay: vi.fn(),
}));

vi.mock("../../src/copy-item.js", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../src/copy-item.js")>();
	return {
		...actual,
		copyItem: vi.fn(),
		checkItemLinks: vi.fn(actual.checkItemLinks),
	};
});

vi.mock("../../src/copy-pack.js", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../src/copy-pack.js")>();
	return { ...actual, listAgentFiles: vi.fn(actual.listAgentFiles) };
});

import { resolveCollisions } from "../../src/collision-resolve.js";
import { addCommand, runAdd } from "../../src/commands/add.js";
import { checkItemLinks, copyItem } from "../../src/copy-item.js";
import { listAgentFiles } from "../../src/copy-pack.js";
import type { AddItemJson } from "../../src/documents.js";
import { ExitSignal } from "../../src/exit-signal.js";
import { cleanupTempDir, cloneSource } from "../../src/git-clone.js";
import { fetchDefaultBranch, fetchRemoteTags } from "../../src/git-utils.js";
import type { EntryType, Manifest, ManifestEntry } from "../../src/manifest.js";
import {
	type Message,
	machineOnly,
	plainText,
	sentence,
} from "../../src/message.js";
import {
	nukeManifestFiles,
	removePathsInTheWay,
} from "../../src/nuke-files.js";
import type {
	BlockSubject,
	Child,
	NextItem,
	Progress,
	Row,
	RowHead,
	Status,
} from "../../src/terminal/types.js";
import type { AddTally, Asked, Tally } from "../../src/ui.js";
import { resolveUnmanagedConflicts } from "../../src/unmanaged-resolve.js";
import { type MachineRun, runMachine } from "../helpers/machine.js";
import { type TestUi, testUi } from "../helpers/test-ui.js";

const actualNuke = await vi.importActual<
	typeof import("../../src/nuke-files.js")
>("../../src/nuke-files.js");
const actualCopyItem = await vi.importActual<
	typeof import("../../src/copy-item.js")
>("../../src/copy-item.js");

const mockCloneSource = vi.mocked(cloneSource);
const mockCleanupTempDir = vi.mocked(cleanupTempDir);
const mockFetchRemoteTags = vi.mocked(fetchRemoteTags);
const mockFetchDefaultBranch = vi.mocked(fetchDefaultBranch);
const mockResolveCollisions = vi.mocked(resolveCollisions);
const mockResolveUnmanaged = vi.mocked(resolveUnmanagedConflicts);
const mockNuke = vi.mocked(nukeManifestFiles);
const mockRemovePaths = vi.mocked(removePathsInTheWay);
const mockCopyItem = vi.mocked(copyItem);
const mockCheckItemLinks = vi.mocked(checkItemLinks);
const mockListAgentFiles = vi.mocked(listAgentFiles);

const SHA = "c".repeat(40);
const PACK = { type: "pack" };

let testDir: string;
let projectDir: string;
let upstreamDir: string;
let cloneDir: string;
let ui: TestUi;

beforeEach(async () => {
	vi.clearAllMocks();
	ui = testUi();
	testDir = await realpath(await mkdtemp(join(tmpdir(), "agntc-add-")));
	projectDir = join(testDir, "project");
	upstreamDir = join(testDir, "upstream");
	cloneDir = join(testDir, "clone");
	await mkdir(projectDir, { recursive: true });
	await mkdir(upstreamDir, { recursive: true });
	vi.spyOn(process, "cwd").mockReturnValue(projectDir);

	mockFetchRemoteTags.mockResolvedValue([]);
	mockFetchDefaultBranch.mockResolvedValue("main");
	mockCloneSource.mockImplementation(async () => {
		await cp(upstreamDir, cloneDir, { recursive: true });
		return { tempDir: cloneDir, commit: SHA };
	});
	mockCleanupTempDir.mockResolvedValue(undefined);
	mockNuke.mockImplementation(actualNuke.nukeManifestFiles);
	mockRemovePaths.mockImplementation(actualNuke.removePathsInTheWay);
	mockCopyItem.mockImplementation(actualCopyItem.copyItem);
	mockCheckItemLinks.mockImplementation(actualCopyItem.checkItemLinks);
	mockResolveCollisions.mockImplementation(async (_, manifest) => ({
		resolved: true,
		updatedManifest: manifest,
	}));
	mockResolveUnmanaged.mockResolvedValue({ approved: [], cancelled: [] });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(testDir, { recursive: true, force: true });
});

/** Writes files under the upstream repo; a non-string value is written as JSON. */
async function upstream(files: Record<string, string | object>): Promise<void> {
	await write(upstreamDir, files);
}

async function write(
	base: string,
	files: Record<string, string | object>,
): Promise<void> {
	for (const [path, content] of Object.entries(files)) {
		const full = join(base, path);
		await mkdir(dirname(full), { recursive: true });
		await writeFile(
			full,
			typeof content === "string" ? content : JSON.stringify(content),
		);
	}
}

async function installed(path: string): Promise<boolean> {
	return access(join(projectDir, path)).then(
		() => true,
		() => false,
	);
}

async function manifest(): Promise<Manifest> {
	const raw = await readFile(
		join(projectDir, ".agntc", "manifest.json"),
		"utf-8",
	).catch(() => "{}");
	return JSON.parse(raw) as Manifest;
}

/** An entry from an earlier install that owns `files`. */
function installedEntry(
	files: string[],
	type: EntryType = "skill",
): ManifestEntry {
	return {
		ref: null,
		commit: "old",
		installedAt: "2026-01-01T00:00:00.000Z",
		files,
		type,
		cloneUrl: null,
	};
}

async function seedManifest(entries: Manifest): Promise<void> {
	await write(projectDir, { ".agntc/manifest.json": entries });
}

/** Everything add showed at the terminal, as the double took it. */
interface Drawn {
	/** Each block's subjects, as it opened with them. */
	subjects: BlockSubject[][];
	/** What each task said it was doing, in the order they started. */
	progress: Progress[];
	/** What each question was asked under. */
	asked: Asked[];
	rows: Row[];
	warnings: Message[];
	notes: Message[];
	next: NextItem[];
	/** What each close was given to count. */
	tally: Tally[];
	cancelled: string[];
	/** What each failure said, as machine mode words it. */
	failed: string[];
}

function drawn(): Drawn {
	return {
		subjects: ui.block.mock.calls.map(([subjects]) => [...subjects]),
		progress: ui.blocks.flatMap((block) =>
			block.task.mock.calls.map(([step]) => step),
		),
		asked: ui.blocks.flatMap((block) =>
			block.multiselect.mock.calls.map(([row]) => row),
		),
		rows: ui.rows(),
		warnings: ui.warn.mock.calls.map(([message]) => message),
		notes: ui.note.mock.calls.map(([message]) => message),
		next: ui.next.mock.calls.map(([item]) => item),
		tally: ui.close.mock.calls.map(([tally]) => tally),
		cancelled: ui.cancel.mock.calls.map(([message]) => message),
		failed: ui.fail.mock.calls.map(([message]) => plainText(message)),
	};
}

/** What a run drew: nothing, but for what's given. */
function screen(drew: Partial<Drawn>): Drawn {
	return {
		subjects: [],
		progress: [],
		asked: [],
		rows: [],
		warnings: [],
		notes: [],
		next: [],
		tally: [],
		cancelled: [],
		failed: [],
		...drew,
	};
}

const SOURCE: RowHead = { subject: "owner/repo", meta: "HEAD" };
const CLONING: Progress = { text: "cloning owner/repo…" };

function copying(head: RowHead = SOURCE): Progress {
	return { ...head, text: "copying…" };
}

/** The source's block subject: its head, and every name it measures, several each given a glyph's room. */
/** An item as its row names it: by name, or by name with the path telling it apart. */
type Named = string | { name: string; aside: string };

function named(each: Named): Child {
	return typeof each === "string" ? { name: each } : each;
}

function measured(head: RowHead, ...names: Named[]): BlockSubject {
	return {
		...head,
		children: names.map((each) =>
			names.length > 1
				? { ...named(each), status: "done" as const }
				: named(each),
		),
	};
}

/** The same, with the skills left out the row may tell of, each given its glyph's room. */
function measuredWith(
	head: RowHead,
	items: Named[],
	notes: string[],
): BlockSubject {
	const { children = [] } = measured(head, ...items);
	return {
		...head,
		children: [
			...children,
			...notes.map((name) => ({ name, status: "note" as const })),
		],
	};
}

/** The source's row: what it holds, its children beneath it. */
function sourceRow(
	held: string,
	children: Child[] = [],
	status: Status = "done",
	head: RowHead = SOURCE,
): Row {
	return {
		status,
		...head,
		detail: held,
		...(children.length > 0 ? { children } : {}),
	};
}

const skill = (name: string): Child => ({ name, detail: "skill" });

/** The source's row as a stop before the copy leaves it: unchanged, holding `held`. */
function unchanged(
	held: string,
	children: Child[] = [],
	head: RowHead = SOURCE,
): Row {
	return sourceRow(held, children, "unchanged", head);
}

/** A remote run refused once it had cloned, the refusal all it said. */
function refusedAfterClone(failed: string, drew: Partial<Drawn> = {}): Drawn {
	return screen({
		subjects: [[]],
		progress: [CLONING],
		failed: [failed],
		...drew,
	});
}

/** The one close of a run, counting `counts`. */
function closed(counts: AddTally): Tally[] {
	return [{ command: "add", counts }];
}

/** A stray's Next item: what it has that won't install, and the `--pack` line that would. */
function packLine(subject: string, dirs: string, command: string): NextItem {
	return {
		subject,
		remedy: {
			lead: `has ${dirs} that won't be installed. To install them as a pack:`,
			steps: [{ command }],
		},
	};
}

/** The Ui add hands its steps: the test's, its stops drawing the source's row first. */
function interactive(): unknown {
	return expect.objectContaining({ mode: "interactive" });
}

async function exitCode(run: Promise<void>): Promise<number | null> {
	const err = await run.then(
		() => null,
		(error: unknown) => error,
	);
	if (err === null) {
		return null;
	}
	if (err instanceof ExitSignal) {
		return err.code;
	}
	throw err;
}

describe("add command", () => {
	describe("options", () => {
		function option(flag: string) {
			return addCommand.options.find((o) => o.long === flag);
		}

		it("takes --skill names, --pack, --all, --alone and the hidden --plugin", () => {
			expect(option("--skill")?.variadic).toBe(true);
			expect(option("--pack")).toBeDefined();
			expect(option("--all")).toBeDefined();
			expect(option("--plugin")?.hidden).toBe(true);
			expect(option("--alone")).toBeDefined();
		});
	});

	describe("flags", () => {
		it("refuses clashing flags before reading the source", async () => {
			const code = await exitCode(
				runAdd("owner/repo", { skill: ["a"], pack: true }, ui),
			);

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				screen({ failed: ["--skill and --pack can't be combined"] }),
			);
			expect(ui.header).toHaveBeenCalledBefore(ui.fail);
			expect(mockCloneSource).not.toHaveBeenCalled();
		});

		it("notes --plugin is now --pack and bundles the source as one pack", async () => {
			await upstream({ "skills/a/SKILL.md": "", "skills/b/SKILL.md": "" });

			await runAdd("owner/repo", { plugin: true }, ui);

			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "repo")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow("1 pack", [{ name: "repo", detail: "pack · 2 skills" }]),
					],
					notes: [sentence("--plugin is now --pack")],
					tally: closed({ installed: 1 }),
				}),
			);
			expect(await manifest()).toEqual({
				"owner/repo": expect.objectContaining({
					type: "pack",
					files: [".claude/skills/a/", ".claude/skills/b/"],
				}),
			});
		});

		it("takes --plugin alongside --pack", async () => {
			await upstream({ "skills/a/SKILL.md": "" });

			await runAdd("owner/repo", { plugin: true, pack: true }, ui);

			expect((await manifest())["owner/repo"]).toMatchObject({ type: "pack" });
		});
	});

	describe("source", () => {
		it("clones a remote source, installs from it and cleans the clone up", async () => {
			await upstream({ "SKILL.md": "" });

			await runAdd("owner/repo", {}, ui);

			expect(mockCloneSource).toHaveBeenCalledWith(
				expect.objectContaining({ owner: "owner", repo: "repo", ref: null }),
			);
			expect(await installed(".claude/skills/repo/SKILL.md")).toBe(true);
			expect(mockCleanupTempDir).toHaveBeenCalledWith(cloneDir);
		});

		it("refuses, naming the error, when the clone fails", async () => {
			mockCloneSource.mockRejectedValue(new Error("git clone failed"));

			const code = await exitCode(runAdd("owner/repo", {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				screen({
					subjects: [[]],
					progress: [CLONING],
					failed: ["git clone failed"],
				}),
			);
			const [cloning] = ui.blocks[0]!.tasks;
			expect(cloning!.clear).toHaveBeenCalledBefore(ui.fail);
			expect(cloning!.settle).not.toHaveBeenCalled();
			expect(await manifest()).toEqual({});
		});

		it("clears the clone's progress once it's cloned", async () => {
			await upstream({ "SKILL.md": "" });

			await runAdd("owner/repo", {}, ui);

			const [cloning] = ui.blocks[0]!.tasks;
			expect(cloning!.clear).toHaveBeenCalledOnce();
			expect(cloning!.settle).not.toHaveBeenCalled();
		});

		it("refuses a malformed source without cloning", async () => {
			const code = await exitCode(runAdd("not-a-source", {}, ui));

			expect(code).toBe(1);
			expect(mockCloneSource).not.toHaveBeenCalled();
		});

		it("still cleans the clone up when the add fails", async () => {
			await upstream({ "README.md": "" });

			await exitCode(runAdd("owner/repo", {}, ui));

			expect(mockCleanupTempDir).toHaveBeenCalledWith(cloneDir);
		});

		it("installs a local folder in place, keyed by its path and named after it", async () => {
			const local = join(testDir, "my-skills");
			await write(local, { "skills/a/SKILL.md": "", "b/SKILL.md": "" });

			await runAdd(local, { all: true }, ui);

			expect(mockCloneSource).not.toHaveBeenCalled();
			expect(mockFetchRemoteTags).not.toHaveBeenCalled();
			expect(await manifest()).toEqual({
				[`${local}/b`]: expect.objectContaining({
					ref: null,
					commit: null,
					cloneUrl: null,
					type: "skill",
					localRoot: local,
				}),
				[`${local}/a`]: expect.objectContaining({
					sourceSubpath: "skills/a",
					localRoot: local,
				}),
			});
			const head = { subject: local, meta: "local" };
			expect(drawn()).toEqual(
				screen({
					subjects: [[measured(head, "b", "a")]],
					progress: [copying(head)],
					rows: [sourceRow("2 skills", [skill("b"), skill("a")], "done", head)],
					tally: closed({ installed: 2 }),
				}),
			);
		});

		it("names a local source under the home folder from it", async () => {
			const home = join(testDir, "home");
			vi.mocked(homedir).mockReturnValueOnce(home);
			const local = join(home, "my-skills");
			await write(local, { "SKILL.md": "" });

			await runAdd(local, {}, ui);

			expect(ui.rows()).toEqual([
				sourceRow("1 skill", [skill("my-skills")], "done", {
					subject: "~/my-skills",
					meta: "local",
				}),
			]);
		});

		it("names a local pack holding a skill from the home folder, keeping its whole key for machine mode", async () => {
			const home = join(testDir, "home");
			const real = vi.mocked(homedir).getMockImplementation();
			vi.mocked(homedir).mockReturnValue(home);
			const local = join(home, "my-skills");
			await write(local, {
				"skills/api/SKILL.md": "",
				"skills/jobs/SKILL.md": "",
			});
			await write(projectDir, { ".claude/skills/api/SKILL.md": "" });
			await seedManifest({
				[`${local}/p`]: {
					...installedEntry([".claude/skills/api/"], "pack"),
					commit: null,
					localRoot: local,
				},
			});

			try {
				await runAdd(local, { skill: ["api", "jobs"] }, ui);
			} finally {
				vi.mocked(homedir).mockImplementation(real ?? (() => ""));
			}

			expect(ui.rows()).toEqual([
				sourceRow(
					"2 skills",
					[
						skill("jobs"),
						{
							name: "api",
							status: "note",
							detail: "already installed as part of the pack ~/my-skills/p",
						},
					],
					"done",
					{ subject: "~/my-skills", meta: "local" },
				),
			]);
			expect(drawn().notes).toEqual([
				machineOnly(`api is already installed as part of the pack ${local}/p`),
			]);
		});

		it("names a local root skill after the folder", async () => {
			const local = join(testDir, "solo-skill");
			await write(local, { "SKILL.md": "" });

			await runAdd(local, {}, ui);

			expect(
				await installed(`.claude/skills/${basename(local)}/SKILL.md`),
			).toBe(true);
			expect(Object.keys(await manifest())).toEqual([local]);
		});

		it("walks a tree URL from its path at its ref, with no tag lookup", async () => {
			mockFetchRemoteTags.mockResolvedValue(["tools/v1.0.0"]);
			await upstream({
				"tools/lint/SKILL.md": "",
				"other/SKILL.md": "",
			});

			await runAdd("https://github.com/owner/repo/tree/main/tools", {}, ui);

			expect(mockFetchRemoteTags).not.toHaveBeenCalled();
			expect(await manifest()).toEqual({
				"owner/repo/lint": expect.objectContaining({
					ref: "main",
					sourceSubpath: "tools/lint",
				}),
			});
		});
	});

	describe("version", () => {
		beforeEach(async () => {
			await upstream({ "SKILL.md": "" });
		});

		it("resolves a bare add to the latest tag and stores a caret constraint", async () => {
			mockFetchRemoteTags.mockResolvedValue([
				"v1.0.0",
				"v1.4.2",
				"v2.0.0-rc.1",
			]);

			await runAdd("owner/repo", {}, ui);

			expect(mockCloneSource).toHaveBeenCalledWith(
				expect.objectContaining({ ref: "v1.4.2" }),
			);
			expect((await manifest())["owner/repo"]).toMatchObject({
				ref: "v1.4.2",
				constraint: "^1.4.2",
			});
		});

		it("does the same for owner/repo/path", async () => {
			await upstream({ "sub/SKILL.md": "" });
			mockFetchRemoteTags.mockResolvedValue(["v3.1.0"]);

			await runAdd("owner/repo/sub", {}, ui);

			expect((await manifest())["owner/repo/sub"]).toMatchObject({
				ref: "v3.1.0",
				constraint: "^3.1.0",
			});
		});

		it("tracks HEAD with no constraint when the repo has no semver tags", async () => {
			await runAdd("owner/repo", {}, ui);

			const entry = (await manifest())["owner/repo"]!;
			expect(entry.ref).toBeNull();
			expect(entry).not.toHaveProperty("constraint");
		});

		it("resolves an explicit constraint to its best tag, storing the constraint", async () => {
			mockFetchRemoteTags.mockResolvedValue(["v1.0.0", "v1.3.0", "v2.0.0"]);

			await runAdd("owner/repo@^1.0", {}, ui);

			expect((await manifest())["owner/repo"]).toMatchObject({
				ref: "v1.3.0",
				constraint: "^1.0",
			});
		});

		it("refuses a constraint no tag satisfies", async () => {
			mockFetchRemoteTags.mockResolvedValue(["v1.0.0"]);

			const code = await exitCode(runAdd("owner/repo@^2.0", {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				screen({ failed: ["No tags satisfy constraint ^2.0 for owner/repo"] }),
			);
			expect(mockCloneSource).not.toHaveBeenCalled();
		});

		it("installs an exact ref as given, with no constraint, having listed the tags once", async () => {
			await runAdd("owner/repo@v1.0.0", {}, ui);

			expect(mockFetchRemoteTags).toHaveBeenCalledExactlyOnceWith(
				"https://github.com/owner/repo.git",
			);
			const entry = (await manifest())["owner/repo"]!;
			expect(entry.ref).toBe("v1.0.0");
			expect(entry).not.toHaveProperty("constraint");
		});

		it.each([
			["0.2.8", ["v0.2.8"], "v0.2.8"],
			["v0.2.8", ["0.2.8"], "0.2.8"],
			["0.2.8", ["0.2.8", "v0.2.8"], "0.2.8"],
			["0.2.9", ["v0.2.8"], "0.2.9"],
		])("names @%s as the form of it the tags %j hold: %s", async (given, tags, ref) => {
			mockFetchRemoteTags.mockResolvedValue(tags);

			await runAdd(`owner/repo@${given}`, {}, ui);

			expect(mockCloneSource).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ ref }),
			);
			expect((await manifest())["owner/repo"]!.ref).toBe(ref);
		});

		it("clones a ref as given when the tags can't be listed", async () => {
			mockFetchRemoteTags.mockRejectedValue(new Error("ls-remote failed"));

			await runAdd("owner/repo@v1.0.0", {}, ui);

			expect(mockCloneSource).toHaveBeenCalledWith(
				expect.objectContaining({ ref: "v1.0.0" }),
			);
			expect((await manifest())["owner/repo"]!.ref).toBe("v1.0.0");
		});

		it.each([
			"owner/repo",
			"owner/repo@^1.0",
		])("fails %s when the tags can't be listed", async (source) => {
			mockFetchRemoteTags.mockRejectedValue(new Error("ls-remote failed"));

			const code = await exitCode(runAdd(source, {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(screen({ failed: ["ls-remote failed"] }));
			expect(mockCloneSource).not.toHaveBeenCalled();
		});

		describe("a repo git can't find", () => {
			const HINT =
				"A repo in a subgroup is named by its clone URL, ending .git";

			function notFound(): Error {
				const stderr =
					"remote: The project you were looking for could not be found.\nfatal: repository 'https://gitlab.com/group/sub.git/' not found\n";
				return Object.assign(new Error(stderr), { stderr, timedOut: false });
			}

			it("says how to name a subgroup repo, from a URL read as its first two segments", async () => {
				mockFetchRemoteTags.mockRejectedValue(notFound());

				const run = await runMachine(addCommand, [
					"https://gitlab.com/group/sub/repo/laravel",
				]);

				expect(run.exitCode).toBe(1);
				const message = run.document.error?.message ?? "";
				expect(message).toMatch(/not found\n/);
				expect(message.endsWith(HINT)).toBe(true);
			});

			it("says nothing more for a URL that marks where its repo ends", async () => {
				mockFetchRemoteTags.mockRejectedValue(notFound());

				const run = await runMachine(addCommand, [
					"https://gitlab.com/group/sub/repo.git/laravel",
				]);

				expect(run.exitCode).toBe(1);
				expect(run.document.error?.message).toMatch(/not found/);
				expect(run.document.error?.message).not.toContain(HINT);
			});
		});

		describe("over a folder's release tags", () => {
			beforeEach(async () => {
				await upstream({
					"laravel/agntc.json": PACK,
					"laravel/skills/eloquent/SKILL.md": "",
					"nuxt/agntc.json": PACK,
					"nuxt/skills/nitro/SKILL.md": "",
				});
				mockFetchRemoteTags.mockResolvedValue([
					"v0.2.4",
					"v0.2.5",
					"v0.2.6",
					"v0.2.7",
					"v0.2.8",
					"laravel/v0.2.9",
					"laravel/v0.3.0-beta.1",
					"go/v0.3.0",
				]);
			});

			async function recorded(key: string): Promise<ManifestEntry> {
				return (await manifest())[key]!;
			}

			it("resolves a bare add to the folder's newest stable tag, with its caret", async () => {
				await runAdd("owner/repo/laravel", {}, ui);

				expect(mockCloneSource).toHaveBeenCalledWith(
					expect.objectContaining({ ref: "laravel/v0.2.9" }),
				);
				expect(await recorded("owner/repo/laravel")).toMatchObject({
					ref: "laravel/v0.2.9",
					constraint: "^0.2.9",
				});
				expect(ui.rows()[0]).toMatchObject({
					subject: "owner/repo",
					meta: "laravel/v0.2.9 ^0.2.9",
				});
			});

			it("resolves a path inside the folder over the folder's tags", async () => {
				await runAdd("owner/repo/laravel/skills/eloquent", {}, ui);

				expect(await recorded("owner/repo/eloquent")).toMatchObject({
					ref: "laravel/v0.2.9",
					constraint: "^0.2.9",
				});
			});

			it("resolves a folder with no tags of its own over the plain tags", async () => {
				await runAdd("owner/repo/nuxt", {}, ui);

				expect(await recorded("owner/repo/nuxt")).toMatchObject({
					ref: "v0.2.8",
					constraint: "^0.2.8",
				});
			});

			it("resolves a constraint among the folder's tags", async () => {
				await runAdd("owner/repo/laravel@^0.2", {}, ui);

				expect(await recorded("owner/repo/laravel")).toMatchObject({
					ref: "laravel/v0.2.9",
					constraint: "^0.2",
				});
			});

			describe("a folder whose first tag jumps past its history", () => {
				beforeEach(async () => {
					await upstream({ "go/skills/gin/SKILL.md": "" });
				});

				it("resolves a constraint its history meets", async () => {
					await runAdd("owner/repo/go@^0.2.8", { pack: true }, ui);

					expect(mockCloneSource).toHaveBeenCalledWith(
						expect.objectContaining({ ref: "v0.2.8" }),
					);
					expect(await recorded("owner/repo/go")).toMatchObject({
						ref: "v0.2.8",
						constraint: "^0.2.8",
					});
				});

				it("resolves a bare add to its own newest tag", async () => {
					await runAdd("owner/repo/go", { pack: true }, ui);

					expect(await recorded("owner/repo/go")).toMatchObject({
						ref: "go/v0.3.0",
						constraint: "^0.3.0",
					});
				});
			});

			it("refuses a constraint none of the folder's tags satisfies", async () => {
				const code = await exitCode(runAdd("owner/repo/laravel@^0.3", {}, ui));

				expect(code).toBe(1);
				expect(drawn()).toEqual(
					screen({
						failed: ["No tags satisfy constraint ^0.3 for owner/repo"],
					}),
				);
				expect(mockCloneSource).not.toHaveBeenCalled();
			});

			it.each([
				["owner/repo/laravel@v0.2.9", "owner/repo/laravel", "laravel/v0.2.9"],
				[
					"owner/repo/laravel@laravel/v0.2.9",
					"owner/repo/laravel",
					"laravel/v0.2.9",
				],
				["owner/repo/nuxt@v0.2.8", "owner/repo/nuxt", "v0.2.8"],
				["owner/repo/laravel@main", "owner/repo/laravel", "main"],
				["owner/repo/laravel@v0.2.8", "owner/repo/laravel", "v0.2.8"],
			])("installs %s at %s's ref %s, with no constraint", async (source, key, ref) => {
				await runAdd(source, {}, ui);

				expect(mockFetchRemoteTags).toHaveBeenCalledOnce();
				expect(mockCloneSource).toHaveBeenCalledWith(
					expect.objectContaining({ ref }),
				);
				const entry = await recorded(key);
				expect(entry.ref).toBe(ref);
				expect(entry).not.toHaveProperty("constraint");
			});

			it("installs the root's ref as given, as no folder holds the root", async () => {
				await upstream({ "SKILL.md": "" });

				await runAdd("owner/repo@v0.2.9", {}, ui);

				expect((await manifest())["owner/repo"]!.ref).toBe("v0.2.9");
			});

			it("clones a folder's ref as given when the tags can't be listed", async () => {
				mockFetchRemoteTags.mockRejectedValue(new Error("ls-remote failed"));

				await runAdd("owner/repo/laravel@v0.2.9", {}, ui);

				expect((await recorded("owner/repo/laravel")).ref).toBe("v0.2.9");
			});

			it("reads an HTTPS source's folder tags the same way", async () => {
				await runAdd("https://gitlab.com/owner/repo/laravel@v0.2.9", {}, ui);

				expect(mockFetchRemoteTags).toHaveBeenCalledWith(
					"https://gitlab.com/owner/repo.git",
				);
				expect((await recorded("owner/repo/laravel")).ref).toBe(
					"laravel/v0.2.9",
				);
			});

			it("reads an SSH source's folder tags for a ref", async () => {
				await runAdd("git@github.com:owner/repo/laravel@v0.2.9", {}, ui);

				expect(mockFetchRemoteTags).toHaveBeenCalledWith(
					"git@github.com:owner/repo.git",
				);
				const entry = await recorded("owner/repo/laravel");
				expect(entry.ref).toBe("laravel/v0.2.9");
				expect(entry).not.toHaveProperty("constraint");
			});

			it("resolves a bare SSH add over the folder's tags", async () => {
				await runAdd("git@github.com:owner/repo/laravel", {}, ui);

				expect(await recorded("owner/repo/laravel")).toMatchObject({
					ref: "laravel/v0.2.9",
					constraint: "^0.2.9",
				});
			});

			it("puts the folder's tag in the document", async () => {
				const run = await runMachine(addCommand, ["owner/repo/laravel"]);

				expect(run.document).toMatchObject({
					ok: true,
					source: "owner/repo",
					ref: "laravel/v0.2.9",
					constraint: "^0.2.9",
				});
			});
		});
	});

	describe("over releasables below the added path", () => {
		const HEAD_SHA = "a1b2c3d".padEnd(40, "0");
		const FOLDER_TAGS = ["v0.2.8", "laravel/v0.2.9", "go/v0.3.0"];
		/** Each clone a run made, by the ref it named, null for the default branch. */
		let clones: { ref: string | null; tempDir: string }[];
		/** What a clone at a ref holds that the default branch doesn't. */
		let atRef: Record<string, (dir: string) => Promise<void>>;

		function commitOf(ref: string | null): string {
			return ref === null
				? HEAD_SHA
				: createHash("sha1").update(ref).digest("hex");
		}

		beforeEach(async () => {
			clones = [];
			atRef = {};
			await upstream({
				"go/agntc.json": PACK,
				"go/skills/gin/SKILL.md": "",
				"laravel/agntc.json": PACK,
				"laravel/skills/eloquent/SKILL.md": "",
				"nuxt/agntc.json": PACK,
				"nuxt/skills/nitro/SKILL.md": "",
			});
			mockFetchRemoteTags.mockResolvedValue(FOLDER_TAGS);
			mockCloneSource.mockImplementation(async ({ ref }) => {
				const tempDir = await mkdtemp(join(testDir, "clone-"));
				await cp(upstreamDir, tempDir, { recursive: true });
				await atRef[ref ?? ""]?.(tempDir);
				clones.push({ ref, tempDir });
				return { tempDir, commit: commitOf(ref) };
			});
		});

		function clonedRefs(): (string | null)[] {
			return clones.map(({ ref }) => ref);
		}

		async function recorded(key: string): Promise<ManifestEntry | undefined> {
			return (await manifest())[key];
		}

		it("installs each pick at its own version, cloning each tag once", async () => {
			await runAdd("owner/repo", { all: true }, ui);

			expect(clonedRefs()).toEqual([
				null,
				"go/v0.3.0",
				"laravel/v0.2.9",
				"v0.2.8",
			]);
			expect(await recorded("owner/repo/laravel")).toMatchObject({
				ref: "laravel/v0.2.9",
				commit: commitOf("laravel/v0.2.9"),
				constraint: "^0.2.9",
			});
			expect(await recorded("owner/repo/nuxt")).toMatchObject({
				ref: "v0.2.8",
				commit: commitOf("v0.2.8"),
				constraint: "^0.2.8",
			});
			expect(await recorded("owner/repo/go")).toMatchObject({
				ref: "go/v0.3.0",
				commit: commitOf("go/v0.3.0"),
				constraint: "^0.3.0",
			});
		});

		it("clones a tag two picks resolve to once, both installing from it", async () => {
			await upstream({
				"vue/agntc.json": PACK,
				"vue/skills/pinia/SKILL.md": "",
			});

			await runAdd("owner/repo", { all: true }, ui);

			expect(clonedRefs().filter((ref) => ref === "v0.2.8")).toHaveLength(1);
			expect((await recorded("owner/repo/vue"))!.ref).toBe("v0.2.8");
			expect((await recorded("owner/repo/nuxt"))!.ref).toBe("v0.2.8");
		});

		it("installs each pick from its own clone", async () => {
			atRef["laravel/v0.2.9"] = (dir) =>
				write(dir, { "laravel/skills/queues/SKILL.md": "" });

			await runAdd("owner/repo", { all: true }, ui);

			expect(await installed(".claude/skills/queues")).toBe(true);
			expect((await recorded("owner/repo/laravel"))!.files).toEqual([
				".claude/skills/eloquent/",
				".claude/skills/queues/",
			]);
		});

		it("resolves a skill picked from a pack in its pack's folder", async () => {
			await runAdd("owner/repo", { skill: ["eloquent"] }, ui);

			expect(clonedRefs()).toEqual([null, "laravel/v0.2.9"]);
			expect(await recorded("owner/repo/eloquent")).toMatchObject({
				ref: "laravel/v0.2.9",
				constraint: "^0.2.9",
				sourceSubpath: "laravel/skills/eloquent",
			});
		});

		it("installs a pick with no tags at all from the menu's clone, tracking HEAD", async () => {
			mockFetchRemoteTags.mockResolvedValue(["laravel/v0.2.9"]);

			await runAdd("owner/repo", { all: true }, ui);

			expect(clonedRefs()).toEqual([null, "laravel/v0.2.9"]);
			const nuxt = (await recorded("owner/repo/nuxt"))!;
			expect(nuxt).toMatchObject({ ref: null, commit: HEAD_SHA });
			expect(nuxt).not.toHaveProperty("constraint");
		});

		it("fails a pick no tag of its own satisfies, with the constraint's sentence, and installs the rest", async () => {
			mockFetchRemoteTags.mockResolvedValue([
				"v1.0.0",
				"laravel/v1.0.1",
				"go/v0.3.0",
			]);

			const code = await exitCode(runAdd("owner/repo@^1.0", { all: true }, ui));

			expect(code).toBe(1);
			expect(clonedRefs()).toEqual([null, "laravel/v1.0.1", "v1.0.0"]);
			expect(await recorded("owner/repo/go")).toBeUndefined();
			expect(await recorded("owner/repo/laravel")).toMatchObject({
				ref: "laravel/v1.0.1",
				constraint: "^1.0",
			});
			expect(await recorded("owner/repo/nuxt")).toMatchObject({
				ref: "v1.0.0",
				constraint: "^1.0",
			});
			expect(ui.rows()[0]!.children![0]).toMatchObject({
				name: "go",
				detail: "No tags satisfy constraint ^1.0 for owner/repo/go",
			});
		});

		it("resolves a pick's constraint over its folder's history", async () => {
			await runAdd("owner/repo@^0.2", { all: true }, ui);

			expect(clonedRefs()).toEqual([null, "v0.2.8", "laravel/v0.2.9"]);
			expect(await recorded("owner/repo/go")).toMatchObject({
				ref: "v0.2.8",
				constraint: "^0.2",
			});
			expect(await recorded("owner/repo/laravel")).toMatchObject({
				ref: "laravel/v0.2.9",
				constraint: "^0.2",
			});
		});

		it("takes a ref as each pick's folder tag where it has one, else as given, failing the picks whose clone fails", async () => {
			mockCloneSource.mockImplementation(async ({ ref }) => {
				if (ref === "v0.2.9") {
					clones.push({ ref, tempDir: "" });
					throw new Error("git clone failed: Remote branch v0.2.9 not found");
				}
				const tempDir = await mkdtemp(join(testDir, "clone-"));
				await cp(upstreamDir, tempDir, { recursive: true });
				clones.push({ ref, tempDir });
				return { tempDir, commit: commitOf(ref) };
			});

			const code = await exitCode(
				runAdd("owner/repo@v0.2.9", { all: true }, ui),
			);

			expect(code).toBe(1);
			expect(clonedRefs()).toEqual([null, "v0.2.9", "laravel/v0.2.9"]);
			const laravel = (await recorded("owner/repo/laravel"))!;
			expect(laravel.ref).toBe("laravel/v0.2.9");
			expect(laravel).not.toHaveProperty("constraint");
			expect(await recorded("owner/repo/go")).toBeUndefined();
			expect(await recorded("owner/repo/nuxt")).toBeUndefined();
			const failed = {
				detail: "git clone failed: Remote branch v0.2.9 not found",
				status: "failed",
			};
			expect(ui.rows()[0]!.children).toEqual([
				{ name: "go", ...failed },
				expect.objectContaining({ name: "laravel", status: "done" }),
				{ name: "nuxt", ...failed },
			]);
		});

		it.each([
			[
				"gone from its tag",
				(dir: string) => rm(join(dir, "go"), { recursive: true }),
			],
			[
				"a skill at its tag",
				(dir: string) =>
					rm(join(dir, "go/agntc.json")).then(() =>
						write(dir, { "go/SKILL.md": "" }),
					),
			],
			[
				"no pack at its tag, its folder holding several skills",
				(dir: string) =>
					rm(join(dir, "go/agntc.json")).then(() =>
						write(dir, { "go/skills/templ/SKILL.md": "" }),
					),
			],
		])("fails a pick %s, with how to add it from the default branch, and installs the rest", async (_, change) => {
			atRef["go/v0.3.0"] = change;

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBe(1);
			expect(await recorded("owner/repo/go")).toBeUndefined();
			expect(await recorded("owner/repo/laravel")).toBeDefined();
			expect(await recorded("owner/repo/nuxt")).toBeDefined();
			expect(ui.rows()[0]!.children![0]).toEqual({
				name: "go",
				detail: "isn't at go in go/v0.3.0",
				status: "failed",
			});
			expect(drawn().next).toEqual([
				{
					subject: "owner/repo/go",
					remedy: {
						lead: "to add it from the default branch:",
						steps: [{ command: "npx agntc add owner/repo/go@main" }],
					},
				},
			]);
		});

		it("keeps --alone in the add it suggests for a pick gone from its tag", async () => {
			atRef["go/v0.3.0"] = (dir) => rm(join(dir, "go"), { recursive: true });

			await exitCode(runAdd("owner/repo", { all: true, alone: true }, ui));

			expect(drawn().next[0]!.remedy.steps).toEqual([
				{ command: "npx agntc add owner/repo/go@main --alone" },
			]);
		});

		it("refuses picks whose own clones would install to one place", async () => {
			atRef["laravel/v0.2.9"] = (dir) =>
				write(dir, { "laravel/skills/nitro/SKILL.md": "" });

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBe(1);
			expect(drawn().failed).toEqual([
				"owner/repo: laravel/skills/nitro and nuxt/skills/nitro would both install to .claude/skills/nitro — choose one",
			]);
			expect(await manifest()).toEqual({});
		});

		it.each([
			["an install", "owner/repo", null],
			["a failing run", "owner/repo@~0.2.9", 1],
		])("removes every clone when %s ends", async (_, source, code) => {
			expect(await exitCode(runAdd(source, { all: true }, ui))).toBe(code);

			expect(clones.length).toBeGreaterThan(1);
			expect(mockCleanupTempDir.mock.calls.map(([dir]) => dir).sort()).toEqual(
				clones.map(({ tempDir }) => tempDir).sort(),
			);
		});

		it("removes every clone when a refusal stops the run", async () => {
			atRef["laravel/v0.2.9"] = (dir) =>
				write(dir, { "laravel/skills/nitro/SKILL.md": "" });

			await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(mockCleanupTempDir.mock.calls.map(([dir]) => dir).sort()).toEqual(
				clones.map(({ tempDir }) => tempDir).sort(),
			);
		});

		it("shows the menu's read on the source's row, each installed pick leading with its own version", async () => {
			await runAdd("owner/repo", { all: true }, ui);

			const head = { subject: "owner/repo", meta: "a1b2c3d" };
			expect(ui.rows()).toEqual([
				sourceRow(
					"3 packs",
					[
						{ name: "go", detail: "go/v0.3.0 ^0.3.0 · pack · 1 skill" },
						{
							name: "laravel",
							detail: "laravel/v0.2.9 ^0.2.9 · pack · 1 skill",
						},
						{ name: "nuxt", detail: "v0.2.8 ^0.2.8 · pack · 1 skill" },
					],
					"done",
					head,
				),
			]);
			expect(drawn().progress).toEqual([
				CLONING,
				{ ...head, text: "cloning go/v0.3.0…" },
				{ ...head, text: "cloning laravel/v0.2.9…" },
				{ ...head, text: "cloning v0.2.8…" },
				copying(head),
			]);
		});

		it("lists the source at the default branch's head", async () => {
			await runAdd("owner/repo", { list: true }, ui);

			expect(clonedRefs()).toEqual([null]);
			expect(ui.rows()[0]).toMatchObject({
				subject: "owner/repo",
				meta: "a1b2c3d",
				detail: "3 packs",
			});
		});

		it("reports the menu's read as the source and each pick's own version", async () => {
			await rm(join(upstreamDir, "nuxt"), { recursive: true });

			const run = await runMachine(addCommand, ["owner/repo", "--all"]);

			expect(run.exitCode).toBe(0);
			expect(run.document).toEqual({
				ok: true,
				command: "add",
				scope: "project",
				source: "owner/repo",
				ref: null,
				commit: HEAD_SHA,
				constraint: null,
				items: [
					{
						key: "owner/repo/go",
						type: "pack",
						path: "go",
						status: "installed",
						ref: "go/v0.3.0",
						commit: commitOf("go/v0.3.0"),
						constraint: "^0.3.0",
						files: [".claude/skills/gin/"],
					},
					{
						key: "owner/repo/laravel",
						type: "pack",
						path: "laravel",
						status: "installed",
						ref: "laravel/v0.2.9",
						commit: commitOf("laravel/v0.2.9"),
						constraint: "^0.2.9",
						files: [".claude/skills/eloquent/"],
					},
				],
				warnings: [],
				notes: [],
			});
		});

		it("reports every failed pick's ref, commit and constraint, null where it has none", async () => {
			mockCloneSource.mockImplementation(async ({ ref }) => {
				if (ref === "v0.2.9") {
					throw new Error("git clone failed: Remote branch v0.2.9 not found");
				}
				const tempDir = await mkdtemp(join(testDir, "clone-"));
				await cp(upstreamDir, tempDir, { recursive: true });
				if (ref === "laravel/v0.2.9") {
					await rm(join(tempDir, "laravel"), { recursive: true });
				}
				return { tempDir, commit: commitOf(ref) };
			});

			const unmet = await runMachine(addCommand, ["owner/repo@^0.3", "--all"]);
			const failed = await runMachine(addCommand, [
				"owner/repo@v0.2.9",
				"--all",
			]);

			const itemsOf = (run: MachineRun) => run.document.items as AddItemJson[];
			const versionOf = ({ key, ref, commit, constraint }: AddItemJson) => ({
				key,
				ref,
				commit,
				constraint,
			});
			expect(
				itemsOf(unmet)
					.map(versionOf)
					.find(({ key }) => key === "owner/repo/nuxt"),
			).toEqual({
				key: "owner/repo/nuxt",
				ref: null,
				commit: null,
				constraint: "^0.3",
			});
			expect(itemsOf(failed).map(versionOf)).toEqual([
				{
					key: "owner/repo/go",
					ref: "v0.2.9",
					commit: null,
					constraint: null,
				},
				{
					key: "owner/repo/laravel",
					ref: "laravel/v0.2.9",
					commit: commitOf("laravel/v0.2.9"),
					constraint: null,
				},
				{
					key: "owner/repo/nuxt",
					ref: "v0.2.9",
					commit: null,
					constraint: null,
				},
			]);
			expect(itemsOf(failed).map(({ status }) => status)).toEqual([
				"failed",
				"failed",
				"failed",
			]);
		});

		it("reports a pick its version failed with the version it resolved to", async () => {
			atRef["go/v0.3.0"] = (dir) => rm(join(dir, "go"), { recursive: true });

			const run = await runMachine(addCommand, ["owner/repo", "--all"]);

			expect(run.exitCode).toBe(1);
			expect(run.document).toMatchObject({
				ok: false,
				items: [
					{
						key: "owner/repo/go",
						status: "failed",
						ref: "go/v0.3.0",
						commit: commitOf("go/v0.3.0"),
						constraint: "^0.3.0",
						reason:
							"owner/repo/go isn't at go in go/v0.3.0; to add it from the default branch: npx agntc add owner/repo/go@main",
					},
					expect.objectContaining({ status: "installed" }),
					expect.objectContaining({ status: "installed" }),
				],
			});
		});

		it("fails a --pack pick its tag holds packs inside, as not at its path", async () => {
			await upstream({ "bundle/a/SKILL.md": "", "bundle/b/SKILL.md": "" });
			mockFetchRemoteTags.mockResolvedValue(["v1.0.0", "bundle/web/v1.0.0"]);
			atRef["v1.0.0"] = (dir) =>
				write(dir, {
					"bundle/c/agntc.json": PACK,
					"bundle/c/skills/x/SKILL.md": "",
				});

			const code = await exitCode(
				runAdd("owner/repo/bundle", { pack: true }, ui),
			);

			expect(code).toBe(1);
			expect(await manifest()).toEqual({});
			expect(ui.rows()[0]!.children).toEqual([
				{ name: "bundle", detail: "isn't at bundle in v1.0.0" },
			]);
			expect(drawn().next).toEqual([
				{
					subject: "owner/repo/bundle",
					remedy: {
						lead: "to add it from the default branch:",
						steps: [{ command: "npx agntc add owner/repo/bundle@main --pack" }],
					},
				},
			]);
		});

		describe("a ref given", () => {
			it.each([
				["a branch", "dev"],
				["a commit", "0f5d54b"],
			])("reads %s as given, menu and picks from one clone", async (_, ref) => {
				atRef[ref] = (dir) =>
					write(dir, {
						"laravel/skills/new-thing/SKILL.md": "",
						"rust/agntc.json": PACK,
						"rust/skills/axum/SKILL.md": "",
					});

				await runAdd(`owner/repo@${ref}`, { skill: ["new-thing"] }, ui);

				expect(clonedRefs()).toEqual([ref]);
				expect(await recorded("owner/repo/new-thing")).toMatchObject({
					ref,
					commit: commitOf(ref),
				});

				await runAdd(`owner/repo@${ref}`, { all: true }, ui);

				expect(clonedRefs()).toEqual([ref, ref]);
				expect(await recorded("owner/repo/rust")).toMatchObject({ ref });
				const laravel = (await recorded("owner/repo/laravel"))!;
				expect(laravel.ref).toBe(ref);
				expect(laravel).not.toHaveProperty("constraint");
				expect(ui.rows()[1]).toMatchObject({ meta: ref });
			});

			it.each([
				"v1",
				"1.0",
			])("reads @%s, holding no full version, as given from one clone", async (ref) => {
				mockFetchRemoteTags.mockResolvedValue([
					...FOLDER_TAGS,
					ref,
					`laravel/${ref}`,
				]);

				await runAdd(`owner/repo@${ref}`, { all: true }, ui);

				expect(clonedRefs()).toEqual([ref]);
				for (const key of ["go", "laravel", "nuxt"]) {
					expect((await recorded(`owner/repo/${key}`))!.ref).toBe(ref);
				}
			});

			describe("a folder's tag of a plain version, in the form the folder holds it", () => {
				/** Clones only what the repo holds, a tag in `tags` or the default branch. */
				function holding(tags: string[]): void {
					mockFetchRemoteTags.mockResolvedValue(tags);
					mockCloneSource.mockImplementation(async ({ ref }) => {
						clones.push({ ref, tempDir: "" });
						if (ref !== null && !tags.includes(ref)) {
							throw new Error(
								`git clone failed: Remote branch ${ref} not found`,
							);
						}
						const tempDir = await mkdtemp(join(testDir, "clone-"));
						await cp(upstreamDir, tempDir, { recursive: true });
						clones[clones.length - 1]!.tempDir = tempDir;
						return { tempDir, commit: commitOf(ref) };
					});
				}

				it("takes laravel/v0.2.8 for @0.2.8 beside the plain v0.2.8, the rest from the menu's clone of it", async () => {
					holding(["v0.2.8", "laravel/v0.2.8", "go/v0.3.0"]);

					expect(
						await exitCode(runAdd("owner/repo@0.2.8", { all: true }, ui)),
					).toBeNull();

					expect(clonedRefs()).toEqual(["v0.2.8", "laravel/v0.2.8"]);
					expect((await recorded("owner/repo/laravel"))!.ref).toBe(
						"laravel/v0.2.8",
					);
					for (const key of ["go", "nuxt"]) {
						expect((await recorded(`owner/repo/${key}`))!.ref).toBe("v0.2.8");
					}
				});

				it("takes laravel/v0.2.8 for @0.2.8 with no plain tag of it, the rest failing at the clone of the ref as given", async () => {
					holding(["laravel/v0.2.8", "go/v0.3.0"]);

					const code = await exitCode(
						runAdd("owner/repo@0.2.8", { all: true }, ui),
					);

					expect(code).toBe(1);
					expect(clonedRefs()).toEqual([null, "0.2.8", "laravel/v0.2.8"]);
					expect((await recorded("owner/repo/laravel"))!.ref).toBe(
						"laravel/v0.2.8",
					);
					expect(await recorded("owner/repo/go")).toBeUndefined();
					expect(await recorded("owner/repo/nuxt")).toBeUndefined();
					expect(ui.rows()[0]!.children).toEqual([
						expect.objectContaining({
							name: "go",
							detail: "git clone failed: Remote branch 0.2.8 not found",
						}),
						expect.objectContaining({ name: "laravel", status: "done" }),
						expect.objectContaining({
							name: "nuxt",
							detail: "git clone failed: Remote branch 0.2.8 not found",
						}),
					]);
				});

				it("takes laravel/0.2.8 for @v0.2.8 where that's the form the folder holds", async () => {
					holding(["v0.2.8", "laravel/v0.2.9", "laravel/0.2.8"]);

					await runAdd("owner/repo@v0.2.8", { all: true }, ui);

					expect(clonedRefs()).toEqual(["v0.2.8", "laravel/0.2.8"]);
					expect((await recorded("owner/repo/laravel"))!.ref).toBe(
						"laravel/0.2.8",
					);
				});
			});

			it("reads a plain version given without its v as the v tag the repo holds, menu and folder tags alike", async () => {
				mockFetchRemoteTags.mockResolvedValue([
					...FOLDER_TAGS,
					"laravel/v0.2.8",
				]);

				await runAdd("owner/repo@0.2.8", { all: true }, ui);

				expect(clonedRefs()).toEqual(["v0.2.8", "laravel/v0.2.8"]);
				expect((await recorded("owner/repo/laravel"))!.ref).toBe(
					"laravel/v0.2.8",
				);
				for (const key of ["go", "nuxt"]) {
					expect((await recorded(`owner/repo/${key}`))!.ref).toBe("v0.2.8");
				}
			});

			it("reads a folder's own tag as given, every pick from its one clone", async () => {
				await runAdd("owner/repo@laravel/v0.2.9", { all: true }, ui);

				expect(clonedRefs()).toEqual(["laravel/v0.2.9"]);
				for (const key of ["go", "laravel", "nuxt"]) {
					expect((await recorded(`owner/repo/${key}`))!.ref).toBe(
						"laravel/v0.2.9",
					);
				}
			});

			it("reads the menu at a plain version the repo has as a tag, so a skill gone since installs from it", async () => {
				atRef["v0.2.8"] = (dir) =>
					write(dir, { "nuxt/skills/old/SKILL.md": "" });

				await runAdd("owner/repo@v0.2.8", { skill: ["old"] }, ui);

				expect(clonedRefs()).toEqual(["v0.2.8"]);
				const old = (await recorded("owner/repo/old"))!;
				expect(old).toMatchObject({
					ref: "v0.2.8",
					commit: commitOf("v0.2.8"),
				});
				expect(old).not.toHaveProperty("constraint");
				expect(ui.rows()[0]).toMatchObject({
					meta: "v0.2.8",
					children: [
						{ name: "old", detail: expect.stringMatching(/^v0\.2\.8 · skill/) },
					],
				});
			});

			it("installs each pick at its folder's tag of that version where it has one, the rest from the menu's clone", async () => {
				mockFetchRemoteTags.mockResolvedValue([
					...FOLDER_TAGS,
					"laravel/v0.2.8",
				]);

				await runAdd("owner/repo@v0.2.8", { all: true }, ui);

				expect(clonedRefs()).toEqual(["v0.2.8", "laravel/v0.2.8"]);
				expect((await recorded("owner/repo/laravel"))!.ref).toBe(
					"laravel/v0.2.8",
				);
				for (const key of ["go", "nuxt"]) {
					expect(await recorded(`owner/repo/${key}`)).toMatchObject({
						ref: "v0.2.8",
						commit: commitOf("v0.2.8"),
					});
				}
			});
		});

		it("walks a --pack pick again as a pack at its tag", async () => {
			await upstream({ "bundle/a/SKILL.md": "", "bundle/b/SKILL.md": "" });
			mockFetchRemoteTags.mockResolvedValue(["v1.0.0", "bundle/web/v1.0.0"]);

			await runAdd("owner/repo/bundle", { pack: true }, ui);

			expect(clonedRefs()).toEqual([null, "v1.0.0"]);
			expect(await recorded("owner/repo/bundle")).toMatchObject({
				type: "pack",
				ref: "v1.0.0",
			});
		});

		it("resolves and clones once where no releasable sits below the added path", async () => {
			mockFetchRemoteTags.mockResolvedValue(["v0.2.8"]);

			await runAdd("owner/repo", { all: true }, ui);

			expect(clonedRefs()).toEqual(["v0.2.8"]);
			expect(ui.rows()[0]).toMatchObject({
				meta: "v0.2.8 ^0.2.8",
				children: [
					{ name: "go", detail: "pack · 1 skill" },
					{ name: "laravel", detail: "pack · 1 skill" },
					{ name: "nuxt", detail: "pack · 1 skill" },
				],
			});
		});
	});

	describe("engine errors", () => {
		it("refuses a path that isn't in the source, naming the source", async () => {
			await upstream({ "SKILL.md": "" });

			const code = await exitCode(runAdd("owner/repo/nope", {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone('owner/repo: path "nope" not found in source'),
			);
			expect(await installed(".agntc")).toBe(false);
		});

		describe("a path not at the latest release a bare add resolves to", () => {
			beforeEach(() => {
				mockFetchRemoteTags.mockResolvedValue(["v1.2.0"]);
			});

			it("says so and how to add it from the default branch, named by the remote", async () => {
				mockFetchDefaultBranch.mockResolvedValue("trunk");

				const code = await exitCode(runAdd("owner/repo/skills/new", {}, ui));

				expect(code).toBe(1);
				expect(mockFetchDefaultBranch).toHaveBeenCalledWith(
					"https://github.com/owner/repo.git",
				);
				expect(mockCloneSource).toHaveBeenCalledTimes(1);
				expect(drawn()).toEqual(
					refusedAfterClone(
						'owner/repo: path "skills/new" not found in source at v1.2.0, the latest release — to add it from the default branch, use owner/repo/skills/new@trunk, or name a version',
					),
				);
			});

			it("reaches a repo off GitHub by its URL", async () => {
				await exitCode(
					runAdd("https://gitlab.com/owner/repo/skills/new", {}, ui),
				);

				expect(drawn().failed[0]).toContain(
					"use https://gitlab.com/owner/repo/skills/new@main,",
				);
			});

			it("stands in for the branch when the remote won't name it", async () => {
				mockFetchDefaultBranch.mockRejectedValue(new Error("network"));

				await exitCode(runAdd("owner/repo/skills/new", {}, ui));

				expect(drawn().failed[0]).toContain(
					"use owner/repo/skills/new@<branch>, or name a version",
				);
			});

			it.each([
				"owner/repo/skills/new@v1",
				"owner/repo/skills/new@main",
				"owner/repo/skills/new@^1.0",
			])("keeps the plain message for a version given: %s", async (source) => {
				const code = await exitCode(runAdd(source, {}, ui));

				expect(code).toBe(1);
				expect(drawn()).toEqual(
					refusedAfterClone(
						'owner/repo: path "skills/new" not found in source',
					),
				);
				expect(mockFetchDefaultBranch).not.toHaveBeenCalled();
			});
		});

		it("refuses a path escaping the source", async () => {
			const code = await exitCode(runAdd("owner/repo/../outside", {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone(
					expect.stringMatching(/^owner\/repo: subpath "..\/outside"/),
				),
			);
		});

		it("refuses --pack on a single skill", async () => {
			await upstream({ "SKILL.md": "" });

			const code = await exitCode(runAdd("owner/repo", { pack: true }, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone(
					`owner/repo: "repo" is a single skill — --pack can't bundle it`,
				),
			);
		});

		it("refuses --pack on a folder holding packs", async () => {
			await upstream({ "a/agntc.json": PACK, "a/s/SKILL.md": "" });

			const code = await exitCode(runAdd("owner/repo", { pack: true }, ui));

			expect(code).toBe(1);
			expect(drawn().failed[0]).toContain("contains packs (a)");
		});
	});

	describe("choosing", () => {
		it.each([
			[
				"https://gitlab.com/acme/skills@v1.0.0",
				"npx agntc add https://gitlab.com/acme/skills/tools@v1.0.0 --pack",
			],
			[
				"git@gitlab.com:acme/skills.git",
				"npx agntc add git@gitlab.com:acme/skills/tools --pack",
			],
			[
				"https://github.com/acme/skills",
				"npx agntc add acme/skills/tools --pack",
			],
		])("points a stray notice for %s at the same source", async (source, command) => {
			await upstream({ "tools/agents/a.md": "" });

			await exitCode(runAdd(source, {}, ui));

			expect(drawn()).toMatchObject({
				warnings: [
					machineOnly(
						`tools has agents/ that won't be installed — to install them as a pack: ${command}`,
					),
				],
				next: [packLine("tools", "agents/", command)],
			});
		});

		it("warns of what the walk passed over as a sentence the terminal wraps", async () => {
			await upstream({ "a/SKILL.md": "", "x/agntc.json": "{not json" });

			await runAdd("owner/repo", {}, ui);

			const [warning] = drawn().warnings;
			expect(warning).toEqual(
				sentence(expect.stringMatching(/^Ignoring malformed agntc\.json/)),
			);
			expect(plainText(warning!)).toMatch(/^Ignoring malformed agntc\.json/);
		});

		it("queues stray notices first, then refuses when nothing is found", async () => {
			await upstream({ "agents/a.md": "" });

			const code = await exitCode(runAdd("owner/repo@v1.0.0", {}, ui));

			expect(code).toBe(1);
			const command = "npx agntc add owner/repo@v1.0.0 --pack";
			expect(drawn()).toEqual(
				refusedAfterClone("owner/repo: no skills or packs were found", {
					subjects: [[], [measured({ subject: "owner/repo", meta: "v1.0.0" })]],
					rows: [
						unchanged("no skills or packs", [], {
							subject: "owner/repo",
							meta: "v1.0.0",
						}),
					],
					warnings: [
						machineOnly(
							`repo has agents/ that won't be installed — to install them as a pack: ${command}`,
						),
					],
					next: [packLine("repo", "agents/", command)],
				}),
			);
			expect(ui.next).toHaveBeenCalledBefore(ui.fail);
		});

		it("refuses --pack on an empty folder as nothing to install", async () => {
			await upstream({ "README.md": "" });

			const code = await exitCode(runAdd("owner/repo", { pack: true }, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: nothing to install — repo has no skills, agents or hooks",
					{
						subjects: [[], [measured(SOURCE)]],
						rows: [unchanged("no skills or packs")],
					},
				),
			);
		});

		it("installs the one thing found without a menu, under the source's row", async () => {
			await upstream({ "p/agntc.json": PACK, "p/s/SKILL.md": "" });

			await runAdd("owner/repo", {}, ui);

			expect(ui.multiselect).not.toHaveBeenCalled();
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "p")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow("1 pack", [{ name: "p", detail: "pack · 1 skill" }]),
					],
					tally: closed({ installed: 1 }),
				}),
			);
			expect(Object.keys(await manifest())).toEqual(["owner/repo/p"]);
		});

		it("asks under the source's row, packs then skills, and hangs what's picked beneath it", async () => {
			await upstream({
				"z/SKILL.md": "",
				"p/agntc.json": PACK,
				"p/s/SKILL.md": "",
				"a/SKILL.md": "",
			});
			ui.multiselect.mockResolvedValue([0, 2]);

			await runAdd("owner/repo", {}, ui);

			expect(
				ui.multiselect.mock.calls[0]![0].options.map((o) => o.label),
			).toEqual(["p", "a", "z"]);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "p", "a", "z")]],
					progress: [CLONING, copying()],
					asked: [sourceRow("1 pack · 2 skills")],
					rows: [
						sourceRow("2 of 3 installed", [
							{ name: "p", detail: "pack · 1 skill" },
							skill("z"),
						]),
					],
					tally: closed({ installed: 2 }),
				}),
			);
			expect(Object.keys(await manifest())).toEqual([
				"owner/repo/p",
				"owner/repo/z",
			]);
		});

		it("offers each item by name, in path order, a pack counted as its installed row counts it, the path aside where names are shared", async () => {
			await upstream({
				"laravel/agntc.json": PACK,
				"laravel/skills/eloquent/SKILL.md": "",
				"laravel/skills/testing/SKILL.md": "",
				"laravel/skills/shared/notes.md": "",
				"laravel/agents/reviewer.md": "",
				"laravel/hooks/pre-commit.sh": "",
				"skills/go/SKILL.md": "---\ndescription: Idiomatic Go\n---\n",
				"skills/laravel/SKILL.md": "",
			});
			ui.multiselect.mockResolvedValue([0, 1]);

			await runAdd("owner/repo", {}, ui);

			const [menu] = ui.multiselect.mock.calls[0]!;
			expect(menu.options).toEqual([
				{
					value: 0,
					label: "laravel",
					hint: "pack · 2 skills, 1 folder, 1 agent, 1 hook",
				},
				{ value: 1, label: "go", hint: "Idiomatic Go" },
				{ value: 2, label: "laravel", aside: "skills" },
			]);
			expect(ui.rows()).toEqual([
				sourceRow("2 of 3 installed", [
					{
						name: "laravel",
						detail: "pack · 2 skills, 1 folder, 1 agent, 1 hook",
					},
					skill("go"),
				]),
			]);
		});

		it("ends cleanly on the source's row, unchanged, when the menu is dismissed (an empty pick)", async () => {
			await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
			ui.multiselect.mockResolvedValue([]);

			const code = await exitCode(runAdd("owner/repo", {}, ui));

			expect(code).toBe(0);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "a", "b")]],
					progress: [CLONING],
					asked: [sourceRow("2 skills")],
					rows: [sourceRow("2 skills", [], "unchanged")],
					cancelled: ["Cancelled — nothing selected"],
				}),
			);
			expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.cancel);
			expect(await installed(".agntc")).toBe(false);
		});

		it("ends cleanly when nothing is picked", async () => {
			await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
			ui.multiselect.mockResolvedValue([]);

			expect(await exitCode(runAdd("owner/repo", {}, ui))).toBe(0);
			expect(await installed(".agntc")).toBe(false);
		});

		it("refuses --skill naming a skill that isn't there, installing nothing", async () => {
			await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });

			const code = await exitCode(
				runAdd("owner/repo", { skill: ["a", "missing"] }, ui),
			);

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone('owner/repo: no skill named "missing"', {
					subjects: [[], [measured(SOURCE)]],
					rows: [unchanged("2 skills")],
				}),
			);
			expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.fail);
			expect(await installed(".claude")).toBe(false);
		});

		it("says a refusal's first line, the rest of it dim beneath", async () => {
			await upstream({
				"a/SKILL.md": "",
				"x/foo/SKILL.md": "",
				"y/foo/SKILL.md": "",
			});

			await exitCode(runAdd("owner/repo", { skill: ["foo", "missing"] }, ui));

			expect(ui.fail).toHaveBeenCalledExactlyOnceWith(
				{
					text: 'owner/repo: no skill named "missing"',
					cause: '"foo" matches more than one skill: x/foo, y/foo',
					plain:
						'owner/repo: no skill named "missing"\n"foo" matches more than one skill: x/foo, y/foo',
				},
				{},
			);
		});

		it("carries what a skill taken from a pack leaves behind under it", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/a/SKILL.md": "",
				"p/skills/b/SKILL.md": "",
				"p/hooks/h.sh": "",
			});

			await runAdd("owner/repo", { skill: ["a"] }, ui);

			const note =
				"part of the pack p — installed on its own, without b and its hooks";
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "a")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow("1 pack", [{ name: "a", detail: `skill\n${note}` }]),
					],
					notes: [machineOnly(`a is ${note}`)],
					tally: closed({ installed: 1 }),
				}),
			);
			expect(await manifest()).toEqual({
				"owner/repo/a": expect.objectContaining({
					type: "skill",
					sourceSubpath: "p/skills/a",
				}),
			});
			expect(await installed(".claude/hooks")).toBe(false);
		});

		it("installs everything with --all", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/s/SKILL.md": "",
				"a/SKILL.md": "",
			});

			await runAdd("owner/repo", { all: true }, ui);

			expect(ui.multiselect).not.toHaveBeenCalled();
			expect(await manifest()).toEqual({
				"owner/repo/p": expect.objectContaining({ type: "pack" }),
				"owner/repo/a": expect.objectContaining({ type: "skill" }),
			});
		});

		it("refuses two picked items that would share a key, naming both paths", async () => {
			await upstream({
				"foo/agntc.json": PACK,
				"foo/skills/bar/SKILL.md": "",
				"x/foo/SKILL.md": "",
			});

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: foo and x/foo would share the key owner/repo/foo — choose one",
					{
						subjects: [[], [measured(SOURCE, "foo", "foo")]],
						rows: [unchanged("1 pack · 1 skill")],
					},
				),
			);
			expect(await installed(".claude")).toBe(false);
		});

		it("refuses two picked skills that would install to one place, naming both paths", async () => {
			await upstream({ "x/foo/SKILL.md": "", "y/foo/SKILL.md": "" });

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: x/foo and y/foo would both install to .claude/skills/foo — choose one",
					{
						subjects: [[], [measured(SOURCE, "foo", "foo")]],
						rows: [unchanged("2 skills")],
					},
				),
			);
			expect(await installed(".claude")).toBe(false);
		});

		it("keeps the source's row, unchanged, when a pick is refused", async () => {
			await upstream({ "x/foo/SKILL.md": "", "y/foo/SKILL.md": "" });
			ui.multiselect.mockResolvedValue([0, 1]);

			expect(await exitCode(runAdd("owner/repo", {}, ui))).toBe(1);

			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: x/foo and y/foo would both install to .claude/skills/foo — choose one",
					{
						subjects: [[], [measured(SOURCE, "foo", "foo")]],
						asked: [sourceRow("2 skills")],
						rows: [unchanged("2 skills")],
					},
				),
			);
			expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.fail);
		});

		it("refuses a pack whose own support folders would install to one place, offering no choice", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/front/react/SKILL.md": "",
				"p/skills/front/refs/x.md": "",
				"p/skills/back/node/SKILL.md": "",
				"p/skills/back/refs/x.md": "",
			});

			const code = await exitCode(runAdd("owner/repo", {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: p can't be installed as it stands: p/skills/back/refs and p/skills/front/refs would both install to .claude/skills/refs",
					{
						subjects: [[], [measured(SOURCE, "p")]],
						rows: [unchanged("1 pack")],
					},
				),
			);
			expect(ui.multiselect).not.toHaveBeenCalled();
			expect(await installed(".claude")).toBe(false);
		});
	});

	describe("reinstalling under the same key", () => {
		const OLD_PACK = installedEntry([".claude/skills/s/"], "pack");

		beforeEach(async () => {
			await write(projectDir, { ".claude/skills/s/SKILL.md": "old" });
			await seedManifest({ "owner/repo/p": OLD_PACK });
		});

		it("replaces the earlier install without asking about its own files", async () => {
			await upstream({ "p/agntc.json": PACK, "p/skills/t/SKILL.md": "" });

			await runAdd("owner/repo/p", {}, ui);

			expect(mockResolveCollisions).not.toHaveBeenCalled();
			expect(mockResolveUnmanaged).not.toHaveBeenCalled();
			expect(await installed(".claude/skills/s")).toBe(false);
			expect(await installed(".claude/skills/t/SKILL.md")).toBe(true);
			expect((await manifest())["owner/repo/p"]).toMatchObject({
				commit: SHA,
				files: [".claude/skills/t/"],
			});
		});

		it("leaves the earlier install and its entry alone when a collision isn't resolved", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/s/SKILL.md": "new",
				"p/skills/t/SKILL.md": "",
			});
			await seedManifest({
				"owner/repo/p": OLD_PACK,
				"other/repo": installedEntry([".claude/skills/t/"]),
			});
			mockResolveCollisions.mockImplementation(async (_, current) => ({
				resolved: false,
				updatedManifest: current,
			}));

			await runAdd("owner/repo/p", {}, ui);

			expect(mockNuke).not.toHaveBeenCalled();
			expect(
				await readFile(join(projectDir, ".claude/skills/s/SKILL.md"), "utf-8"),
			).toBe("old");
			expect((await manifest())["owner/repo/p"]).toEqual(OLD_PACK);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "p")]],
					progress: [CLONING],
					rows: [
						sourceRow(
							"1 pack",
							[
								{
									name: "p",
									detail:
										"files in the way belong to other/repo: .claude/skills/t/",
								},
							],
							"attention",
						),
					],
					tally: closed({ skipped: 1 }),
				}),
			);
		});

		it("leaves the earlier install and its entry alone when unmanaged files aren't overwritten", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/s/SKILL.md": "new",
				"p/agents/x.md": "",
			});
			await write(projectDir, { ".claude/agents/x.md": "mine" });
			mockResolveUnmanaged.mockResolvedValue({
				approved: [],
				cancelled: [".claude/agents/x.md"],
			});

			await runAdd("owner/repo/p", {}, ui);

			expect(mockResolveUnmanaged).toHaveBeenCalledWith(
				[{ head: { subject: "owner/repo/p" }, files: [".claude/agents/x.md"] }],
				interactive(),
			);
			expect(mockNuke).not.toHaveBeenCalled();
			expect(
				await readFile(join(projectDir, ".claude/skills/s/SKILL.md"), "utf-8"),
			).toBe("old");
			expect((await manifest())["owner/repo/p"]).toEqual(OLD_PACK);
		});

		it("drops the entry when the copy fails after the earlier install is removed", async () => {
			await upstream({ "p/agntc.json": PACK, "p/skills/s/SKILL.md": "new" });
			mockCopyItem.mockRejectedValue(new Error("disk full"));

			const code = await exitCode(runAdd("owner/repo/p", {}, ui));

			expect(code).toBe(1);
			expect(await installed(".claude/skills/s")).toBe(false);
			expect(await manifest()).toEqual({});
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "p")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow(
							"1 pack",
							[
								{
									name: "p",
									detail: "disk full; its earlier install was removed",
								},
							],
							"failed",
						),
					],
					tally: closed({ failed: 1 }),
				}),
			);
		});

		it("keeps the entry, and copies nothing, when the earlier install can't be removed", async () => {
			await upstream({ "p/agntc.json": PACK, "p/skills/s/SKILL.md": "new" });
			mockNuke.mockRejectedValue(new Error("EACCES"));

			const code = await exitCode(runAdd("owner/repo/p", {}, ui));

			expect(code).toBe(1);
			expect(mockCopyItem).not.toHaveBeenCalled();
			expect((await manifest())["owner/repo/p"]).toEqual(OLD_PACK);
			expect(ui.rows()).toEqual([
				sourceRow(
					"1 pack",
					[
						{
							name: "p",
							detail: "couldn't remove its earlier install: EACCES",
						},
					],
					"failed",
				),
			]);
		});
	});

	describe("a key another item holds", () => {
		const SKILL_FOO = {
			"skills/foo/SKILL.md": "skill",
			"foo/agntc.json": PACK,
			"foo/skills/bar/SKILL.md": "pack",
			"tools/SKILL.md": "",
		};
		const HELD_BY_PACK =
			"owner/repo/foo is already installed from foo, as a pack; to replace it: npx agntc remove owner/repo/foo, then add again";
		const REPLACE_FOO: NextItem = {
			subject: "owner/repo/foo",
			remedy: {
				lead: "To replace it:",
				steps: [
					{ command: "npx agntc remove owner/repo/foo" },
					{ words: "then add again" },
				],
			},
		};

		beforeEach(async () => {
			await upstream(SKILL_FOO);
		});

		it("refuses a pack whose key a loose skill from another path holds, removing nothing", async () => {
			await runAdd("owner/repo", { skill: ["foo"] }, ui);
			const before = await manifest();
			ui = testUi();

			const code = await exitCode(runAdd("owner/repo/foo", {}, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "foo")]],
					progress: [CLONING],
					rows: [
						sourceRow(
							"1 pack",
							[
								{
									name: "foo",
									detail: "already installed from skills/foo, as a skill",
								},
							],
							"failed",
						),
					],
					next: [REPLACE_FOO],
					tally: closed({ failed: 1 }),
				}),
			);
			expect(
				await readFile(
					join(projectDir, ".claude/skills/foo/SKILL.md"),
					"utf-8",
				),
			).toBe("skill");
			expect(await installed(".claude/skills/bar")).toBe(false);
			expect(await manifest()).toEqual(before);
			expect(mockResolveCollisions).not.toHaveBeenCalled();
		});

		it("refuses a loose skill whose key a pack holds, removing nothing", async () => {
			await runAdd("owner/repo/foo", {}, ui);
			const before = await manifest();
			ui = testUi();

			const code = await exitCode(runAdd("owner/repo", { skill: ["foo"] }, ui));

			expect(code).toBe(1);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "foo")]],
					progress: [CLONING],
					rows: [
						sourceRow(
							"1 pack · 2 skills",
							[
								{
									name: "foo",
									detail: "already installed from foo, as a pack",
								},
							],
							"failed",
						),
					],
					next: [REPLACE_FOO],
					tally: closed({ failed: 1 }),
				}),
			);
			expect(ui.next).toHaveBeenCalledBefore(ui.close);
			expect(
				await readFile(
					join(projectDir, ".claude/skills/bar/SKILL.md"),
					"utf-8",
				),
			).toBe("pack");
			expect(await installed(".claude/skills/foo")).toBe(false);
			expect(await manifest()).toEqual(before);
		});

		it("refuses it with --overwrite too, which replaces files in the way, not entries", async () => {
			await runAdd("owner/repo/foo", {}, ui);
			const before = await manifest();

			const code = await exitCode(
				runAdd("owner/repo", { skill: ["foo"], overwrite: true }, ui),
			);

			expect(code).toBe(1);
			expect(await manifest()).toEqual(before);
		});

		it("reinstalls the same loose skill from the same path", async () => {
			await runAdd("owner/repo", { skill: ["foo"] }, ui);
			await upstream({ "skills/foo/SKILL.md": "skill v2" });

			const code = await exitCode(runAdd("owner/repo", { skill: ["foo"] }, ui));

			expect(code).toBeNull();
			expect(
				await readFile(
					join(projectDir, ".claude/skills/foo/SKILL.md"),
					"utf-8",
				),
			).toBe("skill v2");
			expect((await manifest())["owner/repo/foo"]).toMatchObject({
				type: "skill",
				sourceSubpath: "skills/foo",
				commit: SHA,
			});
		});

		it("without a terminal stops that item and installs the rest, exiting 1", async () => {
			await seedManifest({
				"owner/repo/foo": installedEntry([".claude/skills/bar/"], "pack"),
			});

			const run = await runMachine(addCommand, [
				"owner/repo",
				"--skill",
				"foo",
				"tools",
			]);

			expect(run.exitCode).toBe(1);
			expect(run.document.ok).toBe(false);
			expect(run.document.items).toEqual([
				{
					key: "owner/repo/foo",
					type: "skill",
					path: "skills/foo",
					status: "failed",
					reason: HELD_BY_PACK,
				},
				expect.objectContaining({
					key: "owner/repo/tools",
					status: "installed",
				}),
			]);
			expect(Object.keys(await manifest()).sort()).toEqual([
				"owner/repo/foo",
				"owner/repo/tools",
			]);
		});

		describe("held by the same owner/repo from another source", () => {
			async function skillContent(): Promise<string> {
				return readFile(
					join(projectDir, ".claude/skills/foo/SKILL.md"),
					"utf-8",
				);
			}

			beforeEach(async () => {
				await runAdd("owner/repo", { skill: ["foo"] }, ui);
				await upstream({ "skills/foo/SKILL.md": "elsewhere" });
				vi.clearAllMocks();
				ui = testUi();
			});

			it("refuses a repo of that name on another host, removing nothing", async () => {
				const before = await manifest();

				const code = await exitCode(
					runAdd("https://gitlab.com/owner/repo", { skill: ["foo"] }, ui),
				);

				expect(code).toBe(1);
				expect(ui.rows()).toEqual([
					sourceRow(
						"1 pack · 2 skills",
						[
							{
								name: "foo",
								detail:
									"already installed from https://github.com/owner/repo.git, as a skill",
							},
						],
						"failed",
					),
				]);
				expect(drawn().next).toEqual([REPLACE_FOO]);
				expect(mockNuke).not.toHaveBeenCalled();
				expect(await skillContent()).toBe("skill");
				expect(await manifest()).toEqual(before);
			});

			it("reinstalls the same GitHub repo reached over SSH", async () => {
				const code = await exitCode(
					runAdd("git@github.com:owner/repo", { skill: ["foo"] }, ui),
				);

				expect(code).toBeNull();
				expect(await skillContent()).toBe("elsewhere");
				expect((await manifest())["owner/repo/foo"]).toMatchObject({
					cloneUrl: "git@github.com:owner/repo.git",
					sourceSubpath: "skills/foo",
				});
			});
		});

		describe("held by a legacy entry", () => {
			const legacy = (fields: object) => ({
				ref: null,
				commit: "old",
				installedAt: "2026-01-01T00:00:00.000Z",
				cloneUrl: null,
				files: [".claude/skills/bar/"],
				...fields,
			});

			it("reinstalls a v1 plugin at the pack's path as that pack", async () => {
				await seedManifest({
					"owner/repo/foo": legacy({ type: "plugin" }),
				} as unknown as Manifest);

				const code = await exitCode(runAdd("owner/repo/foo", {}, ui));

				expect(code).toBeNull();
				expect((await manifest())["owner/repo/foo"]).toMatchObject({
					type: "pack",
					commit: SHA,
				});
			});

			it("refuses a skill whose key a v1 plugin holds, which reads as a pack", async () => {
				await seedManifest({
					"owner/repo/foo": legacy({ type: "plugin" }),
				} as unknown as Manifest);

				const code = await exitCode(
					runAdd("owner/repo", { skill: ["foo"] }, ui),
				);

				expect(code).toBe(1);
				expect(ui.rows()).toEqual([
					sourceRow(
						"1 pack · 2 skills",
						[
							{
								name: "foo",
								detail: "already installed from foo, as a pack",
							},
						],
						"failed",
					),
				]);
				expect(drawn().next).toEqual([REPLACE_FOO]);
			});

			it("reinstalls an untyped entry over one skill folder as that skill", async () => {
				await seedManifest({
					"owner/repo/foo": legacy({
						files: [".claude/skills/foo/"],
						sourceSubpath: "skills/foo",
					}),
				} as unknown as Manifest);

				const code = await exitCode(
					runAdd("owner/repo", { skill: ["foo"] }, ui),
				);

				expect(code).toBeNull();
				expect((await manifest())["owner/repo/foo"]).toMatchObject({
					type: "skill",
					commit: SHA,
				});
			});
		});
	});

	describe("a pack and the loose skills from its own source", () => {
		const PACKED = installedEntry([".claude/skills/api/"], "pack");
		const API_NOTE =
			"api is already installed as part of the pack owner/repo/p";
		const PACKED_API = (name: string): Child => ({
			name,
			status: "note",
			detail: "already installed as part of the pack owner/repo/p",
		});

		/** The pack `owner/repo/p`, installed with its skill api. */
		async function installPacked(): Promise<void> {
			await write(projectDir, { ".claude/skills/api/SKILL.md": "" });
			await seedManifest({ "owner/repo/p": PACKED });
		}

		it("drops a loose skill the pack took over even when the pack's copy then fails", async () => {
			await upstream({ "p/agntc.json": PACK, "p/skills/api/SKILL.md": "new" });
			await write(projectDir, { ".claude/skills/api/SKILL.md": "old" });
			await seedManifest({
				"owner/repo/api": installedEntry([".claude/skills/api/"]),
			});
			mockCopyItem.mockRejectedValue(new Error("disk full"));

			const code = await exitCode(runAdd("owner/repo/p", {}, ui));

			expect(code).toBe(1);
			expect(mockResolveCollisions).not.toHaveBeenCalled();
			expect(await installed(".claude/skills/api")).toBe(false);
			expect(await manifest()).toEqual({});
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "p")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow(
							"1 pack",
							[
								{
									name: "p",
									detail:
										"disk full; the skill it took over was removed: owner/repo/api",
								},
							],
							"failed",
						),
					],
					tally: closed({ failed: 1 }),
				}),
			);
		});

		it("--skill on a skill the installed pack holds says so once and installs nothing, exiting 0", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/api/SKILL.md": "",
				"p/skills/models/SKILL.md": "",
			});
			await installPacked();

			const code = await exitCode(runAdd("owner/repo", { skill: ["api"] }, ui));

			expect(code).toBeNull();
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measuredWith(SOURCE, [], ["api"])]],
					progress: [CLONING],
					rows: [sourceRow("1 pack", [PACKED_API("api")], "unchanged")],
					notes: [machineOnly(API_NOTE)],
					tally: closed({}),
				}),
			);
			expect(mockCopyItem).not.toHaveBeenCalled();
			expect(await manifest()).toEqual({ "owner/repo/p": PACKED });
		});

		it("--skill on such a skill and another installs the other, with only the one note for the first", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/api/SKILL.md": "",
				"tools/SKILL.md": "",
			});
			await installPacked();

			await runAdd("owner/repo", { skill: ["api", "tools"] }, ui);

			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measuredWith(SOURCE, ["tools"], ["api"])]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow("1 pack · 1 skill", [skill("tools"), PACKED_API("api")]),
					],
					notes: [machineOnly(API_NOTE)],
					tally: closed({ installed: 1 }),
				}),
			);
			expect(Object.keys(await manifest())).toEqual([
				"owner/repo/p",
				"owner/repo/tools",
			]);
		});

		it("leaves such a skill off the menu, noting it before the menu", async () => {
			await upstream({
				"skills/api/SKILL.md": "",
				"skills/jobs/SKILL.md": "",
				"skills/lint/SKILL.md": "",
			});
			await installPacked();
			ui.multiselect.mockResolvedValue([0]);

			await runAdd("owner/repo", {}, ui);

			const [menu] = ui.multiselect.mock.calls[0]!;
			expect(menu.options.map((option) => option.label)).toEqual([
				"jobs",
				"lint",
			]);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measuredWith(SOURCE, ["jobs", "lint"], ["api"])]],
					progress: [CLONING, copying()],
					asked: [sourceRow("3 skills", [PACKED_API("api")])],
					rows: [
						sourceRow("1 of 2 installed", [skill("jobs"), PACKED_API("api")]),
					],
					notes: [machineOnly(API_NOTE)],
					tally: closed({ installed: 1 }),
				}),
			);
			expect(ui.note).toHaveBeenCalledBefore(ui.multiselect);
			expect(Object.keys(await manifest())).toEqual([
				"owner/repo/p",
				"owner/repo/jobs",
			]);
		});

		it("counts the skills the pack holds on one line while asking, naming each once the run has its row", async () => {
			await upstream({
				"skills/api/SKILL.md": "",
				"skills/db/SKILL.md": "",
				"skills/ui/SKILL.md": "",
				"skills/jobs/SKILL.md": "",
			});
			const held = ["api", "db", "ui"].map((name) => `.claude/skills/${name}/`);
			await write(
				projectDir,
				Object.fromEntries(held.map((path) => [`${path}SKILL.md`, ""])),
			);
			await seedManifest({ "owner/repo/p": installedEntry(held, "pack") });
			ui.multiselect.mockResolvedValue([0]);

			await runAdd("owner/repo", {}, ui);

			expect(drawn()).toEqual(
				screen({
					subjects: [
						[],
						[measuredWith(SOURCE, ["jobs"], ["api", "db", "ui", "3 skills"])],
					],
					progress: [CLONING, copying()],
					asked: [sourceRow("4 skills", [PACKED_API("3 skills")])],
					rows: [
						sourceRow("1 of 1 installed", [
							skill("jobs"),
							PACKED_API("api"),
							PACKED_API("db"),
							PACKED_API("ui"),
						]),
					],
					notes: ["api", "db", "ui"].map((name) =>
						machineOnly(
							`${name} is already installed as part of the pack owner/repo/p`,
						),
					),
					tally: closed({ installed: 1 }),
				}),
			);
		});

		it("keeps the skills it left out on the source's row, unchanged, when the menu is dismissed", async () => {
			await upstream({
				"skills/api/SKILL.md": "",
				"skills/jobs/SKILL.md": "",
				"skills/lint/SKILL.md": "",
			});
			await installPacked();
			ui.multiselect.mockResolvedValue([]);

			expect(await exitCode(runAdd("owner/repo", {}, ui))).toBe(0);

			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measuredWith(SOURCE, ["jobs", "lint"], ["api"])]],
					progress: [CLONING],
					asked: [sourceRow("3 skills", [PACKED_API("api")])],
					rows: [sourceRow("3 skills", [PACKED_API("api")], "unchanged")],
					notes: [machineOnly(API_NOTE)],
					cancelled: ["Cancelled — nothing selected"],
				}),
			);
		});

		it("draws the skills it left out before refusing what --all would install to one place", async () => {
			await upstream({
				"skills/api/SKILL.md": "",
				"x/foo/SKILL.md": "",
				"y/foo/SKILL.md": "",
			});
			await installPacked();

			expect(await exitCode(runAdd("owner/repo", { all: true }, ui))).toBe(1);

			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: x/foo and y/foo would both install to .claude/skills/foo — choose one",
					{
						subjects: [[], [measuredWith(SOURCE, ["foo", "foo"], ["api"])]],
						rows: [sourceRow("3 skills", [PACKED_API("api")], "unchanged")],
						notes: [machineOnly(API_NOTE)],
					},
				),
			);
			expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.fail);
		});

		it("draws the skills it left out before refusing a pick that would install to one place", async () => {
			await upstream({
				"skills/api/SKILL.md": "",
				"x/foo/SKILL.md": "",
				"y/foo/SKILL.md": "",
			});
			await installPacked();
			ui.multiselect.mockResolvedValue([0, 1]);

			expect(await exitCode(runAdd("owner/repo", {}, ui))).toBe(1);

			expect(drawn()).toEqual(
				refusedAfterClone(
					"owner/repo: x/foo and y/foo would both install to .claude/skills/foo — choose one",
					{
						subjects: [[], [measuredWith(SOURCE, ["foo", "foo"], ["api"])]],
						asked: [sourceRow("3 skills", [PACKED_API("api")])],
						rows: [sourceRow("3 skills", [PACKED_API("api")], "unchanged")],
						notes: [machineOnly(API_NOTE)],
					},
				),
			);
			expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.fail);
		});

		it("settles the copying into a failed row, with the skills it left out, when the run then fails", async () => {
			await upstream({ "skills/api/SKILL.md": "", "skills/jobs/SKILL.md": "" });
			await installPacked();
			const agntc = join(projectDir, ".agntc");
			mockCopyItem.mockImplementationOnce(async (...args) => {
				await chmod(agntc, 0o500);
				return actualCopyItem.copyItem(...args);
			});

			try {
				const code = await exitCode(
					runAdd("owner/repo", { skill: ["api", "jobs"] }, ui),
				);

				expect(code).toBe(1);
			} finally {
				await chmod(agntc, 0o700);
			}
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measuredWith(SOURCE, ["jobs"], ["api"])]],
					progress: [CLONING, copying()],
					rows: [sourceRow("2 skills", [PACKED_API("api")], "failed")],
					notes: [machineOnly(API_NOTE)],
					failed: [expect.stringContaining("EACCES")],
				}),
			);
			expect(ui.blocks[1]!.tasks[0]!.settle).toHaveBeenCalledBefore(ui.fail);
		});

		it("--skill on a skill named like the installed pack's support folder isn't left out: the pack's folder is in its way", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/api/SKILL.md": "",
				"p/skills/shared/notes.md": "",
				"tools/shared/SKILL.md": "",
			});
			const pack = installedEntry(
				[".claude/skills/api/", ".claude/skills/shared/"],
				"pack",
			);
			await write(projectDir, {
				".claude/skills/api/SKILL.md": "",
				".claude/skills/shared/notes.md": "",
			});
			await seedManifest({ "owner/repo/p": pack });

			const run = await runMachine(addCommand, [
				"owner/repo",
				"--skill",
				"shared",
			]);

			expect(run.exitCode).toBe(1);
			expect(run.document).toMatchObject({
				notes: [],
				items: [
					{
						key: "owner/repo/shared",
						status: "skipped",
						reason:
							"files in the way belong to owner/repo/p: .claude/skills/shared/",
						flags: ["--overwrite"],
					},
				],
			});
			expect(await manifest()).toEqual({ "owner/repo/p": pack });
		});

		it("without a terminal, reports the note and nothing installed, exiting 0", async () => {
			await upstream({ "p/agntc.json": PACK, "p/skills/api/SKILL.md": "" });
			await installPacked();

			const run = await runMachine(addCommand, [
				"owner/repo",
				"--skill",
				"api",
			]);

			expect(run.exitCode).toBe(0);
			expect(run.document).toMatchObject({
				ok: true,
				items: [],
				notes: [API_NOTE],
			});
		});
	});

	describe("installing", () => {
		it("records ref, commit, clone URL and constraint on every entry", async () => {
			await upstream({
				"a/SKILL.md": "",
				"p/agntc.json": PACK,
				"p/s/SKILL.md": "",
			});
			mockFetchRemoteTags.mockResolvedValue(["v1.2.0"]);

			await runAdd("owner/repo", { all: true }, ui);

			const shared = {
				ref: "v1.2.0",
				commit: SHA,
				cloneUrl: "https://github.com/owner/repo.git",
				constraint: "^1.2.0",
			};
			expect(await manifest()).toEqual({
				"owner/repo/p": expect.objectContaining({
					...shared,
					type: "pack",
					files: [".claude/skills/s/"],
				}),
				"owner/repo/a": expect.objectContaining({
					...shared,
					type: "skill",
					files: [".claude/skills/a/"],
				}),
			});
			for (const entry of Object.values(await manifest())) {
				expect(entry).not.toHaveProperty("localRoot");
			}
		});

		it("reads a pack's agents/ once to work out the files it claims", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/s/SKILL.md": "",
				"p/agents/reviewer.md": "",
			});

			await runAdd("owner/repo/p", {}, ui);

			expect(mockListAgentFiles).toHaveBeenCalledExactlyOnceWith(
				join(cloneDir, "p", "agents"),
			);
			expect((await manifest())["owner/repo/p"]?.files).toEqual([
				".claude/skills/s/",
				".claude/agents/reviewer.md",
			]);
		});

		it("asks about a collision with another entry and installs once it's resolved, its row saying whose files went", async () => {
			await upstream({ "a/SKILL.md": "" });
			await seedManifest({
				"other/repo": installedEntry([".claude/skills/a/"]),
			});
			mockResolveCollisions.mockImplementation(async (collisions, current) => {
				expect([...collisions.keys()]).toEqual(["other/repo"]);
				const { "other/repo": _, ...rest } = current;
				return { resolved: true, updatedManifest: rest };
			});

			await runAdd("owner/repo", {}, ui);

			expect(Object.keys(await manifest())).toEqual(["owner/repo/a"]);
			expect(ui.rows()).toEqual([
				sourceRow("1 skill", [
					{
						name: "a",
						detail: "skill\nremoved other/repo, whose files were in the way: a",
					},
				]),
			]);
		});

		it("says on the item skipped at a no which entries a yes before it removed", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/s/SKILL.md": "",
				"p/skills/t/SKILL.md": "",
			});
			await seedManifest({
				"other/one": installedEntry([".claude/skills/s/"]),
				"other/two": installedEntry([".claude/skills/t/"]),
			});
			mockResolveCollisions.mockImplementation(async (_, current) => {
				const { "other/one": _one, ...rest } = current;
				return { resolved: false, updatedManifest: rest };
			});

			await runAdd("owner/repo/p", {}, ui);

			expect(Object.keys(await manifest())).toEqual(["other/two"]);
			expect(ui.rows()).toEqual([
				sourceRow(
					"1 pack",
					[
						{
							name: "p",
							detail: [
								"files in the way belong to other/two: .claude/skills/t/",
								"removed other/one, whose files were in the way: s",
							].join("\n"),
						},
					],
					"attention",
				),
			]);
		});

		it("lists the items in their own order, though one that fails its check is settled before one that installs", async () => {
			await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
			await seedManifest({
				"owner/repo/b": installedEntry([".claude/skills/x/"], "pack"),
			});

			expect(await exitCode(runAdd("owner/repo", { all: true }, ui))).toBe(1);

			const [row] = ui.rows();
			expect(row?.children?.map(({ name, status }) => [name, status])).toEqual([
				["a", "done"],
				["b", "failed"],
			]);
			const [body] = ui.report.mock.calls[0]! as [{ items: { key: string }[] }];
			expect(body.items.map(({ key }) => key)).toEqual([
				"owner/repo/b",
				"owner/repo/a",
			]);
		});

		describe("stopped before anything is copied", () => {
			beforeEach(async () => {
				await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
				await seedManifest({
					"other/repo": installedEntry([".claude/skills/a/"]),
				});
			});

			it("draws the source's row, unchanged, before an error thrown while checking", async () => {
				mockCheckItemLinks.mockRejectedValueOnce(new Error("lstat failed"));

				expect(await exitCode(runAdd("owner/repo", { all: true }, ui))).toBe(1);

				expect(drawn()).toEqual(
					refusedAfterClone("lstat failed", {
						subjects: [[], [measured(SOURCE, "a", "b")]],
						rows: [unchanged("2 skills")],
					}),
				);
				expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.fail);
			});

			it("draws the source's row, unchanged, before a failure raised through the Ui in a step", async () => {
				mockResolveCollisions.mockImplementationOnce(
					(_, _manifest, _root, ui) => ui.fail("can't ask without a terminal"),
				);

				expect(await exitCode(runAdd("owner/repo", { all: true }, ui))).toBe(1);

				expect(drawn()).toEqual(
					refusedAfterClone("can't ask without a terminal", {
						subjects: [[], [measured(SOURCE, "a", "b")]],
						rows: [unchanged("2 skills")],
					}),
				);
				expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.fail);
			});

			it("draws the source's row, unchanged, before a cancel raised through the Ui in a step", async () => {
				mockResolveCollisions.mockImplementationOnce(
					async (_, _manifest, _root, ui) => {
						ui.cancel("Cancelled");
						throw new ExitSignal(0);
					},
				);

				expect(await exitCode(runAdd("owner/repo", { all: true }, ui))).toBe(0);

				expect(drawn()).toEqual(
					screen({
						subjects: [[], [measured(SOURCE, "a", "b")]],
						progress: [CLONING],
						rows: [unchanged("2 skills")],
						cancelled: ["Cancelled"],
					}),
				);
				expect(ui.blocks[1]!.row).toHaveBeenCalledBefore(ui.cancel);
			});
		});

		it("skips an item whose collision isn't resolved and installs the rest", async () => {
			await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
			await seedManifest({
				"other/repo": installedEntry([".claude/skills/a/"]),
			});
			mockResolveCollisions.mockImplementation(async (_, current) => ({
				resolved: false,
				updatedManifest: current,
			}));

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBeNull();
			expect(Object.keys(await manifest()).sort()).toEqual([
				"other/repo",
				"owner/repo/b",
			]);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "a", "b")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow(
							"2 skills",
							[
								{
									name: "a",
									status: "attention",
									detail:
										"files in the way belong to other/repo: .claude/skills/a/",
								},
								{ ...skill("b"), status: "done" },
							],
							"attention",
						),
					],
					tally: closed({ installed: 1, skipped: 1 }),
				}),
			);
		});

		it("names a local item on the question's row by its folder from home, as local", async () => {
			const home = join(testDir, "home");
			vi.mocked(homedir).mockReturnValue(home);
			onTestFinished(() => {
				vi.mocked(homedir).mockReset();
			});
			const local = join(home, "my-skills");
			await write(local, { "a/SKILL.md": "", "b/SKILL.md": "" });
			await write(projectDir, { ".claude/skills/a/SKILL.md": "mine" });
			mockResolveUnmanaged.mockResolvedValue({
				approved: [],
				cancelled: [".claude/skills/a/"],
			});

			await runAdd(local, { all: true }, ui);

			expect(mockResolveUnmanaged).toHaveBeenCalledWith(
				[
					{
						head: { subject: "~/my-skills/a", meta: "local" },
						files: [".claude/skills/a/"],
					},
				],
				interactive(),
			);
		});

		it("skips an item whose unmanaged files the user won't overwrite", async () => {
			await upstream({ "a/SKILL.md": "" });
			await write(projectDir, { ".claude/skills/a/SKILL.md": "mine" });
			mockResolveUnmanaged.mockResolvedValue({
				approved: [],
				cancelled: [".claude/skills/a/"],
			});

			await runAdd("owner/repo", {}, ui);

			expect(mockResolveUnmanaged).toHaveBeenCalledWith(
				[{ head: { subject: "owner/repo/a" }, files: [".claude/skills/a/"] }],
				interactive(),
			);
			expect(
				await readFile(join(projectDir, ".claude/skills/a/SKILL.md"), "utf-8"),
			).toBe("mine");
			expect(ui.rows()).toEqual([
				sourceRow(
					"1 skill",
					[
						{
							name: "a",
							detail:
								"files in the way weren't installed by agntc: .claude/skills/a/",
						},
					],
					"attention",
				),
			]);
			expect(drawn().tally).toEqual(closed({ skipped: 1 }));
		});

		it("fails an item holding an escaping symlink, installs its siblings, then exits non-zero", async () => {
			await upstream({ "good/SKILL.md": "", "bad/SKILL.md": "" });
			await write(testDir, { "secret.txt": "" });
			await symlink(join(testDir, "secret.txt"), join(upstreamDir, "bad/leak"));

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBe(1);
			expect(Object.keys(await manifest())).toEqual(["owner/repo/good"]);
			expect(await installed(".claude/skills/bad")).toBe(false);
			expect(ui.rows()).toEqual([
				sourceRow(
					"2 skills",
					[
						{
							name: "bad",
							status: "failed",
							detail: expect.stringMatching(/^symlink "bad\/leak"/),
						},
						{ ...skill("good"), status: "done" },
					],
					"failed",
				),
			]);
		});

		it("fails an item whose copy throws and exits non-zero after the close", async () => {
			await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
			mockCopyItem.mockImplementation(async (item, root, dir) => {
				if (item.kind === "skill" && item.skill.name === "a") {
					throw new Error("disk full");
				}
				return actualCopyItem.copyItem(item, root, dir);
			});

			const code = await exitCode(runAdd("owner/repo", { all: true }, ui));

			expect(code).toBe(1);
			expect(Object.keys(await manifest())).toEqual(["owner/repo/b"]);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "a", "b")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow(
							"2 skills",
							[
								{ name: "a", status: "failed", detail: "disk full" },
								{ ...skill("b"), status: "done" },
							],
							"failed",
						),
					],
					tally: closed({ installed: 1, failed: 1 }),
				}),
			);
			expect(ui.close).toHaveBeenCalledBefore(ui.report);
		});

		it("hangs each item under the source's row, a pack with its counts", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/x/SKILL.md": "",
				"p/skills/y/SKILL.md": "",
				"p/agents/a.md": "",
				"p/hooks/h.sh": "",
				"tools/lint/SKILL.md": "",
			});

			await runAdd("owner/repo", { all: true }, ui);

			expect(drawn()).toEqual(
				screen({
					subjects: [[], [measured(SOURCE, "p", "lint")]],
					progress: [CLONING, copying()],
					rows: [
						sourceRow("1 pack · 1 skill", [
							{ name: "p", detail: "pack · 2 skills, 1 agent, 1 hook" },
							skill("lint"),
						]),
					],
					tally: closed({ installed: 2 }),
				}),
			);
		});

		it("copies under progress in the source's row only when something will be copied", async () => {
			await upstream({ "a/SKILL.md": "" });
			mockResolveUnmanaged.mockResolvedValue({
				approved: [],
				cancelled: [".claude/skills/a/"],
			});
			await write(projectDir, { ".claude/skills/a/SKILL.md": "" });

			await runAdd("owner/repo", {}, ui);

			expect(drawn().progress).toEqual([CLONING]);
			expect(ui.blocks[1]!.row).toHaveBeenCalledOnce();
		});
	});
	describe("--overwrite", () => {
		beforeEach(async () => {
			await upstream({ "a/SKILL.md": "new" });
		});

		it("replaces another entry's files without asking, removing that entry", async () => {
			await write(projectDir, { ".claude/skills/a/SKILL.md": "theirs" });
			await seedManifest({
				"other/repo": installedEntry([
					".claude/skills/a/",
					".claude/skills/z/",
				]),
			});

			await runAdd("owner/repo", { overwrite: true }, ui);

			expect(mockResolveCollisions).not.toHaveBeenCalled();
			expect(Object.keys(await manifest())).toEqual(["owner/repo/a"]);
			expect(
				await readFile(join(projectDir, ".claude/skills/a/SKILL.md"), "utf-8"),
			).toBe("new");
			expect(ui.rows()).toEqual([
				sourceRow("1 skill", [
					{
						name: "a",
						detail: "skill\nremoved other/repo, whose files were in the way: a",
					},
				]),
			]);
		});

		it("replaces files agntc didn't install without asking", async () => {
			await write(projectDir, { ".claude/skills/a/SKILL.md": "mine" });

			await runAdd("owner/repo", { overwrite: true }, ui);

			expect(mockResolveUnmanaged).not.toHaveBeenCalled();
			expect(
				await readFile(join(projectDir, ".claude/skills/a/SKILL.md"), "utf-8"),
			).toBe("new");
			expect(Object.keys(await manifest())).toEqual(["owner/repo/a"]);
			expect(ui.rows()).toEqual([
				sourceRow("1 skill", [
					{
						name: "a",
						detail: "skill\nreplaced files agntc didn't install: a",
					},
				]),
			]);
		});

		it("replaces another entry's files without a terminal", async () => {
			await write(projectDir, { ".claude/skills/a/SKILL.md": "theirs" });
			await seedManifest({
				"other/repo": installedEntry([".claude/skills/a/"]),
			});

			const run = await runMachine(addCommand, ["owner/repo", "--overwrite"]);

			expect(run.exitCode).toBe(0);
			expect(run.document).toMatchObject({
				ok: true,
				items: [{ key: "owner/repo/a", status: "installed" }],
			});
			expect(Object.keys(await manifest())).toEqual(["owner/repo/a"]);
			expect(
				await readFile(join(projectDir, ".claude/skills/a/SKILL.md"), "utf-8"),
			).toBe("new");
		});

		it("replaces files agntc didn't install without a terminal", async () => {
			await write(projectDir, { ".claude/skills/a/SKILL.md": "mine" });

			const run = await runMachine(addCommand, ["owner/repo", "--overwrite"]);

			expect(run.exitCode).toBe(0);
			expect(run.document).toMatchObject({
				ok: true,
				items: [{ key: "owner/repo/a", status: "installed" }],
			});
			expect(mockResolveUnmanaged).not.toHaveBeenCalled();
			expect(
				await readFile(join(projectDir, ".claude/skills/a/SKILL.md"), "utf-8"),
			).toBe("new");
		});

		describe("left off, without a terminal", () => {
			beforeEach(async () => {
				await upstream({ "b/SKILL.md": "" });
			});

			it("stops an item whose files belong to another entry, naming the flag, and installs the rest", async () => {
				await write(projectDir, { ".claude/skills/a/SKILL.md": "theirs" });
				await seedManifest({
					"other/repo": installedEntry([".claude/skills/a/"]),
				});

				const run = await runMachine(addCommand, ["owner/repo", "--all"]);

				expect(run.exitCode).toBe(1);
				expect(run.document.ok).toBe(false);
				expect(run.document.items).toEqual([
					{
						key: "owner/repo/a",
						type: "skill",
						path: "a",
						status: "skipped",
						reason: "files in the way belong to other/repo: .claude/skills/a/",
						flags: ["--overwrite"],
					},
					expect.objectContaining({
						key: "owner/repo/b",
						status: "installed",
					}),
				]);
				expect(mockResolveCollisions).not.toHaveBeenCalled();
				expect(Object.keys(await manifest()).sort()).toEqual([
					"other/repo",
					"owner/repo/b",
				]);
				expect(
					await readFile(
						join(projectDir, ".claude/skills/a/SKILL.md"),
						"utf-8",
					),
				).toBe("theirs");
			});

			it("stops an item whose files agntc didn't install, naming the flag, and installs the rest", async () => {
				await write(projectDir, { ".claude/skills/a/SKILL.md": "mine" });

				const run = await runMachine(addCommand, ["owner/repo", "--all"]);

				expect(run.exitCode).toBe(1);
				expect(run.document.items).toEqual([
					{
						key: "owner/repo/a",
						type: "skill",
						path: "a",
						status: "skipped",
						reason:
							"files in the way weren't installed by agntc: .claude/skills/a/",
						flags: ["--overwrite"],
					},
					expect.objectContaining({
						key: "owner/repo/b",
						status: "installed",
					}),
				]);
				expect(mockResolveUnmanaged).not.toHaveBeenCalled();
				expect(
					await readFile(
						join(projectDir, ".claude/skills/a/SKILL.md"),
						"utf-8",
					),
				).toBe("mine");
			});
		});
	});

	describe("an item whose way can't be cleared", () => {
		const theirs = installedEntry([".claude/skills/a/"]);

		beforeEach(async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/a/SKILL.md": "new",
				"p/agents/x.md": "agent",
				"tools/b/SKILL.md": "new",
			});
			await write(projectDir, {
				".claude/skills/a/SKILL.md": "theirs",
				".claude/agents/x.md": "mine",
			});
			await seedManifest({ "other/repo": theirs });
		});

		it("fails that item, installs the rest, exits 1, and records the entry a collision removed as gone", async () => {
			mockRemovePaths.mockRejectedValueOnce(
				new Error("EACCES: permission denied"),
			);

			const run = await runMachine(addCommand, [
				"owner/repo",
				"--all",
				"--overwrite",
			]);

			expect(run.exitCode).toBe(1);
			expect(run.document.items).toEqual([
				{
					key: "owner/repo/p",
					type: "pack",
					path: "p",
					status: "failed",
					reason:
						"couldn't clear the files in its way: EACCES: permission denied",
				},
				expect.objectContaining({ key: "owner/repo/b", status: "installed" }),
			]);
			expect(Object.keys(await manifest())).toEqual(["owner/repo/b"]);
			expect(await installed(".claude/skills/a")).toBe(false);
			expect(
				await readFile(join(projectDir, ".claude/agents/x.md"), "utf-8"),
			).toBe("mine");
		});

		it("keeps an entry whose files couldn't be removed recorded", async () => {
			mockNuke.mockRejectedValueOnce(new Error("EACCES: permission denied"));

			const run = await runMachine(addCommand, [
				"owner/repo",
				"--all",
				"--overwrite",
			]);

			expect(run.exitCode).toBe(1);
			expect(Object.keys(await manifest()).sort()).toEqual([
				"other/repo",
				"owner/repo/b",
			]);
		});
	});

	describe("a real folder at a pack's agent and hook targets", () => {
		const TARGETS = [".claude/agents/foo.md", ".claude/hooks/x.sh"];

		beforeEach(async () => {
			await upstream({
				"agntc.json": PACK,
				"skills/s/SKILL.md": "",
				"agents/foo.md": "agent",
				"hooks/x.sh": "hook",
			});
			await write(projectDir, {
				".claude/agents/foo.md/notes.md": "mine",
				".claude/hooks/x.sh/notes.md": "mine",
			});
		});

		async function expectPackInstalled(): Promise<void> {
			expect(
				await readFile(join(projectDir, ".claude/agents/foo.md"), "utf-8"),
			).toBe("agent");
			expect(
				await readFile(join(projectDir, ".claude/hooks/x.sh"), "utf-8"),
			).toBe("hook");
			expect(Object.keys(await manifest())).toEqual(["owner/repo"]);
		}

		it("is replaced with --overwrite", async () => {
			await runAdd("owner/repo", { overwrite: true }, ui);

			await expectPackInstalled();
		});

		it("is replaced once the prompt approves", async () => {
			mockResolveUnmanaged.mockResolvedValue({
				approved: TARGETS,
				cancelled: [],
			});

			await runAdd("owner/repo", {}, ui);

			expect(mockResolveUnmanaged).toHaveBeenCalledWith(
				[{ head: { subject: "owner/repo" }, files: TARGETS }],
				interactive(),
			);
			await expectPackInstalled();
			expect(ui.rows()[0]!.children).toEqual([
				{
					name: "repo",
					detail:
						"pack · 1 skill, 1 agent, 1 hook\nreplaced files agntc didn't install: foo.md and x.sh",
				},
			]);
		});
	});

	describe("--list", () => {
		beforeEach(async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/s/SKILL.md": "",
				"p/hooks/h.sh": "",
				"tools/a/SKILL.md": "---\ndescription: Does A\n---\n",
				"agents/x.md": "",
			});
		});

		it("hangs each pack with its skill count and each skill with its description under the source's row, installing nothing", async () => {
			await runAdd("owner/repo@v1.0.0", { list: true }, ui);

			expect(mockCloneSource).toHaveBeenCalledWith(
				expect.objectContaining({ ref: "v1.0.0" }),
			);
			const listed = sourceRow(
				"1 pack · 1 skill",
				[
					{ name: "p", detail: "pack · 1 skill, 1 hook" },
					{ name: "a", detail: "Does A" },
				],
				"done",
				{ subject: "owner/repo", meta: "v1.0.0" },
			);
			expect(drawn()).toEqual(
				screen({
					subjects: [[], [listed]],
					progress: [CLONING],
					rows: [listed],
					warnings: [
						sentence(
							"repo has agents/ that won't be installed — it contains packs (p), so --pack can't bundle it",
						),
					],
					tally: closed({}),
				}),
			);
			expect(ui.multiselect).not.toHaveBeenCalled();
			expect(await installed(".agntc")).toBe(false);
			expect(await installed(".claude")).toBe(false);
		});

		it("puts a stray's --pack line under Next", async () => {
			await upstream({ "tools/agents/b.md": "" });

			await runAdd("owner/repo/tools", { list: true }, ui);

			const command = "npx agntc add owner/repo/tools --pack";
			expect(drawn()).toMatchObject({
				warnings: [
					machineOnly(
						`tools has agents/ that won't be installed — to install them as a pack: ${command}`,
					),
				],
				next: [packLine("tools", "agents/", command)],
				tally: closed({}),
			});
			expect(ui.next).toHaveBeenCalledBefore(ui.close);
		});

		it("prints the listing as one document without a terminal", async () => {
			mockFetchRemoteTags.mockResolvedValue(["v1.2.0"]);

			const run = await runMachine(addCommand, ["owner/repo", "--list"]);

			expect(run.exitCode).toBe(0);
			expect(run.document).toEqual({
				ok: true,
				command: "add",
				scope: "project",
				source: "owner/repo",
				ref: "v1.2.0",
				commit: SHA,
				constraint: "^1.2.0",
				packs: [
					{
						name: "p",
						path: "p",
						skillCount: 1,
						skills: [{ name: "s", path: "p/skills/s", description: null }],
						supportFolders: [],
						assetDirs: ["hooks"],
					},
				],
				skills: [{ name: "a", path: "tools/a", description: "Does A" }],
				strays: [{ path: "", assetDirs: ["agents"] }],
				warnings: [],
				notes: [],
			});
			expect(run.stdout).toBe(`${JSON.stringify(run.document, null, 2)}\n`);
			expect(await installed(".claude")).toBe(false);
		});

		it("reads only the path given", async () => {
			const run = await runMachine(addCommand, ["owner/repo/tools", "--list"]);

			expect(run.document).toMatchObject({
				source: "owner/repo",
				packs: [],
				skills: [{ name: "a", path: "tools/a" }],
				strays: [],
			});
		});

		it("reads the path as one pack with --pack", async () => {
			const run = await runMachine(addCommand, [
				"owner/repo/tools",
				"--list",
				"--pack",
			]);

			expect(run.document).toMatchObject({
				packs: [{ name: "tools", path: "tools", skillCount: 1 }],
				skills: [],
			});
		});

		it.each([
			[{ skill: ["a"] }, "--skill and --list can't be combined"],
			[{ all: true }, "--all and --list can't be combined"],
		])("refuses %o alongside it before reading the source", async (flags, message) => {
			const code = await exitCode(
				runAdd("owner/repo", { list: true, ...flags }, ui),
			);

			expect(code).toBe(1);
			expect(drawn()).toEqual(screen({ failed: [message] }));
			expect(mockCloneSource).not.toHaveBeenCalled();
		});
	});

	describe("without a terminal", () => {
		it("prints one document of what it installed, and nothing else", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/s/SKILL.md": "",
				"a/SKILL.md": "",
			});
			mockFetchRemoteTags.mockResolvedValue(["v1.2.0"]);

			const run = await runMachine(addCommand, ["owner/repo", "--all"]);

			expect(run.exitCode).toBe(0);
			expect(run.document).toEqual({
				ok: true,
				command: "add",
				scope: "project",
				source: "owner/repo",
				ref: "v1.2.0",
				commit: SHA,
				constraint: "^1.2.0",
				items: [
					{
						key: "owner/repo/p",
						type: "pack",
						path: "p",
						status: "installed",
						files: [".claude/skills/s/"],
					},
					{
						key: "owner/repo/a",
						type: "skill",
						path: "a",
						status: "installed",
						files: [".claude/skills/a/"],
					},
				],
				warnings: [],
				notes: [],
			});
			expect(run.stdout).toBe(`${JSON.stringify(run.document, null, 2)}\n`);
		});

		it("installs the one thing found without asking", async () => {
			await upstream({ "a/SKILL.md": "" });

			const run = await runMachine(addCommand, ["owner/repo"]);

			expect(run.document.ok).toBe(true);
			expect(Object.keys(await manifest())).toEqual(["owner/repo/a"]);
		});

		it("refuses to guess when several things are found, naming the flags and listing what was found", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/s/SKILL.md": "",
				"a/SKILL.md": "---\ndescription: Does A\n---\n",
			});

			const run = await runMachine(addCommand, ["owner/repo"]);

			expect(run.exitCode).toBe(1);
			expect(run.document.error).toEqual({
				message:
					"owner/repo: found more than one thing to install — name what to install with --skill, --pack or --all, or add the path to one skill or pack:\n  p (pack · 1 skill)\n  a (Does A)",
				flags: ["--skill", "--pack", "--all"],
			});
			expect(run.document).toMatchObject({
				ok: false,
				packs: [{ name: "p", path: "p", skillCount: 1 }],
				skills: [{ name: "a", path: "a", description: "Does A" }],
			});
			expect(run.stdout).toBe(`${JSON.stringify(run.document, null, 2)}\n`);
			expect(await installed(".agntc")).toBe(false);
		});

		it("reports each item when some install and some fail, exiting 1", async () => {
			await upstream({ "good/SKILL.md": "", "bad/SKILL.md": "" });
			await write(testDir, { "secret.txt": "" });
			await symlink(join(testDir, "secret.txt"), join(upstreamDir, "bad/leak"));

			const run = await runMachine(addCommand, ["owner/repo", "--all"]);

			expect(run.exitCode).toBe(1);
			expect(run.document.ok).toBe(false);
			expect(run.document.items).toEqual([
				{
					key: "owner/repo/bad",
					type: "skill",
					path: "bad",
					status: "failed",
					reason: expect.stringMatching(/^symlink "bad\/leak"/),
				},
				expect.objectContaining({
					key: "owner/repo/good",
					status: "installed",
				}),
			]);
		});

		it("prints an error document when the clone fails", async () => {
			mockCloneSource.mockRejectedValue(new Error("git clone failed"));

			const run = await runMachine(addCommand, ["owner/repo"]);

			expect(run.exitCode).toBe(1);
			expect(run.document).toEqual({
				ok: false,
				command: "add",
				scope: "project",
				error: { message: "git clone failed" },
				warnings: [],
				notes: [],
			});
		});

		it("carries stray notices and malformed config warnings as warnings, and notes as notes", async () => {
			await upstream({
				"p/agntc.json": PACK,
				"p/skills/a/SKILL.md": "",
				"p/skills/b/SKILL.md": "",
				"x/agntc.json": "{not json",
				"agents/x.md": "",
			});

			const run = await runMachine(addCommand, ["owner/repo", "--skill", "a"]);

			expect(run.document.warnings).toEqual([
				expect.stringMatching(/^Ignoring malformed agntc\.json/),
				"repo has agents/ that won't be installed — it contains packs (p), so --pack can't bundle it",
			]);
			expect(run.document.notes).toEqual([
				"a is part of the pack p — installed on its own, without b",
			]);
		});

		it("notes that --plugin is now --pack", async () => {
			await upstream({ "skills/a/SKILL.md": "" });

			const run = await runMachine(addCommand, ["owner/repo", "--plugin"]);

			expect(run.document.notes).toEqual(["--plugin is now --pack"]);
		});
	});
});
