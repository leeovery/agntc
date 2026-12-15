import { describe, expect, it } from "vitest";
import {
	formatVersionMove,
	intentMeta,
	isVersionTag,
	moveTarget,
	newerTags,
	newestTag,
	normalizeTags,
	resolveLatestVersion,
	resolveVersion,
	versionMove,
} from "../src/version-resolve.js";

describe("normalizeTags", () => {
	it("normalizes v-prefixed tag to clean semver", () => {
		const result = normalizeTags(["v1.2.3"]);
		expect(result).toEqual(new Map([["1.2.3", "v1.2.3"]]));
	});

	it("keeps bare semver tag as-is", () => {
		const result = normalizeTags(["1.0.0"]);
		expect(result).toEqual(new Map([["1.0.0", "1.0.0"]]));
	});

	it("prefers v-prefixed tag when duplicate versions exist", () => {
		const result = normalizeTags(["v1.2.3", "1.2.3"]);
		expect(result).toEqual(new Map([["1.2.3", "v1.2.3"]]));
	});

	it("prefers v-prefixed tag regardless of input order", () => {
		const result = normalizeTags(["1.2.3", "v1.2.3"]);
		expect(result).toEqual(new Map([["1.2.3", "v1.2.3"]]));
	});

	it("excludes non-semver tags", () => {
		const result = normalizeTags(["release-candidate", "latest", "nope"]);
		expect(result).toEqual(new Map());
	});

	it("handles empty tag list", () => {
		const result = normalizeTags([]);
		expect(result).toEqual(new Map());
	});

	it("filters mixed semver and non-semver tags", () => {
		const result = normalizeTags(["v1.0.0", "v2.0.0", "latest"]);
		expect(result).toEqual(
			new Map([
				["1.0.0", "v1.0.0"],
				["2.0.0", "v2.0.0"],
			]),
		);
	});

	it("handles no semver tags at all", () => {
		const result = normalizeTags(["alpha", "beta", "rc1"]);
		expect(result).toEqual(new Map());
	});

	it("strips whitespace from tags via clean()", () => {
		const result = normalizeTags(["  v1.0.0  ", " 2.0.0 "]);
		expect(result).toEqual(
			new Map([
				["1.0.0", "  v1.0.0  "],
				["2.0.0", " 2.0.0 "],
			]),
		);
	});

	it("handles pre-release tags", () => {
		const result = normalizeTags(["v1.0.0-beta.1", "v1.0.0"]);
		expect(result).toEqual(
			new Map([
				["1.0.0-beta.1", "v1.0.0-beta.1"],
				["1.0.0", "v1.0.0"],
			]),
		);
	});
});

describe("resolveVersion", () => {
	it("resolves highest version within caret constraint", () => {
		const result = resolveVersion("^1.0", ["v1.0.0", "v1.1.0", "v2.0.0"]);
		expect(result).toEqual({ tag: "v1.1.0", version: "1.1.0" });
	});

	it("resolves highest version within tilde constraint", () => {
		const result = resolveVersion("~1.0.0", ["v1.0.0", "v1.0.5", "v1.1.0"]);
		expect(result).toEqual({ tag: "v1.0.5", version: "1.0.5" });
	});

	it("returns null when no tags satisfy constraint", () => {
		const result = resolveVersion("^3.0", ["v1.0.0", "v2.0.0"]);
		expect(result).toBeNull();
	});

	it("excludes pre-release tags from matching", () => {
		const result = resolveVersion("^1.0", [
			"v1.0.0",
			"v1.1.0-beta.1",
			"v1.1.0",
		]);
		expect(result).toEqual({ tag: "v1.1.0", version: "1.1.0" });
	});

	it("handles pre-1.0 caret semantics (^0.2.3 is minor-bounded)", () => {
		const result = resolveVersion("^0.2.3", ["v0.2.3", "v0.2.5", "v0.3.0"]);
		expect(result).toEqual({ tag: "v0.2.5", version: "0.2.5" });
	});

	it("handles pre-1.0 caret semantics (^0.0.3 is patch-bounded)", () => {
		const result = resolveVersion("^0.0.3", ["v0.0.3", "v0.0.4", "v0.1.0"]);
		expect(result).toEqual({ tag: "v0.0.3", version: "0.0.3" });
	});

	it("resolves partial constraint (^1) against full version tags", () => {
		const result = resolveVersion("^1", ["v1.0.0", "v1.5.0", "v2.0.0"]);
		expect(result).toEqual({ tag: "v1.5.0", version: "1.5.0" });
	});

	it("resolves partial constraint (~1.2) against full tags", () => {
		const result = resolveVersion("~1.2", ["v1.2.0", "v1.2.5", "v1.3.0"]);
		expect(result).toEqual({ tag: "v1.2.5", version: "1.2.5" });
	});

	it("returns original v-prefixed tag name, not cleaned version", () => {
		const result = resolveVersion("^1.0", ["v1.0.0", "v1.1.0"]);
		expect(result).not.toBeNull();
		expect(result?.tag).toBe("v1.1.0");
		expect(result?.version).toBe("1.1.0");
	});

	it("returns null for empty tag list", () => {
		const result = resolveVersion("^1.0", []);
		expect(result).toBeNull();
	});

	it("handles mixed v-prefixed and bare tags", () => {
		const result = resolveVersion("^1.0", ["1.0.0", "v1.2.0", "1.3.0"]);
		expect(result).toEqual({ tag: "1.3.0", version: "1.3.0" });
	});
});

describe("resolveLatestVersion", () => {
	it("finds highest stable version", () => {
		const result = resolveLatestVersion(["v1.0.0", "v2.0.0", "v2.0.0-beta.1"]);
		expect(result).toEqual({ tag: "v2.0.0", version: "2.0.0" });
	});

	it("returns null when no semver tags exist", () => {
		const result = resolveLatestVersion(["alpha", "beta"]);
		expect(result).toBeNull();
	});

	it("excludes pre-release from latest", () => {
		const result = resolveLatestVersion([
			"v1.0.0",
			"v2.0.0-beta.1",
			"v2.0.0-rc.1",
		]);
		expect(result).toEqual({ tag: "v1.0.0", version: "1.0.0" });
	});
});

// agentic-skills: four packs on shared plain tags, two since released on their own.
const AGENTIC = [
	"v0.2.4",
	"v0.2.5",
	"v0.2.6",
	"v0.2.7",
	"v0.2.8",
	"laravel/v0.2.9",
	"go/v0.3.0",
];

const NESTED = ["v0.1.0", "apps/v1.0.0", "apps/v1.1.0", "apps/web/v2.0.0"];

const PLAIN = ["v1.0.0", "1.1.0", "v1.1.0", "v2.0.0-beta.1", "latest"];

describe("resolution over an item's tags", () => {
	it("reads a mixed list at the default path exactly as its plain tags alone", () => {
		const plain = AGENTIC.slice(0, 5);
		expect(normalizeTags(AGENTIC)).toEqual(normalizeTags(plain));
		expect(resolveVersion("^0.2.4", AGENTIC)).toEqual({
			tag: "v0.2.8",
			version: "0.2.8",
		});
		expect(resolveLatestVersion(AGENTIC)).toEqual({
			tag: "v0.2.8",
			version: "0.2.8",
		});
		expect(newerTags(AGENTIC, "v0.2.6")).toEqual(["v0.2.7", "v0.2.8"]);
	});

	it.each([
		"",
		"laravel",
		"apps/web/x",
	])("reads a plain-only list at path %j exactly as today", (path) => {
		expect(normalizeTags(PLAIN, path)).toEqual(
			new Map([
				["1.0.0", "v1.0.0"],
				["1.1.0", "v1.1.0"],
				["2.0.0-beta.1", "v2.0.0-beta.1"],
			]),
		);
		expect(resolveVersion("^1.0", PLAIN, path)).toEqual({
			tag: "v1.1.0",
			version: "1.1.0",
		});
		expect(resolveLatestVersion(PLAIN, path)).toEqual({
			tag: "v1.1.0",
			version: "1.1.0",
		});
		expect(newerTags(PLAIN, "v1.0.0", path)).toEqual([
			"v1.1.0",
			"v2.0.0-beta.1",
		]);
	});

	it("keys a releasable's folder tags and its history by the version inside each", () => {
		expect(normalizeTags(NESTED, "apps/other")).toEqual(
			new Map([
				["0.1.0", "v0.1.0"],
				["1.0.0", "apps/v1.0.0"],
				["1.1.0", "apps/v1.1.0"],
			]),
		);
	});

	it("keeps the v form of two history tags holding one version, as the plain reading does", () => {
		const tags = ["0.2.8", "v0.2.8", "go/v0.3.0"];
		expect(normalizeTags(tags, "go")).toEqual(
			new Map([
				["0.2.8", "v0.2.8"],
				["0.3.0", "go/v0.3.0"],
			]),
		);
		expect(normalizeTags(tags, "go").get("0.2.8")).toBe(
			normalizeTags(tags).get("0.2.8"),
		);
	});

	it.each([
		["apps/web/x", "apps/web/v2.0.0"],
		["apps/other", "apps/v1.1.0"],
		["apps", "apps/v1.1.0"],
		["", "v0.1.0"],
	])("resolves path %j over its releasable's tags, to %s", (path, tag) => {
		expect(resolveLatestVersion(NESTED, path)?.tag).toBe(tag);
		expect(resolveVersion("*", NESTED, path)?.tag).toBe(tag);
	});

	it("matches a constraint among the item's folder tags and its history", () => {
		expect(resolveVersion("^0.2.8", AGENTIC, "laravel")).toEqual({
			tag: "laravel/v0.2.9",
			version: "0.2.9",
		});
		expect(
			resolveVersion("^0.2.8", AGENTIC, "laravel/skills/eloquent"),
		).toEqual({ tag: "laravel/v0.2.9", version: "0.2.9" });
		expect(resolveVersion("^0.2.8", AGENTIC, "go")).toEqual({
			tag: "v0.2.8",
			version: "0.2.8",
		});
		expect(resolveVersion("^0.3.0", AGENTIC, "go")).toEqual({
			tag: "go/v0.3.0",
			version: "0.3.0",
		});
		expect(resolveVersion("^0.2.9", AGENTIC, "go")).toBeNull();
		expect(resolveVersion("^0.2.8", AGENTIC, "nuxt")).toEqual({
			tag: "v0.2.8",
			version: "0.2.8",
		});
	});
});

describe("newerTags", () => {
	it("orders by version, not by the list's order", () => {
		expect(
			newerTags(["v0.10.0", "v0.2.0", "v0.9.0", "v0.1.0"], "v0.2.0"),
		).toEqual(["v0.9.0", "v0.10.0"]);
	});

	it("tells a plain pin whose folder has since gained tags of the folder's", () => {
		expect(newerTags(AGENTIC, "v0.2.8", "laravel")).toEqual(["laravel/v0.2.9"]);
		expect(newerTags(AGENTIC, "v0.2.8", "go")).toEqual(["go/v0.3.0"]);
	});

	it("tells a pin in a folder's history of the history after it and the folder's tags", () => {
		expect(newerTags(AGENTIC, "v0.2.7", "go")).toEqual(["v0.2.8", "go/v0.3.0"]);
		expect(newerTags(AGENTIC, "v0.2.7", "laravel")).toEqual([
			"v0.2.8",
			"laravel/v0.2.9",
		]);
	});

	it("never tells a folder's pin of a plain tag at or above its lowest folder version", () => {
		expect(
			newerTags(["v0.2.8", "laravel/v0.2.9", "v0.3.0"], "v0.2.8", "laravel"),
		).toEqual(["laravel/v0.2.9"]);
	});

	it("tells a folder pin of its folder's newer tags", () => {
		expect(
			newerTags(
				["laravel/v0.2.9", "laravel/v0.3.0", "v0.4.0"],
				"laravel/v0.2.9",
				"laravel",
			),
		).toEqual(["laravel/v0.3.0"]);
	});

	it("tells a pin at another folder's tag of its item's tags at or above that version", () => {
		expect(newerTags(AGENTIC, "laravel/v0.2.9", "nuxt")).toEqual([]);
		expect(
			newerTags([...AGENTIC, "v0.2.9", "v0.3.0"], "laravel/v0.2.9", "nuxt"),
		).toEqual(["v0.2.9", "v0.3.0"]);
		expect(newerTags(AGENTIC, "laravel/v0.2.9", "go")).toEqual(["go/v0.3.0"]);
		expect(
			newerTags([...AGENTIC, "go/v0.2.9"], "laravel/v0.2.9", "go"),
		).toEqual(["go/v0.2.9", "go/v0.3.0"]);
	});

	it("tells a pin at its own folder's tag only of greater versions", () => {
		expect(newerTags(AGENTIC, "laravel/v0.2.9", "laravel")).toEqual([]);
		expect(
			newerTags(AGENTIC, "laravel/v0.2.9", "laravel/skills/eloquent"),
		).toEqual([]);
	});

	it("is none for a pin at the newest version", () => {
		expect(newerTags(AGENTIC, "v0.2.8", "nuxt")).toEqual([]);
	});

	it("is none for a pin with no version inside that the list doesn't hold", () => {
		expect(newerTags(AGENTIC, "main", "laravel")).toEqual([]);
		expect(newerTags(AGENTIC, "laravel/0.2.9", "laravel")).toEqual([]);
	});

	it("tells a pin with no version inside of the tags listed after it, folder tags left out", () => {
		expect(
			newerTags(
				["v1", "v4", "laravel/v0.2.9", "v5", "release-1", "v5.0.0"],
				"v4",
			),
		).toEqual(["v5", "release-1", "v5.0.0"]);
	});

	it("counts a pin no longer in the list by the version inside it", () => {
		expect(newerTags(["v1.1.0", "v1.2.0"], "v1.0.0")).toEqual([
			"v1.1.0",
			"v1.2.0",
		]);
	});

	it("never holds a tag with no version inside", () => {
		expect(
			newerTags(["v1.0.0", "latest", "v1.1.0", "nightly"], "v1.0.0"),
		).toEqual(["v1.1.0"]);
	});
});

describe("isVersionTag", () => {
	it("recognises a v-prefixed semver tag", () => {
		expect(isVersionTag("v2.0.0")).toBe(true);
	});

	it("recognises a bare semver tag", () => {
		expect(isVersionTag("1.4.2")).toBe(true);
	});

	it("recognises a pre-release tag", () => {
		expect(isVersionTag("v2.0.0-beta.1")).toBe(true);
	});

	it("rejects a branch name", () => {
		expect(isVersionTag("main")).toBe(false);
	});

	it("rejects null (HEAD-tracking or local install)", () => {
		expect(isVersionTag(null)).toBe(false);
	});

	it("rejects a non-version arbitrary tag", () => {
		expect(isVersionTag("release-candidate")).toBe(false);
	});

	it.each([
		"laravel/v0.2.9",
		"tools/vite/v1.0.0",
	])("recognises the folder tag %s", (tag) => {
		expect(isVersionTag(tag)).toBe(true);
	});

	it.each([
		"laravel/0.2.9",
		"web-v1.4.0",
	])("rejects %s, neither plain nor folder tag", (tag) => {
		expect(isVersionTag(tag)).toBe(false);
	});
});

describe("newestTag", () => {
	it("returns the last element of an ascending (oldest-first) list", () => {
		expect(newestTag(["v1.0.0", "v1.1.0", "v2.0.0"])).toBe("v2.0.0");
	});

	it("returns the only element of a single-item list", () => {
		expect(newestTag(["v1.4.2"])).toBe("v1.4.2");
	});

	it("matches the reverse-first-element idiom it replaces", () => {
		const tags = ["1.0.0", "1.2.0", "1.2.3", "1.3.0"];
		expect(newestTag(tags)).toBe([...tags].reverse()[0]);
	});
});

const OLD_A = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const NEW = "9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e";

describe("versionMove", () => {
	it("moves between the tags when both refs are semver tags and the ref moved", () => {
		expect(
			versionMove({
				oldRef: "v1.2.3",
				newRef: "v1.3.0",
				oldCommit: OLD_A,
				newCommit: NEW,
			}),
		).toEqual({ from: "v1.2.3", to: "v1.3.0" });
	});

	it("moves between the tags from a plain tag to a folder tag", () => {
		expect(
			versionMove({
				oldRef: "v0.2.8",
				newRef: "laravel/v0.2.9",
				oldCommit: OLD_A,
				newCommit: NEW,
			}),
		).toEqual({ from: "v0.2.8", to: "laravel/v0.2.9" });
		expect(
			formatVersionMove({
				oldRef: "v0.2.8",
				newRef: "laravel/v0.2.9",
				oldCommit: OLD_A,
				newCommit: NEW,
			}),
		).toBe("v0.2.8 -> laravel/v0.2.9");
	});

	it.each([
		["a v4 branch (clean() null)", "v4", "v4"],
		["a v4.0.0 branch whose commit alone moved", "v4.0.0", "v4.0.0"],
		["a branch", "main", "main"],
		["HEAD", null, null],
		["a tag moving to a branch", "v1.0.0", "main"],
	])("moves between short hashes for %s", (_, oldRef, newRef) => {
		expect(
			versionMove({ oldRef, newRef, oldCommit: OLD_A, newCommit: NEW }),
		).toEqual({ from: "1a2b3c4", to: "9f8e7d6" });
	});

	it("starts from unknown for a null old commit on the hash path", () => {
		expect(
			versionMove({
				oldRef: null,
				newRef: null,
				oldCommit: null,
				newCommit: NEW,
			}),
		).toEqual({ from: "unknown", to: "9f8e7d6" });
	});
});

describe("formatVersionMove", () => {
	it("words the move with the ASCII arrow, tags or hashes as versionMove decides", () => {
		expect(
			formatVersionMove({
				oldRef: "v1.2.3",
				newRef: "v1.3.0",
				oldCommit: OLD_A,
				newCommit: NEW,
			}),
		).toBe("v1.2.3 -> v1.3.0");
		expect(
			formatVersionMove({
				oldRef: "main",
				newRef: "main",
				oldCommit: OLD_A,
				newCommit: NEW,
			}),
		).toBe("1a2b3c4 -> 9f8e7d6");
	});
});

describe("moveTarget", () => {
	it("is the new ref when it's a tag, else the short new commit", () => {
		expect(moveTarget("v1.3.0", NEW)).toBe("v1.3.0");
		expect(moveTarget("main", NEW)).toBe("9f8e7d6");
		expect(moveTarget(null, NEW)).toBe("9f8e7d6");
	});

	it("is a folder tag as stored", () => {
		expect(moveTarget("laravel/v0.2.9", NEW)).toBe("laravel/v0.2.9");
	});
});

describe("intentMeta", () => {
	it("is the constraint or ref a group tracks, HEAD when it tracks none", () => {
		expect(intentMeta("^1.2.3")).toBe("^1.2.3");
		expect(intentMeta("main")).toBe("main");
		expect(intentMeta(null)).toBe("HEAD");
	});
});
