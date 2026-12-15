import { describe, expect, it } from "vitest";
import type { TagRef } from "../src/git-utils.js";
import {
	itemTags,
	readTag,
	releasableOf,
	releasables,
	tagVersion,
} from "../src/release-tags.js";

describe("readTag", () => {
	it.each([
		["v1.2.3", "1.2.3"],
		["1.2.3", "1.2.3"],
		["v2.0.0-beta.1", "2.0.0-beta.1"],
		["  v1.0.0  ", "1.0.0"],
		["=v1.2.3", "1.2.3"],
		["vv1.2.3", "1.2.3"],
	])("reads %s as a plain tag holding %s", (tag, version) => {
		expect(readTag(tag)).toEqual({ folder: null, version });
	});

	it.each([
		["laravel/v0.2.9", "laravel", "0.2.9"],
		["apps/web/v1.4.0", "apps/web", "1.4.0"],
		["laravel/v1.0.0-rc.1", "laravel", "1.0.0-rc.1"],
	])("reads %s as folder %s's tag holding %s", (tag, folder, version) => {
		expect(readTag(tag)).toEqual({ folder, version });
	});

	it("splits a folder holding /v at the last slash", () => {
		expect(readTag("tools/vite/v1.0.0")).toEqual({
			folder: "tools/vite",
			version: "1.0.0",
		});
	});

	it.each([
		"laravel/0.2.9",
		"web-v1.4.0",
		"release-1.0",
		"/v1.0.0",
		"laravel/",
		"laravel/vnext",
		"laravel/vv0.2.9",
		"laravel/v=0.2.9",
		"laravel/v 1.0.0",
		"main",
		"latest",
	])("reads %s as no version tag", (tag) => {
		expect(readTag(tag)).toBeNull();
	});
});

describe("tagVersion", () => {
	it("is the version inside a plain or folder tag, null for any other", () => {
		expect(tagVersion("v0.2.8")).toBe("0.2.8");
		expect(tagVersion("0.2.8")).toBe("0.2.8");
		expect(tagVersion("laravel/v0.2.9")).toBe("0.2.9");
		expect(tagVersion("tools/vite/v1.0.0")).toBe("1.0.0");
		expect(tagVersion("laravel/0.2.9")).toBeNull();
		expect(tagVersion("main")).toBeNull();
	});
});

const NESTED = [
	"v0.1.0",
	"apps/v1.0.0",
	"apps/v1.1.0",
	"apps/web/v2.0.0",
	"latest",
];

describe("releasables", () => {
	it("is every folder with at least one folder tag", () => {
		expect(releasables(NESTED)).toEqual(new Set(["apps", "apps/web"]));
	});

	it("is none for a list of plain and other tags", () => {
		expect(releasables(["v1.0.0", "1.1.0", "laravel/0.2.9", "main"])).toEqual(
			new Set(),
		);
	});

	it("reads refs carrying a tag", () => {
		const refs: TagRef[] = [{ tag: "laravel/v0.2.9", sha: "abc" }];
		expect(releasables(refs)).toEqual(new Set(["laravel"]));
	});
});

describe("releasableOf", () => {
	it.each([
		["apps/web/x", "apps/web"],
		["apps/web", "apps/web"],
		["apps/other", "apps"],
		["apps", "apps"],
		["", null],
		["docs", null],
	])("reads path %j from releasable %j", (path, releasable) => {
		expect(releasableOf(NESTED, path)).toBe(releasable);
	});

	it("holds a path only on a folder boundary", () => {
		expect(releasableOf(["lara/v1.0.0"], "laravel")).toBeNull();
		expect(releasableOf(["laravel/v1.0.0"], "laravel/skills/eloquent")).toBe(
			"laravel",
		);
	});
});

describe("itemTags", () => {
	it("is the releasable's folder tags and the plain tags below them for a path under one", () => {
		expect(itemTags(NESTED, "apps/web/x")).toEqual([
			"v0.1.0",
			"apps/web/v2.0.0",
		]);
		expect(itemTags(NESTED, "apps/other")).toEqual([
			"v0.1.0",
			"apps/v1.0.0",
			"apps/v1.1.0",
		]);
		expect(itemTags(NESTED, "apps")).toEqual([
			"v0.1.0",
			"apps/v1.0.0",
			"apps/v1.1.0",
		]);
	});

	it("takes as history no other folder's tags, its parent's included", () => {
		expect(itemTags(NESTED, "apps/web")).not.toContain("apps/v1.0.0");
	});

	it("takes as history the plain tags below the lowest folder version, by version", () => {
		const tags = [
			"v0.2.10",
			"v0.2.4",
			"v0.2.8",
			"0.2.8",
			"go/v0.3.1",
			"go/v0.3.0",
			"laravel/v0.2.9",
		];
		expect(itemTags(tags, "go")).toEqual([
			"v0.2.10",
			"v0.2.4",
			"v0.2.8",
			"0.2.8",
			"go/v0.3.1",
			"go/v0.3.0",
		]);
	});

	it("never takes a plain tag at or above the lowest folder version", () => {
		const tags = ["v0.2.8", "v0.2.9", "laravel/v0.2.9", "v0.3.0"];
		expect(itemTags(tags, "laravel")).toEqual(["v0.2.8", "laravel/v0.2.9"]);
		const apart = ["v4.2.0", "v5.0.0", "tools/v0.3.0", "v0.1.0"];
		expect(itemTags(apart, "tools/x")).toEqual(["tools/v0.3.0", "v0.1.0"]);
	});

	it("is the plain tags at the root and under no releasable", () => {
		expect(itemTags(NESTED, "")).toEqual(["v0.1.0"]);
		expect(itemTags(NESTED, "docs")).toEqual(["v0.1.0"]);
		const tags = ["v0.2.8", "laravel/v0.2.9", "v0.3.0", "0.3.0"];
		expect(itemTags(tags, "nuxt")).toEqual(["v0.2.8", "v0.3.0", "0.3.0"]);
	});

	it("never holds a tag with no version inside", () => {
		expect(itemTags(["main", "laravel/0.2.9", "v1.0.0"], "")).toEqual([
			"v1.0.0",
		]);
		expect(
			itemTags(["main", "v0.1.0", "release-1.0", "go/v0.3.0"], "go"),
		).toEqual(["v0.1.0", "go/v0.3.0"]);
	});

	it("narrows refs carrying a tag, keeping each ref whole", () => {
		const refs: TagRef[] = [
			{ tag: "v0.2.8", sha: "a" },
			{ tag: "laravel/v0.2.9", sha: "b" },
			{ tag: "go/v0.3.0", sha: "c" },
			{ tag: "v0.2.9", sha: "d" },
		];
		expect(itemTags(refs, "laravel")).toEqual([
			{ tag: "v0.2.8", sha: "a" },
			{ tag: "laravel/v0.2.9", sha: "b" },
		]);
		expect(itemTags(refs, "go")).toEqual([
			{ tag: "v0.2.8", sha: "a" },
			{ tag: "go/v0.3.0", sha: "c" },
			{ tag: "v0.2.9", sha: "d" },
		]);
		expect(itemTags(refs, "nuxt")).toEqual([
			{ tag: "v0.2.8", sha: "a" },
			{ tag: "v0.2.9", sha: "d" },
		]);
	});
});
