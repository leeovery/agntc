import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AddOptions, runAdd } from "../../src/commands/add.js";
import { ExitSignal } from "../../src/exit-signal.js";
import type { Manifest } from "../../src/manifest.js";
import { projectScope } from "../../src/scope.js";
import { TerminalUi } from "../../src/terminal/terminal-ui.js";
import { makeEntry } from "../helpers/factories.js";
import { KEY, Terminal } from "../terminal/prompts/terminal.js";

// Adds of a local source at the real terminal Ui, ended at a later question
// once an entry in the way has been removed.

const PACK = { type: "pack" };

let testDir: string;
let projectDir: string;
let source: string;

beforeEach(async () => {
	testDir = await realpath(await mkdtemp(join(tmpdir(), "agntc-interrupt-")));
	projectDir = join(testDir, "project");
	source = join(testDir, "source");
	await mkdir(projectDir, { recursive: true });
});

afterEach(async () => {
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

async function recorded(): Promise<Manifest> {
	const raw = await readFile(join(projectDir, ".agntc/manifest.json"), "utf-8");
	return JSON.parse(raw) as Manifest;
}

function onDisk(path: string): Promise<boolean> {
	return access(join(projectDir, path)).then(
		() => true,
		() => false,
	);
}

/** The keys of recorded entries with a file that isn't there. */
async function entriesMissingFiles(): Promise<string[]> {
	const missing: string[] = [];
	for (const [key, { files }] of Object.entries(await recorded())) {
		const there = await Promise.all(files.map(onDisk));
		if (there.includes(false)) {
			missing.push(key);
		}
	}
	return missing;
}

/** Installs a skill for each entry, by its key. */
async function holding(entries: Record<string, string>): Promise<void> {
	const manifest: Manifest = {};
	for (const [key, skill] of Object.entries(entries)) {
		manifest[key] = makeEntry({ files: [`.claude/skills/${skill}/`] });
		await write(projectDir, { [`.claude/skills/${skill}/SKILL.md`]: key });
	}
	await write(projectDir, { ".agntc/manifest.json": manifest });
}

type End = (term: Terminal) => unknown;

/**
 * How a run ends at its question. A key only cancels that question, as the
 * prompt reads it raw; a signal, as a closed window sends, exits from its
 * handler, so nothing after the question runs.
 */
const ENDINGS: [string, End][] = [
	["the ctrl-c key", (term) => term.press(KEY.ctrlC)],
	["esc", (term) => term.press(KEY.escape)],
	["SIGINT", (term) => term.host.emit("SIGINT")],
	["SIGTERM", (term) => term.host.emit("SIGTERM")],
	["SIGHUP", (term) => term.host.emit("SIGHUP")],
];

interface Run {
	options?: AddOptions;
	/** Keys pressed at the menu, where there is one. */
	menu?: string[];
	/** Words only the question after the removal shows. */
	next: string;
	end: End;
}

/** Runs an add, agrees to remove the first entry in the way, then ends it at the next question. */
async function endAfterRemoving({
	options = {},
	menu,
	next,
	end,
}: Run): Promise<void> {
	const term = new Terminal(100, 60);
	const ui = new TerminalUi({
		header: { command: "add", where: "~/project", version: "1.2.3" },
		input: term.input,
		output: term.output,
		env: {},
		host: term.host,
		clock: () => 0,
	});
	ui.begin();
	const shown = (words: string) =>
		vi.waitFor(async () => {
			expect((await term.lines()).join("\n")).toContain(words);
		});
	const running = runAdd(source, options, ui, projectScope(projectDir)).catch(
		(err: unknown) => {
			if (!(err instanceof ExitSignal)) {
				throw err;
			}
		},
	);
	if (menu !== undefined) {
		await shown("Select what to install");
		await term.press(...menu);
	}
	await shown("Remove it and continue");
	await term.press(KEY.enter);
	await shown(next);
	await end(term);
	// The host only records an exit, so a signalled run stays at its question.
	await Promise.race([
		running,
		vi.waitFor(() => expect(term.host.exit).toHaveBeenCalled()),
	]);
}

describe.each(
	ENDINGS,
)("an add ended by %s after it removed an entry in the way", (_, end) => {
	it("keeps no record of it, at the item's question about untracked files", async () => {
		await write(source, {
			"agntc.json": PACK,
			"skills/a/SKILL.md": "",
			"skills/b/SKILL.md": "",
		});
		await holding({ "other/a": "a", "other/kept": "kept" });
		await write(projectDir, { ".claude/skills/b/SKILL.md": "mine" });

		await endAfterRemoving({ next: "files agntc didn't install", end });

		expect(await onDisk(".claude/skills/a")).toBe(false);
		expect(Object.keys(await recorded())).toEqual(["other/kept"]);
	});

	it("keeps no record of it, at the item's question about another entry", async () => {
		await write(source, {
			"agntc.json": PACK,
			"skills/a/SKILL.md": "",
			"skills/b/SKILL.md": "",
		});
		await holding({ "other/a": "a", "other/b": "b" });

		await endAfterRemoving({ next: "other/b", end });

		expect(await onDisk(".claude/skills/a")).toBe(false);
		expect(Object.keys(await recorded())).toEqual(["other/b"]);
	});

	it("keeps no record of it, at a later item's question", async () => {
		await write(source, { "a/SKILL.md": "", "b/SKILL.md": "" });
		await holding({ "other/a": "a", "other/b": "b" });

		await endAfterRemoving({ options: { all: true }, next: "other/b", end });

		expect(await recorded()).not.toHaveProperty(["other/a"]);
		expect(await recorded()).toHaveProperty(["other/b"]);
		expect(await entriesMissingFiles()).toEqual([]);
	});

	it("keeps no record of it, at a companion's question", async () => {
		await write(source, {
			"laravel/agntc.json": { ...PACK, with: ["engineering"] },
			"laravel/skills/a/SKILL.md": "",
			"engineering/agntc.json": PACK,
			"engineering/skills/b/SKILL.md": "",
		});
		await holding({ "other/a": "a", "other/b": "b" });

		await endAfterRemoving({
			menu: [KEY.down, KEY.space, KEY.enter],
			next: "other/b",
			end,
		});

		expect(await recorded()).not.toHaveProperty(["other/a"]);
		expect(await recorded()).toHaveProperty(["other/b"]);
		expect(await entriesMissingFiles()).toEqual([]);
	});
});
