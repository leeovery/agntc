import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	broughtBy,
	type Companion,
	installedNote,
	type NamingPack,
	namedCompanions,
	placeBeside,
	unreachedNote,
} from "../src/companions.js";
import type { FetchedSource } from "../src/fetched-source.js";
import type { KeyedItem } from "../src/install-item.js";
import { makeEntry } from "./helpers/factories.js";

const REMOTE = { key: "owner/repo", commit: "c".repeat(40) };

let root: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "agntc-companions-unit-"));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

/** A pack at `path` whose config is `config`, as an `agntc.json` holds it. */
async function pack(path: string, config: object): Promise<NamingPack> {
	await mkdir(join(root, path), { recursive: true });
	await writeFile(join(root, path, "agntc.json"), JSON.stringify(config));
	return {
		key: path === "" ? REMOTE.key : `${REMOTE.key}/${path}`,
		path,
		root,
	};
}

const naming = (value: unknown) => ({ type: "pack", with: value });

async function named(
	packs: NamingPack[],
	picked: string[] = [],
): Promise<Companion[]> {
	return (await namedCompanions(packs, new Set(picked), REMOTE)).companions;
}

describe("namedCompanions", () => {
	it("reads each path from the source's root, in the order named", async () => {
		expect(
			await named([await pack("php/laravel", naming(["php/lint", "design"]))]),
		).toEqual([
			{
				key: "owner/repo/php/lint",
				path: "php/lint",
				by: ["owner/repo/php/laravel"],
			},
			{
				key: "owner/repo/design",
				path: "design",
				by: ["owner/repo/php/laravel"],
			},
		]);
	});

	it("reads a leading ./ and a trailing slash as none, so each spelling is one companion", async () => {
		const companions = await named([
			await pack(
				"laravel",
				naming([
					"engineering",
					"./engineering",
					"engineering/",
					"./engineering//",
				]),
			),
			await pack("react", naming(["./engineering/"])),
		]);

		expect(companions).toEqual([
			{
				key: "owner/repo/engineering",
				path: "engineering",
				by: ["owner/repo/laravel", "owner/repo/react"],
			},
		]);
	});

	it.each([
		["engineering"],
		[["engineering", 1]],
		[{ engineering: true }],
		[null],
	])("ignores a with of %j, warning once", async (value) => {
		const onWarn = vi.fn();
		const laravel = await pack("laravel", naming(value));

		expect(await namedCompanions([laravel], new Set(), REMOTE, onWarn)).toEqual(
			{ companions: [], unreached: [] },
		);
		expect(onWarn.mock.calls).toEqual([
			[
				'Ignoring "with" in the agntc.json of laravel: it must be a list of paths',
			],
		]);
	});

	it.each([
		{ type: "pack" },
		naming([]),
		{ type: "pack", companions: ["a"] },
	])("finds none, with no warning, in %j", async (config) => {
		const onWarn = vi.fn();
		const laravel = await pack("laravel", config);

		expect(await namedCompanions([laravel], new Set(), REMOTE, onWarn)).toEqual(
			{ companions: [], unreached: [] },
		);
		expect(onWarn).not.toHaveBeenCalled();
	});

	it("leaves out one that's a pick too", async () => {
		expect(
			await named(
				[await pack("laravel", naming(["engineering"]))],
				["laravel", "engineering"],
			),
		).toEqual([]);
	});

	it.each([
		["", "an empty path names no pack"],
		[".", "an empty path names no pack"],
		["./", "an empty path names no pack"],
		["..", ".. leads outside the source"],
		["../other", "../other leads outside the source"],
		["laravel/../../other", "../other leads outside the source"],
		["/", "/ leads outside the source"],
		["/etc/", "/etc leads outside the source"],
		["./laravel", "a pack can't be its own companion"],
		["laravel/skills", "laravel/skills is inside the pack that names it"],
	])("refuses %j, named by laravel", async (path, refusal) => {
		expect(
			await named([await pack("laravel", naming([path]))], ["laravel"]),
		).toMatchObject([{ refusal, by: ["owner/repo/laravel"] }]);
	});

	it("doesn't take a sibling sharing the pack's prefix, or a name opening on dots, as inside or outside", async () => {
		const companions = await named([
			await pack("laravel", naming(["laravel-extras", "..extras"])),
		]);

		expect(companions.map(({ refusal }) => refusal)).toEqual([
			undefined,
			undefined,
		]);
	});

	it("refuses every path the source's root pack names, as all are inside it", async () => {
		expect(await named([await pack("", naming(["a"]))])).toMatchObject([
			{ refusal: "a is inside the pack that names it" },
		]);
	});

	it("brings a path one pack can't name but another can, for the other alone, whichever comes first", async () => {
		const laravel = await pack("laravel", naming(["laravel/extras"]));
		const react = await pack("react", naming(["laravel/extras"]));
		const brought = {
			key: "owner/repo/laravel/extras",
			path: "laravel/extras",
			by: ["owner/repo/react"],
		};

		expect(await named([laravel, react])).toEqual([brought]);
		expect(await named([react, laravel])).toEqual([brought]);
	});

	it("can reach none from a pack that's a local source's root", async () => {
		const laravel = await pack("", naming(["engineering", "../design"]));

		expect(
			await namedCompanions([laravel], new Set(), {
				key: "/code/laravel",
				commit: null,
			}),
		).toEqual({
			companions: [],
			unreached: [{ key: laravel.key, paths: ["engineering", "../design"] }],
		});
	});
});

describe("broughtBy", () => {
	it("keeps what a clear pack names, for the clear packs alone", () => {
		const companion = (path: string, ...by: string[]) => ({
			key: path,
			path,
			by,
		});

		expect(
			broughtBy(
				[companion("a", "x", "y"), companion("b", "x")],
				new Set(["y"]),
			),
		).toEqual([companion("a", "y")]);
	});
});

describe("placeBeside", () => {
	const src = { rootName: "repo" } as FetchedSource;
	const keyed = (path: string, target: string): KeyedItem => ({
		key: `owner/repo/${path}`,
		item: {
			kind: "pack",
			pack: {
				name: path,
				path,
				skills: [],
				supportFolders: [],
				assetDirs: [],
			},
		},
		claims: [{ target, source: `${path}/skills/testing` }],
	});
	const ready = {
		kind: "ready" as const,
		keyed: keyed("engineering", ".claude/skills/testing/"),
		src,
	};
	const manifest = {
		"owner/repo/react": makeEntry({ files: [".claude/skills/testing/"] }),
	};

	it("stays ready beside items and entries it doesn't touch, one the run doesn't keep included", () => {
		expect(
			placeBeside(ready, {
				items: [keyed("laravel", ".claude/skills/eloquent/")],
				kept: [],
				manifest,
			}),
		).toBe(ready);
	});

	it("fails where another item claims its path", () => {
		expect(
			placeBeside(ready, {
				items: [keyed("laravel", ".claude/skills/testing/")],
				kept: [],
				manifest: {},
			}),
		).toEqual({
			kind: "failed",
			reason:
				"laravel/skills/testing and engineering/skills/testing would both install to .claude/skills/testing",
		});
	});

	it("fails where an entry the run keeps holds its path", () => {
		expect(
			placeBeside(ready, { items: [], kept: ["owner/repo/react"], manifest }),
		).toEqual({
			kind: "failed",
			reason:
				"files in the way belong to owner/repo/react, which this run keeps: .claude/skills/testing/",
		});
	});
});

describe("the notes", () => {
	it("name what a pack added alone couldn't reach, on one line", () => {
		expect(
			unreachedNote({ key: "/code/laravel", paths: ["engineering", "design"] }),
		).toBe(
			"laravel names engineering and design to install with it, but only laravel's own folder was added, so nothing beside it could be reached",
		);
	});

	it("name a companion left as it is and the packs naming it", () => {
		expect(
			installedNote({
				key: "owner/repo/engineering",
				path: "engineering",
				by: ["owner/repo/laravel", "owner/repo/react"],
			}),
		).toBe(
			"owner/repo/engineering, a companion of owner/repo/laravel and owner/repo/react, is already installed",
		);
	});
});
