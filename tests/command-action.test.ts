import { homedir } from "node:os";
import { Argument, Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CommandIo,
	commandAction,
	globalOption,
	jsonOption,
	parseCommandLine,
	processIo,
	resolveMode,
	resolveScope,
} from "../src/command-action.js";
import { addCommand } from "../src/commands/add.js";
import { initCommand } from "../src/commands/init.js";
import { listCommand } from "../src/commands/list.js";
import { removeCommand } from "../src/commands/remove.js";
import { updateCommand } from "../src/commands/update.js";
import { ExitSignal } from "../src/exit-signal.js";
import {
	gitCallEnvironment,
	setGitEnvironment,
} from "../src/git-environment.js";
import type { Scope } from "../src/scope.js";
import { TerminalUi } from "../src/terminal/terminal-ui.js";
import type { Ui } from "../src/ui.js";
import {
	CaptureStdout,
	FakeHost,
	FakeStdin,
} from "./terminal/prompts/terminal.js";

const BANNER_TAGLINE = "agent skills installer";

afterEach(() => {
	setGitEnvironment(undefined);
});

describe("resolveMode", () => {
	it.each([
		[{ json: false, stdinIsTTY: true, stdoutIsTTY: true }, "interactive"],
		[{ json: true, stdinIsTTY: true, stdoutIsTTY: true }, "machine"],
		[{ json: false, stdinIsTTY: false, stdoutIsTTY: true }, "machine"],
		[{ json: false, stdinIsTTY: true, stdoutIsTTY: false }, "machine"],
		[{ json: false, stdinIsTTY: false, stdoutIsTTY: false }, "machine"],
		[{ json: true, stdinIsTTY: false, stdoutIsTTY: false }, "machine"],
	])("resolves %o to %s", (input, mode) => {
		expect(resolveMode(input)).toBe(mode);
	});
});

describe("resolveScope", () => {
	const io = { cwd: () => "/work/project", homedir: () => "/home/lee" };

	it("roots a project install at the working directory", () => {
		expect(resolveScope(false, io)).toEqual({
			name: "project",
			root: "/work/project",
		});
	});

	it("roots a global install at the home directory", () => {
		expect(resolveScope(true, io)).toEqual({
			name: "global",
			root: "/home/lee",
		});
	});
});

describe("processIo", () => {
	it("reads the working and home directories from the process", () => {
		expect(processIo.cwd()).toBe(process.cwd());
		expect(processIo.homedir()).toBe(homedir());
	});
});

const CWD = "/work/project";
const HOME = "/home/lee";

interface FakeIo extends CommandIo {
	written: string[];
	exits: number[];
	/** What a terminal run drew, colour off. */
	screen: CaptureStdout;
	/** The process a terminal run's signals come from. */
	host: FakeHost;
}

/** What a machine run's git calls get, standing in for the one read from the process. */
const MACHINE_GIT = { GIT_TERMINAL_PROMPT: "0" };

function fakeIo(terminal: boolean, cwd = CWD): FakeIo {
	const screen = new CaptureStdout();
	const host = new FakeHost();
	const io: FakeIo = {
		written: [],
		exits: [],
		screen,
		host,
		stdinIsTTY: () => terminal,
		stdoutIsTTY: () => terminal,
		cwd: () => cwd,
		homedir: () => HOME,
		write: async (text) => {
			io.written.push(text);
		},
		exit: (code) => {
			io.exits.push(code);
		},
		signals: host,
		terminalUi: (header) =>
			new TerminalUi({
				header,
				input: new FakeStdin(),
				output: screen,
				env: {},
				host,
			}),
		machineGitEnvironment: async () => MACHINE_GIT,
	};
	return io;
}

/** ` ■ agntc add`, and `where` at the right margin of 80 columns. */
function headerLine(where: string): string {
	const left = " ■ agntc add";
	return `${left}${" ".repeat(79 - left.length - where.length)}${where}`;
}

/** The one document a machine run wrote, failing unless it wrote exactly one. */
function documentOf(io: FakeIo): Record<string, unknown> {
	expect(io.written).toHaveLength(1);
	const [written = ""] = io.written;
	expect(written).not.toContain(BANNER_TAGLINE);
	return JSON.parse(written);
}

/** Runs `run` as a command's action, the way commander would. */
async function act(
	run: (ui: Ui, scope: Scope, name: string) => Promise<void>,
	io: FakeIo,
	args: string[] = [],
): Promise<void> {
	const command = new Command("probe")
		.argument("[name]")
		.addOption(globalOption())
		.addOption(jsonOption())
		.action(commandAction("add", run, io));
	await command.parseAsync(args, { from: "user" });
}

describe("commandAction", () => {
	describe("at a terminal", () => {
		it("opens with the header, not the banner, and runs with a terminal ui", async () => {
			const io = fakeIo(true);
			const run = vi.fn(async (_ui: Ui, _scope: Scope, _name: string) => {});

			await act(run, io, ["skill-a"]);

			expect(io.screen.text).toBe(`${headerLine(CWD)}\n\n`);
			expect(io.written).toEqual([]);
			expect(run).toHaveBeenCalledWith(
				expect.any(TerminalUi),
				{ name: "project", root: CWD },
				"skill-a",
				{},
				expect.any(Command),
			);
			expect(io.exits).toEqual([]);
		});

		it("runs git with the process's environment alone, whatever ran before", async () => {
			setGitEnvironment(MACHINE_GIT);
			let gitEnv: unknown = "unread";

			await act(async () => {
				gitEnv = gitCallEnvironment();
			}, fakeIo(true));

			expect(gitEnv).toBeUndefined();
		});

		it("names a project under the home folder from ~", async () => {
			const io = fakeIo(true, `${HOME}/Code/project`);

			await act(async () => {}, io);

			expect(io.screen.text).toBe(`${headerLine("~/Code/project")}\n\n`);
		});

		it("names the global scope as global", async () => {
			const io = fakeIo(true);

			await act(async () => {}, io, ["-g"]);

			expect(io.screen.text).toBe(`${headerLine("global")}\n\n`);
		});

		it("draws one header however often the command opens it", async () => {
			const io = fakeIo(true);

			await act(async (ui) => {
				ui.header();
				ui.header();
			}, io);

			expect(io.screen.text).toBe(`${headerLine(CWD)}\n\n`);
		});

		it("clears what still spins when the command ends, however it ends", async () => {
			for (const ending of [
				async () => {},
				async () => {
					throw new ExitSignal(1);
				},
			]) {
				const io = fakeIo(true);

				await act(async (ui) => {
					ui.block([]).task({ text: "Cloning repository..." });
					ui.note("held under the spinner");
					await ending();
				}, io);

				expect(io.screen.text.endsWith(" · held under the spinner\n")).toBe(
					true,
				);
				expect(io.screen.text).toContain("\r\x1b[2K\x1b[?25h");
			}
		});

		it("exits with an ExitSignal's code, 0 included", async () => {
			for (const code of [0, 1]) {
				const io = fakeIo(true);

				await act(async () => {
					throw new ExitSignal(code);
				}, io);

				expect(io.exits).toEqual([code]);
			}
		});

		it("lets any other error through", async () => {
			const io = fakeIo(true);

			await expect(
				act(async () => {
					throw new Error("unexpected");
				}, io),
			).rejects.toThrow("unexpected");
		});

		it("owns the process's signals while the command runs, however it ends", async () => {
			const events = ["exit", "SIGINT", "SIGTERM", "SIGTSTP"] as const;
			for (const ending of [
				async () => {},
				async () => {
					throw new ExitSignal(1);
				},
				async () => {
					throw new Error("unexpected");
				},
			]) {
				const io = fakeIo(true);
				const listening = () =>
					events.map((event) => io.host.listenerCount(event));
				let during: number[] = [];

				await act(async () => {
					during = listening();
					await ending();
				}, io).catch(() => {});

				expect(during).toEqual([1, 1, 1, 1]);
				expect(listening()).toEqual([0, 0, 0, 0]);
			}
		});

		it("prints the Next items queued before a SIGINT, then ○ Cancelled, and exits 130", async () => {
			const io = fakeIo(true);

			await act(async (ui) => {
				ui.next({ subject: "laravel", remedy: { lead: "Then:", steps: [] } });
				ui.block([]).task({ text: "Cloning repository..." });
				io.host.emit("SIGINT");
			}, io);

			expect(io.host.exit).toHaveBeenCalledExactlyOnceWith(130);
			expect(io.screen.text).toMatch(
				/ Next\n {3}laravel — then:\n\n ○ Cancelled\n$/,
			);
		});
	});

	describe("in machine mode", () => {
		const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
		const listening = (host: FakeHost) =>
			SIGNALS.map((signal) => host.listenerCount(signal));

		it("listens for SIGINT, SIGTERM and SIGHUP for the run's length, and no longer", async () => {
			const io = fakeIo(false);
			let during: number[] = [];

			await act(async () => {
				during = listening(io.host);
			}, io);

			expect(during).toEqual([1, 1, 1]);
			expect(listening(io.host)).toEqual([0, 0, 0]);
		});

		it("stops listening when the run fails", async () => {
			const io = fakeIo(false);

			await act(async () => {
				throw new ExitSignal(1);
			}, io);

			expect(listening(io.host)).toEqual([0, 0, 0]);
		});

		it.each([
			["SIGINT", 130],
			["SIGTERM", 143],
			["SIGHUP", 129],
		] as const)("exits through the process's exit on a %s, with %i, so its exit hooks run", async (signal, code) => {
			const io = fakeIo(false);

			await act(async () => {
				io.host.emit(signal);
			}, io);

			expect(io.exits[0]).toBe(code);
		});

		it("listens on the process itself", () => {
			expect(processIo.signals).toBe(process);
		});

		it("is chosen by --json even at a terminal", async () => {
			const io = fakeIo(true);
			let mode: string | undefined;

			await act(
				async (ui) => {
					mode = ui.mode;
				},
				io,
				["--json"],
			);

			expect(mode).toBe("machine");
		});

		it("is chosen when there's no terminal", async () => {
			const io = fakeIo(false);
			let mode: string | undefined;

			await act(async (ui) => {
				mode = ui.mode;
			}, io);

			expect(mode).toBe("machine");
		});

		it("turns a failure to build git's environment into the error document", async () => {
			const io = fakeIo(false);
			io.machineGitEnvironment = async () => {
				throw new Error("no git");
			};
			const run = vi.fn(async () => {});

			await act(run, io);

			expect(documentOf(io)).toMatchObject({
				ok: false,
				error: { message: "no git" },
			});
			expect(run).not.toHaveBeenCalled();
			expect(io.exits).toEqual([1]);
		});

		it("runs git with the machine environment over the process's", async () => {
			let gitEnv: NodeJS.ProcessEnv | undefined;

			await act(async () => {
				gitEnv = gitCallEnvironment();
			}, fakeIo(false));

			expect(gitEnv).toEqual({ ...process.env, ...MACHINE_GIT });
		});

		it("writes exactly one JSON document, with no banner, and doesn't exit on success", async () => {
			const io = fakeIo(false);

			await act(async (ui) => {
				ui.warn("careful");
				ui.report({ items: ["x"] });
			}, io);

			expect(documentOf(io)).toEqual({
				ok: true,
				command: "add",
				scope: "project",
				items: ["x"],
				warnings: ["careful"],
				notes: [],
			});
			expect(io.exits).toEqual([]);
		});

		it("writes the document before exiting with the signalled code", async () => {
			const io = fakeIo(false);

			await act(async (ui) => {
				ui.report({ items: ["x"] });
				throw new ExitSignal(1);
			}, io);

			expect(documentOf(io)).toMatchObject({
				ok: false,
				items: ["x"],
			});
			expect(io.exits).toEqual([1]);
		});

		it("turns a refusal into the error document", async () => {
			const io = fakeIo(false);

			await act(async (ui) => {
				ui.fail("pick one", { flags: ["--all"] });
			}, io);

			expect(documentOf(io)).toEqual({
				ok: false,
				command: "add",
				scope: "project",
				error: { message: "pick one", flags: ["--all"] },
				warnings: [],
				notes: [],
			});
			expect(io.exits).toEqual([1]);
		});

		it("turns an error nothing caught into the error document and exit code 1", async () => {
			const io = fakeIo(false);

			await act(async () => {
				throw new Error("disk on fire");
			}, io);

			expect(documentOf(io)).toMatchObject({
				ok: false,
				error: { message: "disk on fire" },
			});
			expect(io.exits).toEqual([1]);
		});
	});

	describe("with -g", () => {
		it("runs the command in the global scope, rooted at the home directory", async () => {
			for (const flag of ["-g", "--global"]) {
				let scope: Scope | undefined;

				await act(
					async (_ui, given) => {
						scope = given;
					},
					fakeIo(true),
					[flag],
				);

				expect(scope).toEqual({ name: "global", root: HOME });
			}
		});

		it("says so in the machine document, as it says project without", async () => {
			const global = fakeIo(false);
			const project = fakeIo(false);

			await act(async () => {}, global, ["-g"]);
			await act(async () => {}, project);

			expect(documentOf(global).scope).toBe("global");
			expect(documentOf(project).scope).toBe("project");
		});

		it("names no scope for a command that takes no -g", async () => {
			const io = fakeIo(false);
			const command = new Command("probe")
				.addOption(jsonOption())
				.action(commandAction("init", async () => {}, io));

			await command.parseAsync([], { from: "user" });

			expect(documentOf(io)).not.toHaveProperty("scope");
		});

		it("says so in the document of a command that failed", async () => {
			const io = fakeIo(false);

			await act(
				async (ui) => {
					ui.fail("nope");
				},
				io,
				["-g"],
			);

			expect(documentOf(io)).toMatchObject({ ok: false, scope: "global" });
		});
	});
});

/** What commander wrote while parsing a program. */
interface Written {
	out: string;
	err: string;
}

/**
 * A program shaped as agntc's: no action of its own, commands added with
 * `addCommand`, help after an error on the program alone, and exits thrown
 * rather than taken, so a terminal parse ends in the test too.
 */
function probeProgram(written: Written): Command {
	const output = {
		writeOut: (text: string) => {
			written.out += text;
		},
		writeErr: (text: string) => {
			written.err += text;
		},
	};
	const add = new Command("add")
		.argument("<source>")
		.addOption(jsonOption())
		.configureOutput(output)
		.exitOverride()
		.action(() => {});
	const init = new Command("init")
		.addArgument(new Argument("[type]").choices(["skill", "pack"]))
		.addOption(jsonOption())
		.configureOutput(output)
		.exitOverride()
		.action(() => {});
	const program = new Command("agntc")
		.version("1.2.3")
		.configureOutput(output)
		.exitOverride()
		.addCommand(add)
		.addCommand(init)
		.showHelpAfterError(true);
	return program;
}

async function parse(
	args: string[],
	terminal: boolean,
): Promise<{ io: FakeIo; written: Written }> {
	const io = fakeIo(terminal);
	const written = { out: "", err: "" };
	await parseCommandLine(probeProgram(written), ["node", "agntc", ...args], io);
	return { io, written };
}

describe("parseCommandLine", () => {
	describe("in machine mode", () => {
		it.each([
			[["add", "--json"], "add", "missing required argument 'source'"],
			[["add", "x", "--bogus", "--json"], "add", "unknown option '--bogus'"],
			[
				["init", "widget", "--json"],
				"init",
				"command-argument value 'widget' is invalid for argument 'type'. Allowed choices are skill, pack.",
			],
			[["nope", "--json"], undefined, "unknown command 'nope'"],
			[["help", "nope", "--json"], undefined, "unknown command 'nope'"],
			[["--", "--json"], undefined, "unknown command '--json'"],
		])("turns %o into one error document, with no text or help, exiting 1", async (args, command, message) => {
			const { io, written } = await parse(args, true);

			expect(documentOf(io)).toEqual({
				ok: false,
				...(command !== undefined ? { command } : {}),
				error: { message },
				warnings: [],
				notes: [],
			});
			expect(written).toEqual({ out: "", err: "" });
			expect(io.exits).toEqual([1]);
		});

		it("names a command line that names no command as missing one", async () => {
			const { io, written } = await parse(["--"], false);

			expect(documentOf(io)).toEqual({
				ok: false,
				error: { message: "missing command" },
				warnings: [],
				notes: [],
			});
			expect(written).toEqual({ out: "", err: "" });
			expect(io.exits).toEqual([1]);
		});

		it("is chosen when there's no terminal, without --json", async () => {
			const { io, written } = await parse(["nope"], false);

			expect(documentOf(io)).toEqual({
				ok: false,
				error: { message: "unknown command 'nope'" },
				warnings: [],
				notes: [],
			});
			expect(written.err).toBe("");
			expect(io.exits).toEqual([1]);
		});

		it.each([
			[["--help"], "Usage: agntc [options] [command]"],
			[["help"], "Usage: agntc [options] [command]"],
			[["add", "--help", "--json"], "Usage: agntc add"],
			[["help", "add", "--json"], "Usage: agntc add"],
		])("prints help for %o as asked, exiting 0", async (args, usage) => {
			const { io, written } = await parse(args, false);

			expect(written.out).toContain(usage);
			expect(io.written).toEqual([]);
			expect(io.exits).toEqual([0]);
		});

		it("prints the version as asked, exiting 0", async () => {
			const { io, written } = await parse(["--version", "--json"], true);

			expect(written.out).toBe("1.2.3\n");
			expect(io.written).toEqual([]);
			expect(io.exits).toEqual([0]);
		});
	});

	it.each([
		["at a terminal", true],
		["in machine mode", false],
	])("lands a bare command line on the program's help %s, exiting 0", async (_, terminal) => {
		const { io, written } = await parse([], terminal);

		expect(written).toEqual({
			out: expect.stringContaining("Usage: agntc [options] [command]"),
			err: "",
		});
		expect(io.written).toEqual([]);
		expect(io.exits).toEqual([]);
	});

	describe("at a terminal", () => {
		it("names an unknown command, with the program's help after it", async () => {
			const { io, written } = await parse(["nope"], true);

			expect(written.err).toMatch(
				/^error: unknown command 'nope'\n\nUsage: agntc/,
			);
			expect(io.written).toEqual([]);
			expect(io.exits).toEqual([1]);
		});

		it("leaves a command's error text as commander writes it", async () => {
			const { io, written } = await parse(["add"], true);

			expect(written.err).toBe("error: missing required argument 'source'\n");
			expect(io.written).toEqual([]);
			expect(io.exits).toEqual([1]);
		});

		it("prints a command's help for help <command>, exiting 0", async () => {
			const { io, written } = await parse(["help", "add"], true);

			expect(written.out).toContain("Usage: agntc add");
			expect(io.exits).toEqual([0]);
		});
	});
});

describe("-g", () => {
	it.each([
		["add", addCommand],
		["remove", removeCommand],
		["update", updateCommand],
		["list", listCommand],
	])("is taken by %s", (_, command) => {
		const option = command.options.find(({ long }) => long === "--global");
		expect(option?.short).toBe("-g");
	});

	it("is not taken by init", () => {
		expect(initCommand.options.some(({ long }) => long === "--global")).toBe(
			false,
		);
	});
});

describe("--json", () => {
	it.each([
		["add", addCommand],
		["remove", removeCommand],
		["update", updateCommand],
		["list", listCommand],
		["init", initCommand],
	])("is taken by %s", (_, command) => {
		expect(command.options.some((option) => option.long === "--json")).toBe(
			true,
		);
	});
});
