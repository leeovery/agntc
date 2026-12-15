import { homedir } from "node:os";
import { type Command, CommanderError, Option } from "commander";
import { ExitSignal } from "./exit-signal.js";
import {
	type GitEnvironment,
	promptlessGitEnvironment,
	setGitEnvironment,
} from "./git-environment.js";
import { globalScope, projectScope, type Scope, scopeWhere } from "./scope.js";
import {
	type ExitingSignal,
	type SignalHost,
	signalExitCode,
} from "./terminal/control.js";
import { TerminalUi } from "./terminal/terminal-ui.js";
import type { Header } from "./terminal/types.js";
import {
	type CommandName,
	type MachineDocument,
	MachineUi,
	type Mode,
	type Ui,
	usageErrorDocument,
} from "./ui.js";
import { BANNER_VERSION } from "./version.js";

export interface ModeInput {
	json: boolean;
	stdinIsTTY: boolean;
	stdoutIsTTY: boolean;
}

/** Machine mode when `--json` is given or either end of the pipe isn't a terminal. */
export function resolveMode({
	json,
	stdinIsTTY,
	stdoutIsTTY,
}: ModeInput): Mode {
	return json || !stdinIsTTY || !stdoutIsTTY ? "machine" : "interactive";
}

/** `-g` roots the command at the home directory; otherwise at the working directory. */
export function resolveScope(
	global: boolean,
	io: Pick<CommandIo, "cwd" | "homedir">,
): Scope {
	return global ? globalScope(io.homedir()) : projectScope(io.cwd());
}

/** The process a command runs in: injectable so tests can stand in for it. */
export interface CommandIo {
	stdinIsTTY(): boolean;
	stdoutIsTTY(): boolean;
	cwd(): string;
	homedir(): string;
	/** Resolves once the text is flushed, so exiting straight after can't cut it short. */
	write(text: string): Promise<void>;
	exit(code: number): void;
	/** The process's signals, which a machine run exits on through `exit`. */
	signals: Pick<SignalHost, "on" | "off">;
	/** The Ui a terminal run draws on, opening with `header`. */
	terminalUi(header: Header): TerminalUi;
	/** The environment under which a machine run's git calls never stop to ask. */
	machineGitEnvironment(): Promise<GitEnvironment>;
}

export const processIo: CommandIo = {
	stdinIsTTY: () => process.stdin.isTTY === true,
	stdoutIsTTY: () => process.stdout.isTTY === true,
	cwd: () => process.cwd(),
	homedir: () => homedir(),
	write: (text) =>
		new Promise((resolve) => {
			process.stdout.write(text, () => resolve());
		}),
	exit: (code) => process.exit(code),
	signals: process,
	terminalUi: (header) => new TerminalUi({ header }),
	machineGitEnvironment: () => promptlessGitEnvironment(process.env),
};

export function jsonOption(): Option {
	return new Option(
		"--json",
		"Print one JSON document instead of the interactive output",
	);
}

export function globalOption(): Option {
	return new Option(
		"-g, --global",
		"Work on the installs in your home folder (~/.claude) instead of this project's",
	);
}

type Run<A extends unknown[]> = (
	ui: Ui,
	scope: Scope,
	...args: A
) => Promise<void>;

/**
 * A commander action that resolves the mode and the scope once and runs the
 * command with the matching {@link Ui}. A terminal run opens with its header;
 * machine mode gets exactly one JSON document on stdout, whatever happens. An
 * {@link ExitSignal} sets the exit code.
 */
export function commandAction<A extends unknown[]>(
	name: CommandName,
	run: Run<A>,
	io: CommandIo = processIo,
): (this: Command, ...args: A) => Promise<void> {
	return async function (this: Command, ...args: A): Promise<void> {
		const options = this.opts();
		const mode = resolveMode({
			json: options.json === true,
			stdinIsTTY: io.stdinIsTTY(),
			stdoutIsTTY: io.stdoutIsTTY(),
		});
		const scope = resolveScope(options.global === true, io);
		const start = (ui: Ui) => run(ui, scope, ...args);
		const exitCode =
			mode === "machine"
				? await runMachine(machineUi(name, scope, this), start, io)
				: await runInteractive(
						io.terminalUi({
							command: name,
							where: scopeWhere(scope, io.homedir()),
							version: BANNER_VERSION,
						}),
						start,
					);
		if (exitCode !== null) {
			io.exit(exitCode);
		}
	};
}

/** The signalled exit code, or null when the command ran to its end. */
type ExitCode = number | null;

/**
 * The header first; whatever still spins at the end, however it ends, clears.
 * The run owns the process's signals throughout. Its git runs as the user's.
 */
async function runInteractive(
	ui: TerminalUi,
	start: (ui: Ui) => Promise<void>,
): Promise<ExitCode> {
	setGitEnvironment(undefined);
	ui.begin();
	try {
		ui.header();
		await start(ui);
		return null;
	} catch (err) {
		if (err instanceof ExitSignal) {
			return err.code;
		}
		throw err;
	} finally {
		ui.end();
	}
}

/** A command that takes `-g` names its scope in its document; `init` has none. */
function machineUi(
	name: CommandName,
	scope: Scope,
	command: Command,
): MachineUi {
	const scoped = command.options.some(({ long }) => long === "--global");
	return new MachineUi(name, scoped ? scope.name : undefined);
}

/**
 * The signals a machine run exits on. Nothing else listens for them there,
 * and a signal no one listens for ends the process without its exit hooks,
 * such as the one removing clones.
 */
const MACHINE_SIGNALS: readonly ExitingSignal[] = [
	"SIGINT",
	"SIGTERM",
	"SIGHUP",
];

/**
 * The command under git that never stops to ask, as one JSON document,
 * whatever fails it; a signal meanwhile exits through `exit`, with the code a
 * shell reports for it.
 */
async function runMachine(
	ui: MachineUi,
	start: (ui: Ui) => Promise<void>,
	io: CommandIo,
): Promise<ExitCode> {
	const listeners = MACHINE_SIGNALS.map(
		(signal) => [signal, () => io.exit(signalExitCode(signal))] as const,
	);
	for (const [signal, listener] of listeners) {
		io.signals.on(signal, listener);
	}
	try {
		return await documentRun(ui, start, io);
	} finally {
		for (const [signal, listener] of listeners) {
			io.signals.off(signal, listener);
		}
	}
}

async function documentRun(
	ui: MachineUi,
	start: (ui: Ui) => Promise<void>,
	io: CommandIo,
): Promise<ExitCode> {
	let exitCode: ExitCode = null;
	let crash: unknown;
	try {
		setGitEnvironment(await io.machineGitEnvironment());
		await start(ui);
	} catch (err) {
		exitCode = err instanceof ExitSignal ? err.code : 1;
		crash = err instanceof ExitSignal ? undefined : err;
	}
	await writeDocument(ui.document(exitCode ?? 0, crash), io);
	return exitCode;
}

function writeDocument(
	document: MachineDocument,
	io: CommandIo,
): Promise<void> {
	return io.write(`${JSON.stringify(document, null, 2)}\n`);
}

/** A command line commander refused, from `command` where it got that far. */
class UsageError extends Error {
	constructor(
		readonly command: CommandName | undefined,
		message: string,
	) {
		super(message.replace(/^error: /, ""));
	}
}

/**
 * Parses `argv` and runs the command it names; a bare command line lands on
 * the program's help. A usage error comes before any action, so the mode is
 * read from `argv` as {@link commandAction} reads it: in machine mode the
 * error is one document naming it, exiting 1, with none of commander's text
 * or help. A terminal run parses as commander does.
 *
 * The program has no action of its own, so commander names an unknown
 * command as one and takes `help <command>`; it would refuse a bare command
 * line as a missing command, so that never reaches it.
 */
export async function parseCommandLine(
	program: Command,
	argv: string[] = process.argv,
	io: CommandIo = processIo,
): Promise<void> {
	const mode = resolveMode({
		json: argv.slice(2).includes("--json"),
		stdinIsTTY: io.stdinIsTTY(),
		stdoutIsTTY: io.stdoutIsTTY(),
	});
	if (argv.length <= 2) {
		program.outputHelp();
		return;
	}
	if (mode === "machine") {
		reportUsageErrorsAsThrown(program);
	}
	try {
		await program.parseAsync(argv);
	} catch (err) {
		if (err instanceof UsageError) {
			await writeDocument(usageErrorDocument(err.command, err.message), io);
			io.exit(1);
		} else if (err instanceof CommanderError) {
			io.exit(err.exitCode);
		} else {
			throw err;
		}
	}
}

/**
 * Silences commander's error text and help on the program and on each
 * command, as commands added with `addCommand` inherit none of its settings,
 * and has each throw its usage errors, naming itself.
 */
function reportUsageErrorsAsThrown(program: Command): void {
	const named: [Command, CommandName | undefined][] = [
		[program, undefined],
		...program.commands.map((command): [Command, CommandName] => [
			command,
			command.name() as CommandName,
		]),
	];
	for (const [command, name] of named) {
		command
			.showHelpAfterError(false)
			.configureOutput({ outputError: () => {}, writeErr: () => {} })
			.exitOverride((err) => {
				throw err.exitCode === 0 ? err : usageError(err, command, name);
			});
	}
}

/**
 * The usage error commander exited with. Its help shown as an error has no
 * message: the command line named no command, or `help` named one it
 * doesn't know.
 */
function usageError(
	err: CommanderError,
	command: Command,
	name: CommandName | undefined,
): UsageError {
	if (err.code !== "commander.help") {
		return new UsageError(name, err.message);
	}
	const [first, asked] = command.args;
	return new UsageError(
		name,
		first === "help" && asked !== undefined
			? `unknown command '${asked}'`
			: "missing command",
	);
}
