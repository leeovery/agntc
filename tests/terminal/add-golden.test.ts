import {
	chmod,
	cp,
	mkdir,
	mkdtemp,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: vi.fn(actual.homedir) };
});

vi.mock("../../src/git-clone.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/git-clone.js")>()),
	cloneSource: vi.fn(),
}));

vi.mock("../../src/git-utils.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/git-utils.js")>()),
	fetchRemoteTags: vi.fn(),
	fetchDefaultBranch: vi.fn(),
}));

vi.mock("../../src/copy-item.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/copy-item.js")>()),
	copyItem: vi.fn(),
}));

import { type AddOptions, runAdd } from "../../src/commands/add.js";
import { copyItem } from "../../src/copy-item.js";
import { ExitSignal } from "../../src/exit-signal.js";
import { cloneSource } from "../../src/git-clone.js";
import { fetchDefaultBranch, fetchRemoteTags } from "../../src/git-utils.js";
import { agntcCommand, projectScope } from "../../src/scope.js";
import { TerminalUi } from "../../src/terminal/terminal-ui.js";
import { KEY, Terminal } from "./prompts/terminal.js";

// Whole add runs drawn by the real terminal Ui into a headless xterm, 100
// columns, colour off, compared line for line, so the look can't drift.

const SHA = "c".repeat(40);
const PACK = { type: "pack" };
/** `left`, then `right` ending at the right margin. */
const atRight = (left: string, right: string) =>
	`${left}${" ".repeat(99 - left.length - right.length)}${right}`;
const HEADER = atRight(" ■ agntc add", "~/project · v1.2.3");
const QUESTION = atRight(
	" ? Select what to install",
	"↑↓ move   space pick   a all   ⏎ done   esc cancel",
);
const RULE = ` ${"─".repeat(98)}`;
const close = (tally: string) => ["", RULE, atRight(` ${tally}`, "2.4s")];

const actualCopyItem = await vi.importActual<
	typeof import("../../src/copy-item.js")
>("../../src/copy-item.js");

let testDir: string;
let projectDir: string;
let upstreamDir: string;

beforeEach(async () => {
	vi.clearAllMocks();
	testDir = await realpath(await mkdtemp(join(tmpdir(), "agntc-add-golden-")));
	projectDir = join(testDir, "project");
	upstreamDir = join(testDir, "upstream");
	await mkdir(projectDir, { recursive: true });
	await mkdir(upstreamDir, { recursive: true });
	vi.mocked(fetchRemoteTags).mockResolvedValue([]);
	vi.mocked(cloneSource).mockImplementation(async () => {
		const tempDir = await mkdtemp(join(testDir, "clone-"));
		await cp(upstreamDir, tempDir, { recursive: true });
		return { tempDir, commit: SHA };
	});
	vi.mocked(copyItem).mockImplementation(actualCopyItem.copyItem);
});

afterEach(async () => {
	vi.mocked(homedir).mockReset();
	await rm(testDir, { recursive: true, force: true });
});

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

async function upstream(files: Record<string, string | object>): Promise<void> {
	await write(upstreamDir, files);
}

interface Run {
	source?: string;
	options?: AddOptions;
	/** Keys pressed once the run asks its question. */
	answer?: string[];
	/** Keys pressed once the run asks a second question, as its words show. */
	later?: { asked: string; answer: string[] };
	columns?: number;
	rows?: number;
}

/** The terminal while the run asks its first question and its second, and once it has ended. */
async function session({
	source = "owner/repo",
	options = {},
	answer,
	later,
	columns = 100,
	rows = 60,
}: Run = {}): Promise<{
	asking: string[];
	askingLater: string[];
	ended: string[];
}> {
	const term = new Terminal(columns, rows);
	let asking: string[] = [];
	let askingLater: string[] = [];
	let now = 0;
	const ui = new TerminalUi({
		header: { command: "add", where: "~/project", version: "1.2.3" },
		input: term.input,
		output: term.output,
		env: {},
		host: term.host,
		clock: () => {
			const at = now;
			now = 2400;
			return at;
		},
	});
	ui.header();
	const running = runAdd(source, options, ui, projectScope(projectDir));
	if (answer !== undefined) {
		await vi.waitFor(() => {
			expect(term.output.text).toContain(" ? ");
		});
		asking = await term.lines();
		await term.press(...answer);
	}
	if (later !== undefined) {
		await vi.waitFor(() => {
			expect(term.output.text).toContain(later.asked);
		});
		askingLater = await term.lines();
		await term.press(...later.answer);
	}
	try {
		await running;
	} catch (err) {
		if (!(err instanceof ExitSignal)) {
			throw err;
		}
	} finally {
		ui.end();
	}
	return { asking, askingLater, ended: await term.lines() };
}

async function drawn(run: Run = {}): Promise<string[]> {
	return (await session(run)).ended;
}

const MENU_SOURCE = {
	"laravel/agntc.json": PACK,
	"laravel/skills/eloquent/SKILL.md": "",
	"laravel/skills/queues/SKILL.md": "",
	"nuxt/agntc.json": PACK,
	"nuxt/skills/nitro/SKILL.md": "",
	"nuxt/skills/shared/README.md": "",
	"git-hygiene/SKILL.md":
		"---\ndescription: Keep commits small and messages honest\n---\n",
	"release-notes/SKILL.md":
		"---\ndescription: Draft release notes from the changes since the last tag\n---\n",
};

describe("an add through the menu", () => {
	it("asks under the source's row, then hangs what installed beneath it", async () => {
		await upstream(MENU_SOURCE);
		vi.mocked(fetchRemoteTags).mockResolvedValue(["v0.2.5"]);

		const { asking, ended } = await session({
			answer: [KEY.space, KEY.down, KEY.down, KEY.space, KEY.enter],
		});

		expect(asking).toEqual([
			HEADER,
			"",
			" ✓ owner/repo           v0.2.5 ^0.2.5   2 packs · 2 skills",
			"",
			QUESTION,
			" ▌ ○ laravel         pack · 2 skills",
			"   ○ nuxt            pack · 1 skill, 1 folder",
			"   ○ git-hygiene     Keep commits small and messages honest",
			"   ○ release-notes   Draft release notes from the changes since the last tag",
			"",
			atRight("", "0 of 4 picked"),
		]);
		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ owner/repo           v0.2.5 ^0.2.5   2 of 4 installed",
			"   ├─ laravel                           pack · 2 skills",
			"   └─ git-hygiene                       skill",
			...close("2 installed"),
		]);
	});

	const TWINS = {
		"laravel/agntc.json": PACK,
		"laravel/skills/eloquent/SKILL.md": "",
		"laravel/skills/shared/notes.md": "",
		"laravel/agents/reviewer.md": "",
		"laravel/hooks/pre-commit.sh": "",
		"skills/frontend/testing/SKILL.md":
			"---\ndescription: Testing for the frontend\n---\n",
		"skills/backend/testing/SKILL.md":
			"---\ndescription: Testing for the backend\n---\n",
		"skills/go/SKILL.md":
			"---\ndescription: Idiomatic Go: errors, interfaces and tests\n---\n",
	};

	it("names each item by its folder, a pack counted in full as its installed row counts it, twins told apart by their folders leading the hint", async () => {
		await upstream(TWINS);

		const { asking, ended } = await session({
			answer: [KEY.space, KEY.down, KEY.down, KEY.space, KEY.enter],
		});

		expect(asking).toEqual([
			HEADER,
			"",
			" ✓ owner/repo     HEAD   1 pack · 3 skills",
			"",
			QUESTION,
			" ▌ ○ laravel   pack · 1 skill, 1 folder, 1 agent, 1 hook",
			"   ○ testing   skills/backend · Testing for the backend",
			"   ○ testing   skills/frontend · Testing for the frontend",
			"   ○ go        Idiomatic Go: errors, interfaces and tests",
			"",
			atRight("", "0 of 4 picked"),
		]);
		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ owner/repo     HEAD   2 of 4 installed",
			"   ├─ laravel            pack · 1 skill, 1 folder, 1 agent, 1 hook",
			"   └─ testing            skill",
			...close("2 installed"),
		]);
	});

	it.each([
		100, 80,
	])("lists the twins at %i columns with the detail column sized from the names alone", async (columns) => {
		await upstream(TWINS);

		const lines = await drawn({ options: { list: true }, columns });

		expect(lines.slice(2)).toEqual([
			" ✓ owner/repo   HEAD   1 pack · 3 skills",
			"   ├─ laravel          pack · 1 skill, 1 folder, 1 agent, 1 hook",
			"   ├─ testing          skills/backend · Testing for the backend",
			"   ├─ testing          skills/frontend · Testing for the frontend",
			"   └─ go               Idiomatic Go: errors, interfaces and tests",
		]);
	});

	it.each([
		80, 60, 40,
	])("keeps the twins apart at %i columns, their hints giving way first", async (columns) => {
		await upstream(TWINS);

		const { asking } = await session({ answer: [KEY.escape], columns });

		const twins = asking.filter((line) => line.includes("testing"));
		expect(twins).toHaveLength(2);
		expect(twins[0]).not.toBe(twins[1]);
		expect(
			twins.every(
				(line) => line.includes("backend") || line.includes("frontend"),
			),
		).toBe(true);
	});

	it("counts the skills an installed pack holds on one line while asking, naming each once it has installed", async () => {
		await upstream({
			"skills/api/SKILL.md": "",
			"skills/db/SKILL.md": "",
			"skills/ui/SKILL.md": "",
			"skills/jobs/SKILL.md": "",
			"skills/lint/SKILL.md": "",
		});
		const held = ["api", "db", "ui"].map((name) => `.claude/skills/${name}/`);
		await write(projectDir, {
			...Object.fromEntries(held.map((path) => [`${path}SKILL.md`, ""])),
			".agntc/manifest.json": {
				"owner/repo/p": {
					ref: null,
					commit: "old",
					installedAt: "2026-01-01T00:00:00.000Z",
					files: held,
					type: "pack",
					cloneUrl: "https://github.com/owner/repo.git",
				},
			},
		});

		const { asking, ended } = await session({
			answer: [KEY.space, KEY.enter],
		});

		expect(asking).toEqual([
			HEADER,
			"",
			" ✓ owner/repo      HEAD   5 skills",
			"   └─ · 3 skills          already installed as part of the pack owner/repo/p",
			"",
			QUESTION,
			" ▌ ○ jobs",
			"   ○ lint",
			"",
			atRight("", "0 of 2 picked"),
		]);
		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ owner/repo      HEAD   1 of 2 installed",
			"   ├─ jobs                skill",
			"   ├─ · api               already installed as part of the pack owner/repo/p",
			"   ├─ · db                already installed as part of the pack owner/repo/p",
			"   └─ · ui                already installed as part of the pack owner/repo/p",
		]);
	});

	it("leaves the source's row, unchanged, when nothing is picked", async () => {
		await upstream(MENU_SOURCE);

		expect(await drawn({ answer: [KEY.enter] })).toEqual([
			HEADER,
			"",
			" ○ owner/repo           HEAD   2 packs · 2 skills",
			"",
			" ○ Cancelled — nothing selected",
		]);
	});
});

describe("an add of one thing", () => {
	it("installs it without a menu, under the source's row, ending there", async () => {
		await upstream({
			"agntc.json": PACK,
			"skills/a/SKILL.md": "",
			"skills/b/SKILL.md": "",
			"agents/reviewer.md": "",
			"hooks/pre.sh": "",
		});

		expect(await drawn()).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   HEAD   1 pack",
			"   └─ repo             pack · 2 skills, 1 agent, 1 hook",
		]);
	});

	it("carries a skill's note under it when it's taken from its pack", async () => {
		await upstream({
			"p/agntc.json": PACK,
			"p/skills/a/SKILL.md": "",
			"p/skills/b/SKILL.md": "",
			"p/hooks/h.sh": "",
		});

		expect(await drawn({ options: { skill: ["a"] } })).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   HEAD   1 pack",
			"   └─ a                skill",
			"                       part of the pack p — installed on its own, without b and its hooks",
		]);
	});
});

describe("an add of a folder released on its own", () => {
	it("resolves over the folder's tags, its row showing the folder's tag as stored, too wide a meta for its column moving the detail down", async () => {
		await upstream(MENU_SOURCE);
		vi.mocked(fetchRemoteTags).mockResolvedValue([
			"v0.2.4",
			"v0.2.8",
			"laravel/v0.2.9",
			"laravel/v0.3.0-beta.1",
			"go/v0.3.0",
		]);

		expect(await drawn({ source: "owner/repo/laravel" })).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   laravel/v0.2.9 ^0.2.9",
			"                                    1 pack",
			"   └─ laravel                       pack · 2 skills",
		]);
	});
});

describe("an add over folders released on their own", () => {
	const HEAD_SHA = "a1b2c3d".padEnd(40, "0");
	const RELEASED = {
		"go/agntc.json": PACK,
		"go/skills/gin/SKILL.md": "",
		"go/skills/templ/SKILL.md": "",
		"laravel/agntc.json": PACK,
		"laravel/skills/eloquent/SKILL.md": "",
		"laravel/skills/queues/SKILL.md": "",
		"laravel/skills/pest/SKILL.md": "",
		"nuxt/agntc.json": PACK,
		"nuxt/skills/nitro/SKILL.md": "",
		"vue/agntc.json": PACK,
		"vue/skills/pinia/SKILL.md": "",
	};

	/** Clones the upstream at each ref, the default branch's at HEAD_SHA, changed by what `atRef` holds for that ref. */
	function cloneAtRefs(
		atRef: Record<string, (dir: string) => Promise<void>> = {},
	): void {
		vi.mocked(cloneSource).mockImplementation(async ({ ref }) => {
			const tempDir = await mkdtemp(join(testDir, "clone-"));
			await cp(upstreamDir, tempDir, { recursive: true });
			await atRef[ref ?? ""]?.(tempDir);
			return { tempDir, commit: ref === null ? HEAD_SHA : SHA };
		});
	}

	beforeEach(async () => {
		await upstream(RELEASED);
		vi.mocked(fetchRemoteTags).mockResolvedValue([
			"v0.2.8",
			"laravel/v0.2.9",
			"go/v0.3.0",
		]);
	});

	it("reads the menu at the default branch's head, each pick leading with its own version", async () => {
		cloneAtRefs();

		const { asking, ended } = await session({
			answer: [KEY.space, KEY.down, KEY.space, KEY.enter],
		});

		expect(asking.slice(0, 3)).toEqual([
			HEADER,
			"",
			" ✓ owner/repo     a1b2c3d   4 packs",
		]);
		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ owner/repo     a1b2c3d   2 of 4 installed",
			"   ├─ go                    go/v0.3.0 ^0.3.0 · pack · 2 skills",
			"   └─ laravel               laravel/v0.2.9 ^0.2.9 · pack · 3 skills",
			...close("2 installed"),
		]);
	});

	it("fails a pick missing from its tag, saying how to add it from the default branch, and installs the rest", async () => {
		cloneAtRefs({
			"go/v0.3.0": (dir) => rm(join(dir, "go"), { recursive: true }),
		});
		vi.mocked(fetchDefaultBranch).mockResolvedValue("main");

		expect(await drawn({ options: { all: true } })).toEqual([
			HEADER,
			"",
			" ✗ owner/repo     a1b2c3d   4 packs",
			"   ├─ ✗ go                  isn't at go in go/v0.3.0",
			"   ├─ ✓ laravel             laravel/v0.2.9 ^0.2.9 · pack · 3 skills",
			"   ├─ ✓ nuxt                v0.2.8 ^0.2.8 · pack · 1 skill",
			"   └─ ✓ vue                 v0.2.8 ^0.2.8 · pack · 1 skill",
			"",
			" Next",
			"   owner/repo/go — to add it from the default branch:",
			"     npx agntc add owner/repo/go@main",
			...close("3 installed  ·  1 failed"),
		]);
	});
});

describe("an add of a pack naming companions", () => {
	const HEAD_SHA = "a1b2c3d".padEnd(40, "0");
	const SOURCE = "acme/agentic-skills";

	beforeEach(async () => {
		await upstream({
			"laravel/agntc.json": { ...PACK, with: ["engineering"] },
			"laravel/skills/eloquent/SKILL.md": "",
			"laravel/skills/queues/SKILL.md": "",
			"react/agntc.json": { ...PACK, with: ["engineering"] },
			"react/skills/hooks/SKILL.md": "",
			"engineering/agntc.json": PACK,
			"engineering/skills/testing/SKILL.md": "",
			"engineering/skills/review/SKILL.md": "",
			"engineering/agents/reviewer.md": "",
		});
		vi.mocked(fetchRemoteTags).mockResolvedValue([
			"laravel/v0.3.1",
			"react/v0.2.0",
			"engineering/v0.4.0",
		]);
		vi.mocked(cloneSource).mockImplementation(async ({ ref }) => {
			const tempDir = await mkdtemp(join(testDir, "clone-"));
			await cp(upstreamDir, tempDir, { recursive: true });
			return { tempDir, commit: ref === null ? HEAD_SHA : SHA };
		});
	});

	it("hangs the companion after the pack added, its version its own and what brought it dim before it", async () => {
		expect(await drawn({ source: `${SOURCE}/laravel` })).toEqual([
			HEADER,
			"",
			" ✓ acme/agentic-skills   laravel/v0.3.1 ^0.3.1",
			"                                             1 pack",
			"   ├─ laravel                                pack · 2 skills",
			"   └─ engineering                            with laravel · engineering/v0.4.0 ^0.4.0 · pack ·",
			"                                             2 skills, 1 agent",
			...close("2 installed"),
		]);
	});

	it("counts picks alone on the source's row, and what installed in the tally", async () => {
		const { ended } = await session({
			source: SOURCE,
			answer: [KEY.down, KEY.space, KEY.down, KEY.space, KEY.enter],
		});

		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ acme/agentic-skills   a1b2c3d   2 of 3 installed",
			"   ├─ laravel                      laravel/v0.3.1 ^0.3.1 · pack · 2 skills",
			"   ├─ react                        react/v0.2.0 ^0.2.0 · pack · 1 skill",
			"   └─ engineering                  with laravel and react · engineering/v0.4.0 ^0.4.0 · pack ·",
			"                                   2 skills, 1 agent",
			...close("3 installed"),
		]);
	});

	it("says a companion is already installed, as a note", async () => {
		await drawn({ source: `${SOURCE}/engineering` });

		expect(await drawn({ source: `${SOURCE}/laravel` })).toEqual([
			HEADER,
			"",
			" ✓ acme/agentic-skills   laravel/v0.3.1 ^0.3.1",
			"                                             1 pack",
			"   ├─ laravel                                pack · 2 skills",
			"   └─ · engineering                          with laravel · already installed",
		]);
	});

	it("fails a companion alone, its remedy under Next", async () => {
		await write(projectDir, {
			".agntc/manifest.json": {
				[`${SOURCE}/engineering`]: {
					ref: null,
					commit: SHA,
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/other/"],
					type: "skill",
					cloneUrl: `https://github.com/${SOURCE}.git`,
					sourceSubpath: "skills/engineering",
				},
			},
		});

		expect(await drawn({ source: `${SOURCE}/laravel` })).toEqual([
			HEADER,
			"",
			" ✗ acme/agentic-skills   laravel/v0.3.1 ^0.3.1",
			"                                             1 pack",
			"   ├─ ✓ laravel                              pack · 2 skills",
			"   └─ ✗ engineering                          with laravel · already installed from",
			"                                             skills/engineering, as a skill",
			"",
			" Next",
			"   acme/agentic-skills/engineering — to replace it:",
			"     npx agntc remove acme/agentic-skills/engineering",
			"     then add again",
			...close("1 installed  ·  1 failed"),
		]);
	});

	it("notes the companions a pack added by its own local folder can't reach", async () => {
		vi.mocked(homedir).mockReturnValue(testDir);

		expect(await drawn({ source: join(upstreamDir, "laravel") })).toEqual([
			HEADER,
			"",
			" ✓ ~/upstream/laravel   local   1 pack",
			"   └─ laravel                   pack · 2 skills",
			" · laravel names engineering to install with it, but only laravel's own folder was added, so",
			"   nothing beside it could be reached",
		]);
	});
});

describe("an add with files in the way", () => {
	it("asks about another entry's under its row where the menu was, then says on the source's row whose went", async () => {
		await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/a/SKILL.md": "theirs",
			".agntc/manifest.json": {
				"other/repo": {
					ref: null,
					commit: "old",
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/a/"],
					type: "skill",
					cloneUrl: "https://github.com/other/repo.git",
				},
			},
		});

		const { askingLater, ended } = await session({
			answer: [KEY.space, KEY.enter],
			later: { asked: "How would you like to proceed", answer: [KEY.enter] },
		});

		expect(askingLater).toEqual([
			HEADER,
			"",
			" ! other/repo             its files are in the way",
			"   └─ .claude/skills/a/",
			"",
			atRight(
				" ? How would you like to proceed?",
				"↑↓ move   ⏎ choose   esc cancel",
			),
			" ▌ Remove it and continue",
			"   Cancel installation",
		]);
		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   HEAD   1 of 2 installed",
			"   └─ a                skill",
			"                       removed other/repo, whose files were in the way: a",
		]);
	});

	it("asks about files agntc didn't install under the item's row, twice, then says on the source's row which it replaced", async () => {
		await upstream({ "a/SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/a/SKILL.md": "mine",
		});

		const { asking, askingLater, ended } = await session({
			answer: [KEY.enter],
			later: { asked: "Are you sure", answer: ["y"] },
		});

		const asked = [
			HEADER,
			"",
			" ! owner/repo/a           files agntc didn't install are in its way",
			"   └─ .claude/skills/a/",
			"",
		];
		expect(asking).toEqual([
			...asked,
			atRight(
				" ? How would you like to proceed?",
				"↑↓ move   ⏎ choose   esc cancel",
			),
			" ▌ Overwrite all — replace these files",
			"   Cancel this install",
		]);
		expect(askingLater).toEqual([
			...asked,
			" ? Are you sure? These files will be permanently replaced.   [Yes]  No",
		]);
		expect(ended).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   HEAD   1 skill",
			"   └─ a                skill",
			"                       replaced files agntc didn't install: a",
		]);
	});

	it("names a local entry in the way by its folder from home, on the question's row and once it's gone", async () => {
		vi.mocked(homedir).mockReturnValue(testDir);
		const kit = join(testDir, "src", "kit", "a");
		await upstream({ "a/SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/a/SKILL.md": "theirs",
			".agntc/manifest.json": {
				[kit]: {
					ref: null,
					commit: null,
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/a/"],
					type: "skill",
					cloneUrl: null,
					localRoot: kit,
				},
			},
		});

		const { asking, ended } = await session({ answer: [KEY.enter] });

		expect(asking.slice(2, 4)).toEqual([
			" ! ~/src/kit/a            local   its files are in the way",
			"   └─ .claude/skills/a/",
		]);
		expect(ended.slice(2)).toEqual([
			" ✓ owner/repo   HEAD   1 skill",
			"   └─ a                skill",
			"                       removed ~/src/kit/a, whose files were in the way: a",
		]);
	});

	it.each([
		[
			100,
			6,
			[
				HEADER,
				"",
				" ! ~/src/a-kit-with-a-long-enough-name/a   local   its files are in the way",
			],
		],
		[
			40,
			8,
			[
				" ■ agntc add",
				"",
				" ! …src/a-kit-with-a-long-enough-name/a",
				"   └─ … 1 more folder",
			],
		],
	])("keeps naming the entry in the way above its question at %i columns and %i rows", async (columns, rows, fitted) => {
		vi.mocked(homedir).mockReturnValue(testDir);
		const kit = join(testDir, "src", "a-kit-with-a-long-enough-name", "a");
		await upstream({ "a/SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/a/SKILL.md": "theirs",
			".agntc/manifest.json": {
				[kit]: {
					ref: null,
					commit: null,
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/a/"],
					type: "skill",
					cloneUrl: null,
					localRoot: kit,
				},
			},
		});

		const { asking } = await session({
			answer: [KEY.down, KEY.enter],
			columns,
			rows,
		});

		expect(asking.slice(0, fitted.length + 1)).toEqual([...fitted, ""]);
		expect(
			asking.slice(fitted.length + 1).map((line) => line.trimEnd()),
		).toEqual([
			expect.stringMatching(/^ \? How would you like to proceed\?/),
			" ▌ Remove it and continue",
			"   Cancel installation",
		]);
	});

	it("skips the item on a no, its row saying whose files are in the way, and which", async () => {
		await upstream({ "a/SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/a/SKILL.md": "theirs",
			".agntc/manifest.json": {
				"other/repo": {
					ref: null,
					commit: "old",
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/a/"],
					type: "skill",
					cloneUrl: "https://github.com/other/repo.git",
				},
			},
		});

		expect(await drawn({ answer: [KEY.down, KEY.enter] })).toEqual([
			HEADER,
			"",
			" ! owner/repo   HEAD   1 skill",
			"   └─ a                files in the way belong to other/repo: .claude/skills/a/",
		]);
	});
});

describe("an add --list", () => {
	it("hangs everything the source holds under its row, installing nothing", async () => {
		await upstream(MENU_SOURCE);

		expect(
			await drawn({ source: "owner/repo@v1.0.0", options: { list: true } }),
		).toEqual([
			HEADER,
			"",
			" ✓ owner/repo         v1.0.0   2 packs · 2 skills",
			"   ├─ laravel                  pack · 2 skills",
			"   ├─ nuxt                     pack · 1 skill, 1 folder",
			"   ├─ git-hygiene              Keep commits small and messages honest",
			"   └─ release-notes            Draft release notes from the changes since the last tag",
		]);
	});
});

describe("an add with a stray", () => {
	it("puts the --pack line that would install its agents under Next", async () => {
		await upstream({ "tools/agents/a.md": "", "lint/SKILL.md": "" });

		expect(await drawn()).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   HEAD   1 skill",
			"   └─ lint             skill",
			"",
			" Next",
			"   tools — has agents/ that won't be installed. To install them as a pack:",
			"     npx agntc add owner/repo/tools --pack",
			...close("1 installed"),
		]);
	});

	it("ends a --list on Next, with no rule or tally, as it installs nothing", async () => {
		await upstream({ "tools/agents/a.md": "", "lint/SKILL.md": "" });

		expect(await drawn({ options: { list: true } })).toEqual([
			HEADER,
			"",
			" ✓ owner/repo   HEAD   1 skill",
			"   └─ lint",
			"",
			" Next",
			"   tools — has agents/ that won't be installed. To install them as a pack:",
			"     npx agntc add owner/repo/tools --pack",
		]);
	});
});

describe("an add refused", () => {
	it("draws the source's row, then what was queued, then the refusal", async () => {
		await upstream({ "agents/a.md": "" });

		expect(await drawn({ source: "owner/repo@v1.0.0" })).toEqual([
			HEADER,
			"",
			" ○ owner/repo   v1.0.0   no skills or packs",
			"",
			" Next",
			"   repo — has agents/ that won't be installed. To install them as a pack:",
			"     npx agntc add owner/repo@v1.0.0 --pack",
			"",
			" ✗ owner/repo: no skills or packs were found",
		]);
	});

	it("names the path it started at when nothing is found there", async () => {
		await upstream({ "tools/agents/a.md": "", "lint/SKILL.md": "" });

		expect(await drawn({ source: "owner/repo/tools" })).toEqual([
			HEADER,
			"",
			" ○ owner/repo/tools   HEAD   no skills or packs",
			"",
			" Next",
			"   tools — has agents/ that won't be installed. To install them as a pack:",
			"     npx agntc add owner/repo/tools --pack",
			"",
			" ✗ owner/repo: no skills or packs were found",
		]);
	});

	it("keeps the source's row, unchanged, over a pick it refuses", async () => {
		await upstream({ "x/foo/SKILL.md": "", "y/foo/SKILL.md": "" });

		expect(
			await drawn({ answer: [KEY.space, KEY.down, KEY.space, KEY.enter] }),
		).toEqual([
			HEADER,
			"",
			" ○ owner/repo   HEAD   2 skills",
			"",
			" ✗ owner/repo: x/foo and y/foo would both install to .claude/skills/foo — choose one",
		]);
	});

	it("fails the source's row once the copy has begun, as files may be on disk", async () => {
		await upstream({ "a/SKILL.md": "" });
		const agntc = join(projectDir, ".agntc");
		await mkdir(agntc, { recursive: true });
		vi.mocked(copyItem).mockImplementationOnce(async (...args) => {
			await chmod(agntc, 0o500);
			return actualCopyItem.copyItem(...args);
		});

		try {
			const ended = await drawn();

			expect(ended.slice(0, 4)).toEqual([
				HEADER,
				"",
				" ✗ owner/repo   HEAD   1 skill",
				"",
			]);
			expect(ended[4]).toMatch(/^ ✗ EACCES/);
		} finally {
			await chmod(agntc, 0o700);
		}
	});

	it("fails on a clone that fails, leaving nothing of its progress", async () => {
		vi.mocked(cloneSource).mockRejectedValue(
			new Error(
				"git clone failed after 3 attempts: fatal: repository 'https://github.com/owner/repo.git/' not found",
			),
		);

		expect(await drawn()).toEqual([
			HEADER,
			"",
			" ✗ git clone failed after 3 attempts: fatal: repository 'https://github.com/owner/repo.git/' not",
			"   found",
		]);
	});
});

describe("an add with an item that fails", () => {
	it("marks each item by how it ended, and closes on the tally", async () => {
		await upstream({ "a/SKILL.md": "", "b/SKILL.md": "" });
		vi.mocked(copyItem).mockImplementation(async (item, source, root) => {
			if (item.kind === "skill" && item.skill.name === "a") {
				throw new Error("disk full");
			}
			return actualCopyItem.copyItem(item, source, root);
		});

		expect(await drawn({ options: { all: true } })).toEqual([
			HEADER,
			"",
			" ✗ owner/repo   HEAD   2 skills",
			"   ├─ ✗ a              disk full",
			"   └─ ✓ b              skill",
			...close("1 installed  ·  1 failed"),
		]);
	});

	it("puts the remedy for a key another entry holds under Next", async () => {
		await upstream({ "skills/foo/SKILL.md": "", "tools/SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/bar/SKILL.md": "",
			".agntc/manifest.json": {
				"owner/repo/foo": {
					ref: null,
					commit: "old",
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/bar/"],
					type: "pack",
					cloneUrl: "https://github.com/owner/repo.git",
				},
			},
		});

		expect(await drawn({ options: { all: true } })).toEqual([
			HEADER,
			"",
			" ✗ owner/repo   HEAD   2 skills",
			"   ├─ ✗ foo            already installed from foo, as a pack",
			"   └─ ✓ tools          skill",
			"",
			" Next",
			"   owner/repo/foo — to replace it:",
			"     npx agntc remove owner/repo/foo",
			"     then add again",
			...close("1 installed  ·  1 failed"),
		]);
	});

	it("names a local key another entry holds under Next by its folder from home, its command whole", async () => {
		vi.mocked(homedir).mockReturnValue(testDir);
		const kit = join(testDir, "src", "kit");
		await write(kit, { "SKILL.md": "" });
		await write(projectDir, {
			".claude/skills/other/SKILL.md": "",
			".agntc/manifest.json": {
				[kit]: {
					ref: null,
					commit: null,
					installedAt: "2026-01-01T00:00:00.000Z",
					files: [".claude/skills/other/"],
					type: "pack",
					cloneUrl: null,
					localRoot: kit,
				},
			},
		});

		// A screen wider than the 100 columns agntc lays out to, so the
		// command, as long as the temp folder makes it, is seen whole.
		const ended = await drawn({ source: kit, columns: 400 });
		expect(ended.slice(ended.indexOf(" Next"), -3)).toEqual([
			" Next",
			"   ~/src/kit — to replace it:",
			`     ${agntcCommand("project", "remove", [kit])}`,
			"     then add again",
		]);
	});
});
