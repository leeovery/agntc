import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { errorMessage } from "./errors.js";
import {
	execGit,
	GIT_ATTEMPTS,
	isFinalGitError,
	isRepoNotFound,
	withGitRetry,
} from "./git-utils.js";
import type { ParsedSource } from "./source-parser.js";
import { resolveCloneUrl } from "./source-parser.js";

export interface CloneResult {
	tempDir: string;
	commit: string;
}

const CLONE_TIMEOUT = 60_000;

/**
 * Every clone's folder not yet cleaned up. An interrupt exits the process
 * from its signal handler, so no caller's `finally` runs: the exit hook
 * removes what's left, synchronously, as an exit handler must.
 */
const uncleaned = new Set<string>();
let exitHooked = false;

function track(tempDir: string): void {
	uncleaned.add(tempDir);
	if (!exitHooked) {
		exitHooked = true;
		process.on("exit", removeUncleanedClones);
	}
}

/**
 * The exit hook: removes every clone's folder its caller didn't clean up. A
 * removal that fails is passed over, so the rest go and the exit's code
 * stands.
 */
export function removeUncleanedClones(): void {
	for (const tempDir of uncleaned) {
		try {
			rmSync(tempDir, { recursive: true, force: true });
		} catch {}
	}
	uncleaned.clear();
}

/**
 * One clone attempt, into an emptied `tempDir`: git refuses a folder a
 * failed attempt left files in, and that refusal would hide the real cause.
 */
async function cloneInto(
	cloneArgs: string[],
	tempDir: string,
): Promise<CloneResult> {
	await rm(tempDir, { recursive: true, force: true });
	await mkdir(tempDir, { mode: 0o700 });
	await execGit(cloneArgs, { timeout: CLONE_TIMEOUT });
	const { stdout } = await execGit(["-C", tempDir, "rev-parse", "HEAD"], {
		timeout: CLONE_TIMEOUT,
	});
	return { tempDir, commit: stdout.trim() };
}

function cloneError(err: unknown): string {
	if (isFinalGitError(err)) {
		return `git clone failed: ${errorMessage(err)}`;
	}
	return `git clone failed after ${GIT_ATTEMPTS} attempts: ${errorMessage(err)}`;
}

const SUBGROUP_HINT =
	"A repo in a subgroup is named by its clone URL, ending .git";

/**
 * A failure to reach `parsed`'s repo, saying `message`. Where git found no
 * repo at a URL that was read as its first two segments though more followed,
 * it adds that a repo in a subgroup is named by its clone URL.
 */
export function reachError(
	parsed: ParsedSource,
	err: unknown,
	message = errorMessage(err),
): Error {
	const unmarked = parsed.type !== "local-path" && parsed.unmarked === true;
	return new Error(
		unmarked && isRepoNotFound(err)
			? `${message.trimEnd()}\n${SUBGROUP_HINT}`
			: message,
	);
}

export async function cloneSource(parsed: ParsedSource): Promise<CloneResult> {
	const url = resolveCloneUrl(parsed);
	const tempDir = await mkdtemp(tmpdir() + "/agntc-");
	track(tempDir);

	const cloneArgs = ["clone", "--depth", "1"];
	if (parsed.ref !== null) {
		cloneArgs.push("--branch", parsed.ref);
	}
	cloneArgs.push(url, tempDir);

	try {
		return await withGitRetry(
			() => cloneInto(cloneArgs, tempDir),
			isFinalGitError,
		);
	} catch (err: unknown) {
		await cleanupTempDir(tempDir);
		throw reachError(parsed, err, cloneError(err));
	}
}

export async function cleanupTempDir(path: string): Promise<void> {
	await rm(path, { recursive: true, force: true });
	uncleaned.delete(path);
}
