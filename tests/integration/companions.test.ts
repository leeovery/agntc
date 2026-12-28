import { execFileSync } from "node:child_process";
import {
	access,
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/git-clone.js", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../src/git-clone.js")>();
	return { ...actual, cloneSource: vi.fn(actual.cloneSource) };
});

vi.mock("../../src/git-utils.js", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../src/git-utils.js")>();
	return { ...actual, fetchRemoteTags: vi.fn(actual.fetchRemoteTags) };
});

import { type AddOptions, addCommand, runAdd } from "../../src/commands/add.js";
import type { AddItemJson } from "../../src/documents.js";
import { ExitSignal } from "../../src/exit-signal.js";
import { cloneSource } from "../../src/git-clone.js";
import { fetchRemoteTags } from "../../src/git-utils.js";
import type { Manifest } from "../../src/manifest.js";
import { globalScope, projectScope, type Scope } from "../../src/scope.js";
import { type MachineRun, runMachine } from "../helpers/machine.js";
import { type TestUi, testUi } from "../helpers/test-ui.js";

// Real git throughout: `owner/repo` is a repo on disk, reached at its GitHub
// URL through git's own `insteadOf`, its packs released by folder tags.

const PACK = { type: "pack" };
const LARAVEL = "owner/repo/laravel";
const ENGINEERING = "owner/repo/engineering";

const actualClone = (
	await vi.importActual<typeof import("../../src/git-clone.js")>(
		"../../src/git-clone.js",
	)
).cloneSource;
const actualTags = (
	await vi.importActual<typeof import("../../src/git-utils.js")>(
		"../../src/git-utils.js",
	)
).fetchRemoteTags;

let testDir: string;
let projectDir: string;
let repoDir: string;

type Files = Record<string, string | object | null>;

const naming = (...names: unknown[]) => ({ ...PACK, with: names });

beforeEach(async () => {
	vi.clearAllMocks();
	vi.mocked(cloneSource).mockImplementation(actualClone);
	vi.mocked(fetchRemoteTags).mockImplementation(actualTags);
	testDir = await realpath(await mkdtemp(join(tmpdir(), "agntc-companions-")));
	projectDir = join(testDir, "project");
	repoDir = join(testDir, "remotes/owner/repo.git");
	await mkdir(projectDir, { recursive: true });
	await mkdir(repoDir, { recursive: true });
	await writeFile(
		join(testDir, "gitconfig"),
		[
			`[url "file://${testDir}/remotes/"]`,
			"\tinsteadOf = https://github.com/",
			"[user]",
			"\tname = Sarah Collins",
			"\temail = sarah@example.com",
			"[init]",
			"\tdefaultBranch = main",
			"",
		].join("\n"),
	);
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(testDir, "gitconfig"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	vi.spyOn(process, "cwd").mockReturnValue(projectDir);
	git("init", "--quiet");
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(testDir, { recursive: true, force: true });
});

function git(...args: string[]): string {
	return execFileSync("git", args, { cwd: repoDir, encoding: "utf-8" }).trim();
}

/** Writes files under `base`: null removes one, and what isn't a string is JSON. */
async function write(base: string, files: Files): Promise<void> {
	for (const [path, content] of Object.entries(files)) {
		const full = join(base, path);
		if (content === null) {
			await rm(full, { recursive: true });
			continue;
		}
		await mkdir(dirname(full), { recursive: true });
		await writeFile(
			full,
			typeof content === "string" ? content : JSON.stringify(content),
		);
	}
}

/** Commits files to the repo's branch, tagging the commit. */
async function commit(files: Files, ...tags: string[]): Promise<void> {
	await write(repoDir, files);
	git("add", "--all");
	git("commit", "--quiet", "--allow-empty", "-m", "Change");
	for (const tag of tags) {
		git("tag", tag);
	}
}

/** laravel naming engineering, each released on its own, engineering twice. */
async function released(): Promise<void> {
	await commit(
		{
			"engineering/agntc.json": PACK,
			"engineering/skills/testing/SKILL.md": "testing v0.1",
		},
		"engineering/v0.1.0",
	);
	await commit(
		{
			"laravel/agntc.json": naming("engineering"),
			"laravel/skills/eloquent/SKILL.md": "eloquent",
			"engineering/skills/testing/SKILL.md": "testing v0.2",
		},
		"laravel/v0.3.0",
		"engineering/v0.2.0",
	);
	await commit({ "engineering/skills/testing/SKILL.md": "testing unreleased" });
}

function add(...args: string[]): Promise<MachineRun> {
	return runMachine(addCommand, args);
}

function items(run: MachineRun): AddItemJson[] {
	return run.document.items as AddItemJson[];
}

function item(run: MachineRun, key: string): AddItemJson | undefined {
	return items(run).find((each) => each.key === key);
}

async function manifest(root = projectDir): Promise<Manifest> {
	const raw = await readFile(join(root, ".agntc/manifest.json"), "utf-8").catch(
		() => "{}",
	);
	return JSON.parse(raw) as Manifest;
}

function installedFile(path: string): Promise<string> {
	return readFile(join(projectDir, ".claude", path), "utf-8");
}

function exists(path: string): Promise<boolean> {
	return access(join(projectDir, ".claude", path)).then(
		() => true,
		() => false,
	);
}

function clonedRefs(): (string | null)[] {
	return vi.mocked(cloneSource).mock.calls.map(([{ ref }]) => ref);
}

/** An add at a terminal, its menu answered with the options at `picks`. */
async function atTerminal(
	source: string,
	picks: number[] = [],
	options: AddOptions = {},
	scope: Scope = projectScope(projectDir),
): Promise<{ ui: TestUi; code: number }> {
	const ui = testUi();
	ui.multiselect.mockResolvedValue(picks);
	let code = 0;
	try {
		await runAdd(source, options, ui, scope);
	} catch (err) {
		if (!(err instanceof ExitSignal)) {
			throw err;
		}
		code = err.code;
	}
	return { ui, code };
}

describe("a pack naming a companion", () => {
	beforeEach(released);

	it("brings it as an entry of its own at its own latest release, nothing recording what brought it", async () => {
		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(0);
		const saved = await manifest();
		expect(Object.keys(saved)).toEqual([LARAVEL, ENGINEERING]);
		expect(saved[LARAVEL]).toMatchObject({
			ref: "laravel/v0.3.0",
			constraint: "^0.3.0",
		});
		expect(saved[ENGINEERING]).toEqual({
			ref: "engineering/v0.2.0",
			commit: git("rev-parse", "engineering/v0.2.0"),
			files: [".claude/skills/testing/"],
			type: "pack",
			cloneUrl: "https://github.com/owner/repo.git",
			installedAt: expect.any(String),
			constraint: "^0.2.0",
		});
		expect(await installedFile("skills/testing/SKILL.md")).toBe("testing v0.2");
	});

	it("reports it with its own version and the keys of what brought it, which a pick never carries", async () => {
		const run = await add(LARAVEL);

		expect(items(run)).toEqual([
			{
				key: LARAVEL,
				type: "pack",
				path: "laravel",
				status: "installed",
				files: [".claude/skills/eloquent/"],
			},
			{
				key: ENGINEERING,
				type: "pack",
				path: "engineering",
				status: "installed",
				ref: "engineering/v0.2.0",
				commit: git("rev-parse", "engineering/v0.2.0"),
				constraint: "^0.2.0",
				companionOf: [LARAVEL],
				files: [".claude/skills/testing/"],
			},
		]);
	});

	it("brings it for a pack ticked in the menu, counting picks alone there and both in the tally", async () => {
		const { ui, code } = await atTerminal("owner/repo", [1]);

		expect(code).toBe(0);
		expect(Object.keys(await manifest())).toEqual([LARAVEL, ENGINEERING]);
		expect(ui.rows()[0]).toMatchObject({
			detail: "1 of 2 installed",
			children: [
				{ name: "laravel", detail: "laravel/v0.3.0 ^0.3.0 · pack · 1 skill" },
				{
					name: "engineering",
					aside: "with laravel",
					detail: "engineering/v0.2.0 ^0.2.0 · pack · 1 skill",
				},
			],
		});
		expect(ui.close).toHaveBeenCalledWith({
			command: "add",
			counts: { installed: 2 },
		});
	});

	it("is only a pick where it's picked too, as --all takes it", async () => {
		const run = await add("owner/repo", "--all");

		expect(items(run).map(({ key }) => key)).toEqual([ENGINEERING, LARAVEL]);
		expect(run.stdout).not.toContain("companionOf");
	});

	it("comes with a folder bundled by --pack", async () => {
		await commit({
			"bundle/agntc.json": { with: ["engineering"] },
			"bundle/skills/one/SKILL.md": "",
			"bundle/skills/two/SKILL.md": "",
		});

		const run = await add("owner/repo/bundle", "--pack");

		expect(item(run, ENGINEERING)).toMatchObject({
			status: "installed",
			companionOf: ["owner/repo/bundle"],
		});
	});

	it("never comes with a skill taken from the pack", async () => {
		const run = await add(LARAVEL, "--skill", "eloquent");

		expect(run.exitCode).toBe(0);
		expect(Object.keys(await manifest())).toEqual(["owner/repo/eloquent"]);
	});

	it("never comes with a skill, even one whose folder holds a with", async () => {
		await commit({
			"tools/SKILL.md": "",
			"tools/agntc.json": { with: ["engineering"] },
		});

		const run = await add("owner/repo/tools");

		expect(run.exitCode).toBe(0);
		expect(Object.keys(await manifest())).toEqual(["owner/repo/tools"]);
	});

	it("is left out by --alone, with nothing read for it", async () => {
		const run = await add(LARAVEL, "--alone");

		expect(run.exitCode).toBe(0);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(clonedRefs()).toEqual(["laravel/v0.3.0"]);
	});

	it("brings none of its own", async () => {
		await commit(
			{
				"engineering/agntc.json": naming("design"),
				"design/agntc.json": PACK,
				"design/skills/paper/SKILL.md": "",
			},
			"engineering/v0.4.0",
		);

		await add(LARAVEL);

		expect(Object.keys(await manifest())).toEqual([LARAVEL, ENGINEERING]);
	});

	it("comes once for two packs naming it, naming both", async () => {
		await commit(
			{
				"react/agntc.json": naming("./engineering/"),
				"react/skills/hooks/SKILL.md": "",
			},
			"react/v1.0.0",
		);

		const { ui } = await atTerminal("owner/repo", [1, 2]);

		expect(Object.keys(await manifest())).toHaveLength(3);
		expect(ui.rows()[0]!.children![2]).toMatchObject({
			name: "engineering",
			aside: "with laravel and react",
		});
		expect(ui.report.mock.calls[0]![0]).toHaveProperty(
			"items",
			expect.arrayContaining([
				expect.objectContaining({
					key: ENGINEERING,
					companionOf: [LARAVEL, "owner/repo/react"],
				}),
			]),
		);
	});

	it("installs in the scope of the run, whatever another scope holds", async () => {
		const home = join(testDir, "home");
		await mkdir(home);
		await add(LARAVEL);

		await atTerminal(LARAVEL, [], {}, globalScope(home));

		expect(Object.keys(await manifest(home))).toEqual([LARAVEL, ENGINEERING]);
	});
});

describe("companions read at the version installed", () => {
	it("come from the release, though the default branch names none", async () => {
		await released();
		await commit({ "laravel/agntc.json": PACK });

		const byPath = await add(LARAVEL, "--overwrite");
		expect(item(byPath, ENGINEERING)?.status).toBe("installed");

		await rm(join(projectDir, ".agntc"), { recursive: true });
		await rm(join(projectDir, ".claude"), { recursive: true });
		await atTerminal("owner/repo", [1]);
		expect(Object.keys(await manifest())).toEqual([LARAVEL, ENGINEERING]);
	});

	it("don't come where only the default branch names one", async () => {
		await commit(
			{
				"laravel/agntc.json": PACK,
				"laravel/skills/eloquent/SKILL.md": "",
				"engineering/agntc.json": PACK,
				"engineering/skills/testing/SKILL.md": "",
			},
			"laravel/v0.1.0",
			"engineering/v0.1.0",
		);
		await commit({ "laravel/agntc.json": naming("engineering") });

		await atTerminal("owner/repo", [1]);

		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
	});
});

describe("a companion's version", () => {
	beforeEach(async () => {
		await released();
		git("checkout", "--quiet", "-b", "dev");
		await commit({
			"engineering/skills/testing/SKILL.md": "testing on dev",
			"laravel/skills/eloquent/SKILL.md": "eloquent on dev",
		});
		git("checkout", "--quiet", "main");
	});

	it.each([
		["a pinned tag", `${LARAVEL}@v0.3.0`, "laravel/v0.3.0"],
		["a constraint", `${LARAVEL}@^0.3`, "laravel/v0.3.0"],
		["a branch", `${LARAVEL}@dev`, "dev"],
		["a tree URL", "https://github.com/owner/repo/tree/main/laravel", "main"],
	])("is its latest release with its caret, the pack added at %s", async (_, source, ref) => {
		const run = await add(source);

		expect(run.exitCode).toBe(0);
		expect((await manifest())[LARAVEL]!.ref).toBe(ref);
		expect((await manifest())[ENGINEERING]).toMatchObject({
			ref: "engineering/v0.2.0",
			constraint: "^0.2.0",
		});
		expect(await installedFile("skills/testing/SKILL.md")).toBe("testing v0.2");
		expect(fetchRemoteTags).toHaveBeenCalledOnce();
		expect(clonedRefs()).toEqual([ref, "engineering/v0.2.0"]);
	});

	it("is the default branch's head where nothing is released, whatever branch the pack is added at", async () => {
		git("tag", "--delete", ...git("tag").split("\n"));

		await add(`${LARAVEL}@dev`);

		expect((await manifest())[LARAVEL]!.ref).toBe("dev");
		const saved = (await manifest())[ENGINEERING]!;
		expect(saved).toMatchObject({
			ref: null,
			commit: git("rev-parse", "main"),
		});
		expect(saved).not.toHaveProperty("constraint");
	});

	it("installs from the clone in hand at the same tag, with the caret the pinned pack hasn't", async () => {
		git("tag", "--delete", ...git("tag").split("\n"));
		git("tag", "v1.0.0");

		await add(`${LARAVEL}@v1.0.0`);

		expect(clonedRefs()).toEqual(["v1.0.0"]);
		expect((await manifest())[LARAVEL]).not.toHaveProperty("constraint");
		expect((await manifest())[ENGINEERING]).toMatchObject({
			ref: "v1.0.0",
			constraint: "^1.0.0",
		});
	});

	it("lists no tags for a tree URL whose pack names none", async () => {
		await add("https://github.com/owner/repo/tree/main/engineering");

		expect(fetchRemoteTags).not.toHaveBeenCalled();
		expect(clonedRefs()).toEqual(["main"]);
	});
});

describe("a companion already installed", () => {
	beforeEach(released);

	it("is left exactly as it is, an older pinned tag included, with nothing listed or cloned for it, and noted", async () => {
		await add(`${ENGINEERING}@v0.1.0`);
		const before = (await manifest())[ENGINEERING];
		await write(projectDir, {
			".claude/skills/testing/SKILL.md": "edited by hand",
		});
		vi.clearAllMocks();

		const run = await add("https://github.com/owner/repo/tree/main/laravel");

		expect(run.exitCode).toBe(0);
		expect((await manifest())[ENGINEERING]).toEqual(before);
		expect(await installedFile("skills/testing/SKILL.md")).toBe(
			"edited by hand",
		);
		expect(fetchRemoteTags).not.toHaveBeenCalled();
		expect(clonedRefs()).toEqual(["main"]);
		expect(items(run).map(({ key }) => key)).toEqual([LARAVEL]);
		expect(run.document.notes).toEqual([
			`${ENGINEERING}, a companion of ${LARAVEL}, is already installed`,
		]);
	});

	it("is a note on the source's row at a terminal, and no part of the tally", async () => {
		await add(ENGINEERING);

		const { ui, code } = await atTerminal(LARAVEL);

		expect(code).toBe(0);
		expect(ui.rows()[0]!.children).toEqual([
			{ name: "laravel", detail: "pack · 1 skill" },
			{
				name: "engineering",
				aside: "with laravel",
				detail: "already installed",
				status: "note",
			},
		]);
		expect(ui.close).toHaveBeenCalledWith({
			command: "add",
			counts: { installed: 1 },
		});
	});

	it.each([
		[
			"another repo",
			{ type: "pack", cloneUrl: "https://gitlab.com/owner/repo.git" },
			"https://gitlab.com/owner/repo.git, as a pack",
		],
		[
			"a skill",
			{
				type: "skill",
				cloneUrl: "https://github.com/owner/repo.git",
				sourceSubpath: "skills/engineering",
			},
			"skills/engineering, as a skill",
		],
	])("fails where its key holds %s, that entry and the pack aside", async (_, entry, from) => {
		const holder = {
			ref: null,
			commit: "a".repeat(40),
			installedAt: "2026-10-01T00:00:00.000Z",
			files: [".claude/skills/other/"],
			...entry,
		};
		await write(projectDir, {
			".agntc/manifest.json": { [ENGINEERING]: holder },
			".claude/skills/other/SKILL.md": "",
		});

		const run = await add(LARAVEL, "--overwrite");

		expect(run.exitCode).toBe(1);
		expect(clonedRefs()).toEqual(["laravel/v0.3.0"]);
		expect((await manifest())[ENGINEERING]).toEqual(holder);
		expect(item(run, LARAVEL)?.status).toBe("installed");
		expect(item(run, ENGINEERING)).toMatchObject({
			status: "failed",
			companionOf: [LARAVEL],
			reason: `${ENGINEERING} is already installed from ${from}; to replace it: npx agntc remove ${ENGINEERING}, then add again`,
		});
	});
});

describe("a companion that can't come", () => {
	beforeEach(released);

	it.each([
		[
			"nothing is at its path",
			"enginering",
			"there's no pack to install at enginering in the default branch",
		],
		[
			"its folder declares no pack",
			"plain",
			"there's no pack to install at plain in the default branch",
		],
		[
			"its pack is a folder deeper",
			"nested",
			"there's no pack to install at nested in the default branch",
		],
		[
			"its path leaves the source",
			"../other",
			"../other leads outside the source",
		],
		["its path is absolute", "/etc", "/etc leads outside the source"],
		["its path is empty", "", "an empty path names no pack"],
		["it's the pack itself", "vue/", "a pack can't be its own companion"],
		[
			"it's inside the pack",
			"vue/skills",
			"vue/skills is inside the pack that names it",
		],
	])("fails alone where %s, the pack installing", async (_, name, reason) => {
		await commit({
			"vue/agntc.json": naming(name),
			"vue/skills/pinia/SKILL.md": "",
			"plain/one/SKILL.md": "",
			"nested/inner/agntc.json": PACK,
			"nested/inner/skills/deep/SKILL.md": "",
		});

		const run = await add("owner/repo/vue");

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual(["owner/repo/vue"]);
		expect(items(run)).toEqual([
			expect.objectContaining({ key: "owner/repo/vue", status: "installed" }),
			expect.objectContaining({
				status: "failed",
				reason,
				companionOf: ["owner/repo/vue"],
			}),
		]);
	});

	it("fails where its latest release holds no pack, though the default branch does", async () => {
		git("tag", "design/v1.0.0");
		await commit(
			{
				"design/agntc.json": PACK,
				"design/skills/paper/SKILL.md": "",
				"laravel/agntc.json": naming("design"),
			},
			"laravel/v0.4.0",
		);

		const run = await add(LARAVEL);

		expect(item(run, "owner/repo/design")).toMatchObject({
			status: "failed",
			reason: "there's no pack to install at design in design/v1.0.0",
			ref: "design/v1.0.0",
			commit: git("rev-parse", "design/v1.0.0"),
			constraint: "^1.0.0",
		});
	});

	it("fails alone where its clone fails", async () => {
		vi.mocked(cloneSource).mockImplementation(async (parsed) => {
			if (parsed.ref === "engineering/v0.2.0") {
				throw new Error("git clone failed: the line dropped");
			}
			return actualClone(parsed);
		});

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(item(run, ENGINEERING)).toMatchObject({
			status: "failed",
			reason: "git clone failed: the line dropped",
			ref: "engineering/v0.2.0",
			commit: null,
		});
	});

	it.each([
		["a tree URL", "https://github.com/owner/repo/tree/main/laravel"],
		["a branch, whose own listing may fail", `${LARAVEL}@main`],
	])("fails alone where the tags can't be listed, never falling to HEAD, the pack added at %s", async (_, source) => {
		vi.mocked(fetchRemoteTags).mockRejectedValue(new Error("no route to host"));

		const run = await add(source);

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(item(run, ENGINEERING)).toMatchObject({
			status: "failed",
			reason: "no route to host",
			ref: null,
			commit: null,
		});
	});

	it("warns of a with that isn't a list of strings, the pack still a pack", async () => {
		await commit(
			{ "laravel/agntc.json": { ...PACK, with: "engineering" } },
			"laravel/v0.4.0",
		);

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(0);
		expect(items(run)).toEqual([
			expect.objectContaining({ key: LARAVEL, type: "pack" }),
		]);
		expect(run.document.warnings).toEqual([
			'Ignoring "with" in the agntc.json of laravel: it must be a list of paths',
		]);
	});
});

describe("a companion and what was asked for", () => {
	beforeEach(released);

	it("is dropped with no outcome where the pack naming it stops", async () => {
		await write(projectDir, { ".claude/skills/eloquent/SKILL.md": "mine" });

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(1);
		expect(items(run)).toEqual([
			expect.objectContaining({ key: LARAVEL, status: "skipped" }),
		]);
		expect(await manifest()).toEqual({});
	});

	it("names only the packs that go ahead, where another naming it stops", async () => {
		await commit(
			{
				"react/agntc.json": naming("engineering"),
				"react/skills/hooks/SKILL.md": "",
			},
			"react/v1.0.0",
		);
		await write(projectDir, { ".claude/skills/eloquent/SKILL.md": "mine" });
		const ui = testUi();
		ui.multiselect.mockResolvedValue([1, 2]);
		ui.select.mockResolvedValue("cancel");

		await runAdd("owner/repo", {}, ui, projectScope(projectDir)).catch(
			() => {},
		);

		expect(Object.keys(await manifest())).toEqual([
			"owner/repo/react",
			ENGINEERING,
		]);
		expect(ui.rows().at(-1)!.children).toContainEqual(
			expect.objectContaining({ name: "engineering", aside: "with react" }),
		);
	});

	it.each([
		[[]],
		[["--overwrite"]],
	])("fails alone where a pick claims one of its paths, given %j", async (flags) => {
		await commit(
			{ "laravel/skills/testing/SKILL.md": "laravel's testing" },
			"laravel/v0.4.0",
		);

		const run = await add(LARAVEL, ...flags);

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(await installedFile("skills/testing/SKILL.md")).toBe(
			"laravel's testing",
		);
		expect(items(run)).toEqual([
			expect.objectContaining({ key: LARAVEL, status: "installed" }),
			expect.objectContaining({
				key: ENGINEERING,
				status: "failed",
				reason:
					"laravel/skills/testing and engineering/skills/testing would both install to .claude/skills/testing",
			}),
		]);
	});

	it("fails alone where a skill picked from elsewhere takes its key", async () => {
		await commit({ "skills/engineering/SKILL.md": "a skill" });

		const { ui, code } = await atTerminal("owner/repo", [1, 2]);

		expect(code).toBe(1);
		expect((await manifest())[ENGINEERING]).toMatchObject({
			type: "skill",
			sourceSubpath: "skills/engineering",
		});
		expect(ui.rows()[0]!.children).toContainEqual({
			name: "engineering",
			aside: "with laravel",
			status: "failed",
			detail: `skills/engineering and engineering would share the key ${ENGINEERING}`,
		});
	});

	it("fails alone where a companion before it claims one of its paths", async () => {
		await commit(
			{
				"design/agntc.json": PACK,
				"design/skills/testing/SKILL.md": "",
				"laravel/agntc.json": naming("engineering", "design"),
			},
			"laravel/v0.4.0",
		);

		const run = await add(LARAVEL, "--overwrite");

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual([LARAVEL, ENGINEERING]);
		expect(item(run, "owner/repo/design")?.reason).toBe(
			"engineering/skills/testing and design/skills/testing would both install to .claude/skills/testing",
		);
	});

	it("takes the place of a skill moved to it from the pack's earlier install", async () => {
		await commit(
			{ "laravel/skills/shared/SKILL.md": "laravel's" },
			"laravel/v0.4.0",
		);
		await add(LARAVEL, "--alone");
		await commit(
			{
				"laravel/skills/shared": null,
				"engineering/skills/shared/SKILL.md": "engineering's",
			},
			"laravel/v0.5.0",
			"engineering/v0.5.0",
		);

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(0);
		expect((await manifest())[LARAVEL]!.files).toEqual([
			".claude/skills/eloquent/",
		]);
		expect(await installedFile("skills/shared/SKILL.md")).toBe("engineering's");
	});

	describe("where an earlier install of a pick stays", () => {
		beforeEach(async () => {
			await commit(
				{
					"react/agntc.json": PACK,
					"react/skills/shared/SKILL.md": "react's",
					"react/skills/hooks/SKILL.md": "",
				},
				"react/v1.0.0",
			);
			await add("owner/repo/react");
			await commit(
				{
					"react/skills/shared": null,
					"engineering/skills/shared/SKILL.md": "engineering's",
				},
				"engineering/v0.5.0",
			);
		});

		async function expectReactKept(run: MachineRun): Promise<void> {
			expect(run.exitCode).toBe(1);
			expect(item(run, "owner/repo/react")?.status).toBe("failed");
			expect(await installedFile("skills/shared/SKILL.md")).toBe("react's");
			expect((await manifest())["owner/repo/react"]!.ref).toBe("react/v1.0.0");
			expect((await manifest())[ENGINEERING]).toBeUndefined();
		}

		it("never clears its files, --overwrite included", async () => {
			await commit({
				"engineering/agntc.json": PACK,
				"react/agntc.json": PACK,
			});
			git("tag", "react/v2.0.0");
			vi.mocked(cloneSource).mockImplementation(async (parsed) => {
				if (parsed.ref === "react/v2.0.0") {
					throw new Error("git clone failed");
				}
				return actualClone(parsed);
			});
			const ui = testUi();
			ui.multiselect.mockResolvedValue([1, 2]);

			await runAdd(
				"owner/repo",
				{ overwrite: true },
				ui,
				projectScope(projectDir),
			).catch(() => {});

			expect(await installedFile("skills/shared/SKILL.md")).toBe("react's");
			expect(Object.keys(await manifest())).toEqual([
				"owner/repo/react",
				LARAVEL,
			]);
			expect(ui.rows()[0]!.children).toContainEqual({
				name: "engineering",
				aside: "with laravel",
				status: "failed",
				detail:
					"files in the way belong to owner/repo/react, which this run keeps: .claude/skills/shared/",
			});
		});

		it("writes nothing over files its removal failed on", async () => {
			await commit(
				{ "react/agntc.json": naming("engineering") },
				"react/v2.0.0",
			);
			const stuck = join(projectDir, ".claude/skills/shared");
			await chmod(stuck, 0o500);

			const run = await add("owner/repo/react").finally(() =>
				chmod(stuck, 0o700),
			);

			await expectReactKept(run);
			expect(item(run, ENGINEERING)?.reason).toContain(
				"files in the way belong to owner/repo/react",
			);
		});
	});

	it("fails alone where a pick's --overwrite removed it from its way", async () => {
		await add(ENGINEERING);
		await commit(
			{ "laravel/skills/testing/SKILL.md": "laravel's testing" },
			"laravel/v0.4.0",
		);

		const run = await add(LARAVEL, "--overwrite");

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(item(run, ENGINEERING)).toMatchObject({
			status: "failed",
			reason:
				"its files were in the way of what this run adds, and were removed",
		});
	});
});

describe("a companion checked as an add of its own", () => {
	beforeEach(released);

	it("stops for files in its way without a terminal, naming --overwrite, the pack installing", async () => {
		await write(projectDir, { ".claude/skills/testing/SKILL.md": "mine" });

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(1);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(await installedFile("skills/testing/SKILL.md")).toBe("mine");
		expect(item(run, ENGINEERING)).toMatchObject({
			status: "skipped",
			flags: ["--overwrite"],
		});
	});

	it("replaces files in its way with --overwrite", async () => {
		await write(projectDir, { ".claude/skills/testing/SKILL.md": "mine" });

		const run = await add(LARAVEL, "--overwrite");

		expect(run.exitCode).toBe(0);
		expect(await installedFile("skills/testing/SKILL.md")).toBe("testing v0.2");
	});

	it("takes over a loose skill of its own source", async () => {
		await add(ENGINEERING, "--skill", "testing");

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(0);
		expect(Object.keys(await manifest())).toEqual([LARAVEL, ENGINEERING]);
		expect(run.document.notes).toEqual([
			`${ENGINEERING} now includes testing, installed on its own before`,
		]);
	});

	it("fails for a link leading out of its clone, before anything is copied", async () => {
		await symlink(
			"/etc/hosts",
			join(repoDir, "engineering/skills/testing/out"),
		);
		await commit({}, "engineering/v0.6.0");

		const run = await add(LARAVEL);

		expect(run.exitCode).toBe(1);
		expect(item(run, ENGINEERING)?.reason).toContain(
			"points outside the clone",
		);
		expect(Object.keys(await manifest())).toEqual([LARAVEL]);
		expect(await exists("skills/testing")).toBe(false);
	});
});

describe("companions of a local source", () => {
	let local: string;

	beforeEach(async () => {
		local = join(testDir, "agentic-skills");
		await write(local, {
			"laravel/agntc.json": naming("engineering"),
			"laravel/skills/eloquent/SKILL.md": "",
			"engineering/agntc.json": PACK,
			"engineering/skills/testing/SKILL.md": "local testing",
		});
	});

	it("come from beside the pack in the folder added", async () => {
		const { ui, code } = await atTerminal(local, [1]);

		expect(code).toBe(0);
		expect((await manifest())[join(local, "engineering")]).toMatchObject({
			ref: null,
			commit: null,
			type: "pack",
			localRoot: local,
		});
		expect(await installedFile("skills/testing/SKILL.md")).toBe(
			"local testing",
		);
		expect(ui.rows()[0]!.children![1]).toEqual({
			name: "engineering",
			aside: "with laravel",
			detail: "pack · 1 skill",
		});
	});

	it("are noted, not failed, where the pack's own folder was added", async () => {
		const run = await add(join(local, "laravel"));

		expect(run.exitCode).toBe(0);
		expect(Object.keys(await manifest())).toEqual([join(local, "laravel")]);
		expect(run.document.notes).toEqual([
			"laravel names engineering to install with it, but only laravel's own folder was added, so nothing beside it could be reached",
		]);
		expect(cloneSource).not.toHaveBeenCalled();
		expect(fetchRemoteTags).not.toHaveBeenCalled();
	});

	it("aren't noted with --alone", async () => {
		const run = await add(join(local, "laravel"), "--alone");

		expect(run.document.notes).toEqual([]);
	});
});
