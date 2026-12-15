import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { categorizeMember, checkForUpdate } from "../src/update-check.js";
import { makeEntry } from "./helpers/factories.js";
import {
	buildTagsOutput,
	mockExecFile,
	mockExecFileFailingFirst,
	SSH_REFUSAL,
	settle,
} from "./helpers/git-mocks.js";

vi.mock("node:child_process");

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const SHA_D = "d".repeat(40);
const SHA_E = "e".repeat(40);

beforeEach(() => {
	vi.restoreAllMocks();
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("checkForUpdate — constrained entries", () => {
	describe("constrained-update-available", () => {
		it("returns constrained-update-available when newer tag exists within constraint bounds", async () => {
			const tagsOutput = buildTagsOutput([
				{ sha: SHA_B, tag: "v1.0.0" },
				{ sha: SHA_C, tag: "v1.1.0" },
				{ sha: SHA_D, tag: "v1.2.0" },
			]);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, tagsOutput, "");
			});

			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				constraint: "^1.0",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-update-available",
				tag: "v1.2.0",
				commit: SHA_D,
				latestOverall: null,
			});
		});

		it("includes latestOverall when absolute latest exceeds within-constraint best", async () => {
			const tagsOutput = buildTagsOutput([
				{ sha: SHA_B, tag: "v1.0.0" },
				{ sha: SHA_C, tag: "v1.1.0" },
				{ sha: SHA_D, tag: "v2.0.0" },
			]);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, tagsOutput, "");
			});

			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				constraint: "^1.0",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-update-available",
				tag: "v1.1.0",
				commit: SHA_C,
				latestOverall: "v2.0.0",
			});
		});

		it("gives an annotated tag's commit, from its peeled line, not the tag object", async () => {
			const tagsOutput = [
				`${SHA_B}\trefs/tags/v1.0.0`,
				`${SHA_C}\trefs/tags/v1.1.0`,
				`${SHA_D}\trefs/tags/v1.1.0^{}`,
			].join("\n");
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, `${tagsOutput}\n`, "");
			});

			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				constraint: "^1.0",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toMatchObject({
				status: "constrained-update-available",
				tag: "v1.1.0",
				commit: SHA_D,
			});
		});
	});

	describe("an entry's own tags", () => {
		const FOLDER_TAGS = buildTagsOutput([
			{ sha: SHA_A, tag: "v0.2.8" },
			{ sha: SHA_B, tag: "laravel/v0.2.9" },
			{ sha: SHA_C, tag: "go/v0.2.9" },
			{ sha: SHA_D, tag: "go/v0.3.0" },
		]);

		function listingFolderTags(): void {
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, FOLDER_TAGS, "");
			});
		}

		it("resolves an entry under a folder released on its own over that folder's tags", async () => {
			listingFolderTags();
			const entry = makeEntry({
				ref: "v0.2.8",
				commit: SHA_A,
				constraint: "^0.2.8",
				sourceSubpath: "laravel/skills/eloquent",
			});

			const result = await checkForUpdate("owner/repo/eloquent", entry);

			expect(result).toEqual({
				status: "constrained-update-available",
				tag: "laravel/v0.2.9",
				commit: SHA_B,
				latestOverall: null,
			});
		});

		it("names the newer version outside the range from the entry's own tags", async () => {
			listingFolderTags();
			const entry = makeEntry({
				ref: "v0.2.8",
				commit: SHA_A,
				constraint: "^0.2.8",
			});

			expect(await checkForUpdate("owner/repo/go", entry)).toEqual({
				status: "constrained-update-available",
				tag: "go/v0.2.9",
				commit: SHA_C,
				latestOverall: "go/v0.3.0",
			});
			expect(await checkForUpdate("owner/repo/nuxt", entry)).toEqual({
				status: "constrained-up-to-date",
				latestOverall: null,
			});
		});
	});

	describe("the newer version outside the range", () => {
		it("is none where the newest stable version is below the range's match", async () => {
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(
					null,
					buildTagsOutput([
						{ sha: SHA_B, tag: "v2.0.0-beta.1" },
						{ sha: SHA_C, tag: "v2.0.0-beta.2" },
						{ sha: SHA_D, tag: "v1.5.0" },
					]),
					"",
				);
			});
			const entry = makeEntry({
				ref: "v2.0.0-beta.1",
				commit: SHA_B,
				constraint: "^2.0.0-beta.1",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-update-available",
				tag: "v2.0.0-beta.2",
				commit: SHA_C,
				latestOverall: null,
			});
		});
	});

	describe("never a downgrade", () => {
		const TARGET = {
			kind: "constrained" as const,
			tag: "v1.4.0",
			commit: SHA_D,
			latestOverall: "v2.0.0",
		};

		it("finds a member above its target's version up to date", () => {
			const entry = makeEntry({ ref: "v1.5.0", constraint: "^1.0" });

			expect(categorizeMember(entry, TARGET)).toEqual({
				status: "constrained-up-to-date",
				latestOverall: "v2.0.0",
			});
		});

		it("finds a member at its target's version in another form up to date", () => {
			const entry = makeEntry({ ref: "1.4.0", constraint: "^1.0" });

			expect(categorizeMember(entry, TARGET).status).toBe(
				"constrained-up-to-date",
			);
		});

		it("moves a member at a plain tag to its folder's first tag above it", () => {
			const entry = makeEntry({ ref: "v0.2.8", constraint: "^0.2.8" });

			expect(
				categorizeMember(entry, {
					kind: "constrained",
					tag: "laravel/v0.2.9",
					commit: SHA_B,
					latestOverall: null,
				}),
			).toEqual({
				status: "constrained-update-available",
				tag: "laravel/v0.2.9",
				commit: SHA_B,
				latestOverall: null,
			});
		});
	});

	describe("constrained-up-to-date", () => {
		it("returns constrained-up-to-date when current ref is best within constraint", async () => {
			const tagsOutput = buildTagsOutput([
				{ sha: SHA_B, tag: "v1.0.0" },
				{ sha: SHA_C, tag: "v1.1.0" },
			]);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, tagsOutput, "");
			});

			const entry = makeEntry({
				ref: "v1.1.0",
				commit: SHA_C,
				constraint: "^1.0",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-up-to-date",
				latestOverall: null,
			});
		});

		it("includes latestOverall when up-to-date but newer version outside constraint", async () => {
			const tagsOutput = buildTagsOutput([
				{ sha: SHA_B, tag: "v1.0.0" },
				{ sha: SHA_C, tag: "v1.1.0" },
				{ sha: SHA_D, tag: "v2.0.0" },
				{ sha: SHA_E, tag: "v3.0.0" },
			]);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, tagsOutput, "");
			});

			const entry = makeEntry({
				ref: "v1.1.0",
				commit: SHA_C,
				constraint: "^1.0",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-up-to-date",
				latestOverall: "v3.0.0",
			});
		});
	});

	describe("constrained-no-match", () => {
		it("returns constrained-no-match when no tags satisfy constraint", async () => {
			const tagsOutput = buildTagsOutput([
				{ sha: SHA_B, tag: "v1.0.0" },
				{ sha: SHA_C, tag: "v1.1.0" },
			]);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, tagsOutput, "");
			});

			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				constraint: "^3.0",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-no-match",
			});
		});
	});

	describe("pre-1.0 caret semantics", () => {
		it("correctly handles ^0.2.3 (minor is breaking boundary)", async () => {
			const tagsOutput = buildTagsOutput([
				{ sha: SHA_B, tag: "v0.2.3" },
				{ sha: SHA_C, tag: "v0.2.5" },
				{ sha: SHA_D, tag: "v0.3.0" },
			]);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, tagsOutput, "");
			});

			const entry = makeEntry({
				ref: "v0.2.3",
				commit: SHA_B,
				constraint: "^0.2.3",
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "constrained-update-available",
				tag: "v0.2.5",
				commit: SHA_C,
				latestOverall: "v0.3.0",
			});
		});
	});

	describe("non-constrained entries unaffected", () => {
		it("routes tag ref without constraint through existing tag check", async () => {
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, `${SHA_B}\trefs/tags/v1.0.0\n`, "");
			});

			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				// no constraint field
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({ status: "up-to-date" });
		});

		it("routes branch ref without constraint through existing branch check", async () => {
			const remoteSha = "b".repeat(40);
			mockExecFile((_cmd, _args, _opts, cb) => {
				cb(null, `${remoteSha}\trefs/heads/main\n`, "");
			});

			const entry = makeEntry({
				ref: "main",
				commit: SHA_A,
			});

			const result = await checkForUpdate("owner/repo", entry);

			expect(result).toEqual({
				status: "update-available",
				remoteCommit: remoteSha,
			});
		});
	});

	describe("error handling", () => {
		it("returns check-failed when ls-remote errors for constrained entry", async () => {
			mockExecFile((_cmd, _args, _opts, cb) => {
				const err = Object.assign(new Error("network error"), {
					stderr: "network error",
				});
				cb(err, "", "network error");
			});

			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				constraint: "^1.0",
			});

			const result = await settle(checkForUpdate("owner/repo", entry));

			expect(result).toEqual({
				status: "check-failed",
				reason: "network error",
			});
		});

		it("passes when the tag list succeeds on its second attempt", async () => {
			mockExecFileFailingFirst(
				1,
				SSH_REFUSAL,
				buildTagsOutput([
					{ sha: SHA_B, tag: "v1.0.0" },
					{ sha: SHA_C, tag: "v1.1.0" },
				]),
			);
			const entry = makeEntry({
				ref: "v1.0.0",
				commit: SHA_B,
				constraint: "^1.0",
			});

			const result = await settle(checkForUpdate("owner/repo", entry));

			expect(result).toEqual({
				status: "constrained-update-available",
				tag: "v1.1.0",
				commit: SHA_C,
				latestOverall: null,
			});
		});
	});
});
