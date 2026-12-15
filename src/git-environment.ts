import { execFile } from "node:child_process";
import { parse } from "node:path";

/** What a run adds to the environment of each git call it makes. */
export type GitEnvironment = Record<string, string>;

let runEnvironment: GitEnvironment | undefined;

/**
 * Every git call from here on runs with `environment` over the process's own,
 * or with the process's alone when it's undefined. Set at the start of each run.
 */
export function setGitEnvironment(
	environment: GitEnvironment | undefined,
): void {
	runEnvironment = environment;
}

/** The environment a git call runs with, or undefined for the process's own. */
export function gitCallEnvironment(): NodeJS.ProcessEnv | undefined {
	return runEnvironment !== undefined
		? { ...process.env, ...runEnvironment }
		: undefined;
}

/**
 * Where a git call naming no folder of its own runs: the filesystem root,
 * which always exists and is in no repo, so no project's own config reaches
 * it and every call, in every mode, reads the same config a clone does.
 */
export function outsideAnyRepo(): string {
	return parse(process.cwd()).root;
}

const CONFIG_TIMEOUT = 5_000;

/** A key of git's config, or null where it isn't set. */
export type ConfigReader = (key: string) => Promise<string | null>;

/** A key's global or system value, read from outside any repo. */
export const readGlobalGitConfig: ConfigReader = (key) =>
	new Promise((resolve) => {
		execFile(
			"git",
			["config", "--get", key],
			{ cwd: outsideAnyRepo(), timeout: CONFIG_TIMEOUT },
			(error, stdout) => {
				resolve(error ? null : String(stdout).trim() || null);
			},
		);
	});

/**
 * The ssh command git would run, or null where it would run `GIT_SSH`, a
 * program of its own that may not take ssh's options. git prefers
 * `GIT_SSH_COMMAND`, then `core.sshCommand`, then `GIT_SSH`.
 */
async function sshCommand(
	env: NodeJS.ProcessEnv,
	readConfig: ConfigReader,
): Promise<string | null> {
	if (env.GIT_SSH_COMMAND) return env.GIT_SSH_COMMAND;
	const configured = await readConfig("core.sshCommand");
	if (configured !== null) return configured;
	return env.GIT_SSH ? null : "ssh";
}

/**
 * The environment under which git never stops to ask: no terminal prompt, no
 * askpass helper (`GIT_ASKPASS`, `core.askPass` or `SSH_ASKPASS`, which an
 * empty `GIT_ASKPASS` turns off), no Git Credential Manager prompt, and ssh
 * in batch mode, so neither a password nor a host key is asked for.
 */
export async function promptlessGitEnvironment(
	env: NodeJS.ProcessEnv = process.env,
	readConfig: ConfigReader = readGlobalGitConfig,
): Promise<GitEnvironment> {
	const ssh = await sshCommand(env, readConfig);
	return {
		GIT_TERMINAL_PROMPT: "0",
		GIT_ASKPASS: "",
		GCM_INTERACTIVE: "never",
		...(ssh !== null ? { GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes` } : {}),
	};
}
