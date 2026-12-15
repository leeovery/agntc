import type { Command } from "commander";
import { vi } from "vitest";
import { processIo } from "../../src/command-action.js";
import {
	promptlessGitEnvironment,
	setGitEnvironment,
} from "../../src/git-environment.js";
import type { MachineDocument } from "../../src/ui.js";

export interface MachineRun {
	/** Everything the command wrote to stdout. */
	stdout: string;
	/** The code passed to `process.exit`, or 0 when the command ran to its end. */
	exitCode: number;
	/** stdout parsed whole, which only succeeds when it holds one JSON document. */
	document: MachineDocument;
}

/**
 * Runs a commander command with `--json`, capturing stdout and the exit code
 * the way the CLI would see them. Its git calls never prompt, as a machine
 * run's don't, but the developer's own git config is never read for it, and
 * the environment ends with the run.
 */
export async function runMachine(
	command: Command,
	args: string[],
): Promise<MachineRun> {
	const writes: string[] = [];
	const write = vi.spyOn(process.stdout, "write").mockImplementation(((
		chunk: unknown,
		encodingOrDone?: unknown,
		done?: unknown,
	) => {
		writes.push(String(chunk));
		const callback =
			typeof encodingOrDone === "function" ? encodingOrDone : done;
		if (typeof callback === "function") {
			callback();
		}
		return true;
	}) as typeof process.stdout.write);
	const exit = vi
		.spyOn(process, "exit")
		.mockImplementation((() => undefined) as never);
	const machineGit = vi
		.spyOn(processIo, "machineGitEnvironment")
		.mockImplementation(() => promptlessGitEnvironment({}, async () => null));

	let exitCode = 0;
	try {
		await command.parseAsync([...args, "--json"], { from: "user" });
		exitCode = (exit.mock.calls[0]?.[0] as number | undefined) ?? 0;
	} finally {
		write.mockRestore();
		exit.mockRestore();
		machineGit.mockRestore();
		setGitEnvironment(undefined);
	}

	const stdout = writes.join("");
	return { stdout, exitCode, document: JSON.parse(stdout) as MachineDocument };
}
