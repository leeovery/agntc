import * as childProcess from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process");
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, rmSync: vi.fn(actual.rmSync) };
});
vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, tmpdir: vi.fn(actual.tmpdir) };
});

import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
	cleanupTempDir,
	cloneSource,
	removeUncleanedClones,
} from "../src/git-clone.js";
import type { ParsedSource } from "../src/source-parser.js";

const PARSED: ParsedSource = {
	type: "github-shorthand",
	owner: "acme",
	repo: "skills",
	ref: null,
	constraint: null,
	manifestKey: "acme/skills",
	cloneUrl: "https://github.com/acme/skills.git",
};

const actualOs = await vi.importActual<typeof import("node:os")>("node:os");

let base: string;

beforeEach(async () => {
	base = await realpath(await mkdtemp(join(actualOs.tmpdir(), "agntc-exit-")));
	vi.mocked(tmpdir).mockReturnValue(base);
	vi.mocked(childProcess.execFile).mockImplementation(((
		_cmd: string,
		_args: unknown,
		_opts: unknown,
		cb: (error: null, stdout: string, stderr: string) => void,
	) => {
		cb(null, `${"a".repeat(40)}\n`, "");
		return {} as ReturnType<typeof childProcess.execFile>;
	}) as unknown as typeof childProcess.execFile);
});

afterEach(async () => {
	await rm(base, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
	return access(path).then(
		() => true,
		() => false,
	);
}

describe("clones left at exit", () => {
	it("removes a clone its caller never cleaned up, as an interrupt leaves it", async () => {
		const { tempDir } = await cloneSource(PARSED);
		expect(await exists(tempDir)).toBe(true);

		removeUncleanedClones();

		expect(await exists(tempDir)).toBe(false);
	});

	it("leaves a path whose clone was cleaned up alone", async () => {
		const { tempDir } = await cloneSource(PARSED);
		await cleanupTempDir(tempDir);
		await mkdir(tempDir);

		removeUncleanedClones();

		expect(await exists(tempDir)).toBe(true);
	});

	it("passes over a removal that fails, removing the rest without throwing", async () => {
		const first = await cloneSource(PARSED);
		const second = await cloneSource(PARSED);
		vi.mocked(rmSync).mockImplementationOnce(() => {
			throw new Error("EBUSY");
		});

		expect(() => removeUncleanedClones()).not.toThrow();

		expect(await exists(first.tempDir)).toBe(true);
		expect(await exists(second.tempDir)).toBe(false);
	});

	it("is hooked to the process's exit", async () => {
		const on = vi.spyOn(process, "on");
		vi.resetModules();
		const fresh = await import("../src/git-clone.js");

		await fresh.cloneSource(PARSED);
		await fresh.cloneSource(PARSED);

		expect(on.mock.calls.filter(([event]) => event === "exit")).toEqual([
			["exit", fresh.removeUncleanedClones],
		]);
		fresh.removeUncleanedClones();
		on.mockRestore();
	});
});
