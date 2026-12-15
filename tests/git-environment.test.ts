import * as childProcess from "node:child_process";
import { parse } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ConfigReader,
	gitCallEnvironment,
	outsideAnyRepo,
	promptlessGitEnvironment,
	readGlobalGitConfig,
	setGitEnvironment,
} from "../src/git-environment.js";
import { mockExecFile } from "./helpers/git-mocks.js";

vi.mock("node:child_process");

afterEach(() => {
	vi.restoreAllMocks();
	setGitEnvironment(undefined);
});

const NEVER_ASKS = {
	GIT_TERMINAL_PROMPT: "0",
	GIT_ASKPASS: "",
	GCM_INTERACTIVE: "never",
};

/** A config holding `core.sshCommand` as `configured`, unset when null. */
function config(configured: string | null): ConfigReader & {
	keys: string[];
} {
	const keys: string[] = [];
	const read = async (key: string) => {
		keys.push(key);
		return key === "core.sshCommand" ? configured : null;
	};
	return Object.assign(read, { keys });
}

describe("promptlessGitEnvironment", () => {
	it("turns off the terminal prompt, every askpass helper and Git Credential Manager's prompt", async () => {
		expect(await promptlessGitEnvironment({}, config(null))).toMatchObject(
			NEVER_ASKS,
		);
	});

	it("puts the user's GIT_SSH_COMMAND in batch mode, reading no config", async () => {
		const read = config("ssh -i config-key");

		const env = await promptlessGitEnvironment(
			{ GIT_SSH_COMMAND: "ssh -i ~/.ssh/work", GIT_SSH: "/usr/bin/plink" },
			read,
		);

		expect(env).toEqual({
			...NEVER_ASKS,
			GIT_SSH_COMMAND: "ssh -i ~/.ssh/work -o BatchMode=yes",
		});
		expect(read.keys).toEqual([]);
	});

	// git runs it through `sh -c '<command> "$@"'`, so the option goes on the end as it is.
	it("appends to a GIT_SSH_COMMAND holding spaces and quotes untouched", async () => {
		const env = await promptlessGitEnvironment(
			{ GIT_SSH_COMMAND: `ssh -i "/Users/me/My Keys/id" -o 'User=git'` },
			config(null),
		);

		expect(env.GIT_SSH_COMMAND).toBe(
			`ssh -i "/Users/me/My Keys/id" -o 'User=git' -o BatchMode=yes`,
		);
	});

	it.each([
		[{}],
		[{ GIT_SSH: "/usr/bin/plink" }],
	])("puts core.sshCommand in batch mode where no GIT_SSH_COMMAND is set (%o)", async (env) => {
		expect(
			await promptlessGitEnvironment(env, config("ssh -i config-key")),
		).toEqual({
			...NEVER_ASKS,
			GIT_SSH_COMMAND: "ssh -i config-key -o BatchMode=yes",
		});
	});

	it("puts plain ssh in batch mode where nothing names one", async () => {
		expect(await promptlessGitEnvironment({}, config(null))).toEqual({
			...NEVER_ASKS,
			GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
		});
	});

	it("leaves ssh alone where GIT_SSH names a program of its own and nothing outranks it", async () => {
		expect(
			await promptlessGitEnvironment(
				{ GIT_SSH: "/usr/bin/plink" },
				config(null),
			),
		).toEqual(NEVER_ASKS);
	});
});

describe("readGlobalGitConfig", () => {
	it("reads the key from the filesystem root, in no repo, so a project's own config never counts", async () => {
		let call: { args: readonly string[]; opts: object } | undefined;
		mockExecFile((_cmd, args, opts, cb) => {
			call = { args, opts };
			cb(null, "ssh -i global-key\n", "");
		});

		expect(await readGlobalGitConfig("core.sshCommand")).toBe(
			"ssh -i global-key",
		);
		expect(call?.args).toEqual(["config", "--get", "core.sshCommand"]);
		expect(call?.opts).toMatchObject({ cwd: parse(process.cwd()).root });
	});

	it("is null where the key isn't set", async () => {
		mockExecFile((_cmd, _args, _opts, cb) => {
			cb(Object.assign(new Error(""), { code: 1 }), "", "");
		});

		expect(await readGlobalGitConfig("core.sshCommand")).toBeNull();
	});

	it("runs with the process's own environment", async () => {
		setGitEnvironment(NEVER_ASKS);
		mockExecFile((_cmd, _args, _opts, cb) => cb(null, "", ""));

		await readGlobalGitConfig("core.sshCommand");

		const opts = vi.mocked(childProcess.execFile).mock.calls[0]![2] as {
			env?: unknown;
		};
		expect(opts.env).toBeUndefined();
	});
});

describe("outsideAnyRepo", () => {
	it("is the filesystem root", () => {
		expect(outsideAnyRepo()).toBe(parse(process.cwd()).root);
	});
});

describe("gitCallEnvironment", () => {
	it("is undefined until set, and once cleared", () => {
		expect(gitCallEnvironment()).toBeUndefined();
		setGitEnvironment(NEVER_ASKS);
		setGitEnvironment(undefined);
		expect(gitCallEnvironment()).toBeUndefined();
	});

	it("lays the run's environment over the process's", () => {
		setGitEnvironment(NEVER_ASKS);

		expect(gitCallEnvironment()).toEqual({ ...process.env, ...NEVER_ASKS });
	});
});
