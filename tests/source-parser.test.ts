import {
	mkdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
} from "vitest";
import {
	addSourceFor,
	buildParsedSourceFromKey,
	deriveCloneUrlFromKey,
	entryItemPath,
	keySubpath,
	localSourceRoot,
	locateSource,
	memberName,
	type ParsedSource,
	parseSource,
	repoFromKey,
	resolveCloneUrl,
	resolveGuardedSourceDir,
} from "../src/source-parser.js";

describe("parseSource", () => {
	it("parses owner/repo into structured source with null ref", async () => {
		const result = await parseSource("owner/repo");
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: null,
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("parses owner/repo@ref with tag ref", async () => {
		const result = await parseSource("owner/repo@v2.0");
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: "v2.0",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("parses owner/repo@ref with branch name ref", async () => {
		const result = await parseSource("owner/repo@main");
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: "main",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("returns manifestKey as owner/repo", async () => {
		const result = await parseSource("alice/my-skills@v1.0");
		expect(result.manifestKey).toBe("alice/my-skills");
	});

	it("trims whitespace from input", async () => {
		const result = await parseSource("  owner/repo  ");
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: null,
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("throws for missing owner segment (bare repo name)", async () => {
		await expect(parseSource("repo")).rejects.toThrow(
			/must be in owner\/repo\[\/path\] format/,
		);
	});

	it("treats leading slash as local path (not GitHub shorthand)", async () => {
		// /repo is now detected as a local path, not owner/repo with empty owner
		await expect(parseSource("/repo")).rejects.toThrow(
			/Path \/repo does not exist or is not a directory/,
		);
	});

	it("throws for empty repo (trailing slash)", async () => {
		await expect(parseSource("owner/")).rejects.toThrow(/repo cannot be empty/);
	});

	it("throws for empty ref after @ symbol", async () => {
		await expect(parseSource("owner/repo@")).rejects.toThrow(
			/ref cannot be empty/,
		);
	});

	describe("owner/repo/path shorthand", () => {
		it("reads the segments after owner/repo as the start path, keyed by owner/repo", async () => {
			const result = await parseSource("leeovery/agentic-skills/laravel");
			expect(result).toEqual({
				type: "github-shorthand",
				owner: "leeovery",
				repo: "agentic-skills",
				ref: null,
				constraint: null,
				manifestKey: "leeovery/agentic-skills",
				cloneUrl: "https://github.com/leeovery/agentic-skills.git",
				startPath: "laravel",
			});
		});

		it("keeps a nested path whole", async () => {
			const result = await parseSource("owner/repo/skills/react/hooks");
			expect(result).toMatchObject({ startPath: "skills/react/hooks" });
		});

		it("takes a constraint after the path", async () => {
			const result = await parseSource("owner/repo/sub/path@^1.0");
			expect(result).toMatchObject({
				startPath: "sub/path",
				ref: null,
				constraint: "^1.0",
				manifestKey: "owner/repo",
			});
		});

		it("takes a ref after the path", async () => {
			const result = await parseSource("owner/repo/sub@v2.0.0");
			expect(result).toMatchObject({
				startPath: "sub",
				ref: "v2.0.0",
				constraint: null,
			});
		});

		it("treats a trailing slash after the repo as no path", async () => {
			const result = await parseSource("owner/repo/");
			expect(result).not.toHaveProperty("startPath");
		});

		it("drops trailing slashes from the path", async () => {
			const result = await parseSource("owner/repo/laravel//");
			expect(result).toMatchObject({ startPath: "laravel" });
		});

		it("still validates a constraint given after a path", async () => {
			await expect(parseSource("owner/repo/sub@^not-valid")).rejects.toThrow(
				/invalid version constraint/,
			);
		});
	});

	it("throws for empty string input", async () => {
		await expect(parseSource("")).rejects.toThrow(/source cannot be empty/);
	});

	it("handles ref containing special characters (e.g., v2.0.0-beta.1)", async () => {
		const result = await parseSource("owner/repo@v2.0.0-beta.1");
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: "v2.0.0-beta.1",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("splits on first @ only - ref can contain @ characters", async () => {
		const result = await parseSource("owner/repo@feat@special");
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: "feat@special",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	describe("HTTPS URL sources", () => {
		it("parses GitHub HTTPS URL with owner/repo", async () => {
			const result = await parseSource("https://github.com/owner/repo");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("parses GitLab HTTPS URL", async () => {
			const result = await parseSource("https://gitlab.com/org/project");
			expect(result).toEqual({
				type: "https-url",
				owner: "org",
				repo: "project",
				ref: null,
				constraint: null,
				manifestKey: "org/project",
				cloneUrl: "https://gitlab.com/org/project.git",
			});
		});

		it("parses Bitbucket HTTPS URL", async () => {
			const result = await parseSource("https://bitbucket.org/team/tools");
			expect(result).toEqual({
				type: "https-url",
				owner: "team",
				repo: "tools",
				ref: null,
				constraint: null,
				manifestKey: "team/tools",
				cloneUrl: "https://bitbucket.org/team/tools.git",
			});
		});

		it("parses HTTPS URL with @ref suffix", async () => {
			const result = await parseSource("https://github.com/owner/repo@v1.0");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: "v1.0",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("parses HTTPS URL with branch ref", async () => {
			const result = await parseSource("https://gitlab.com/org/project@main");
			expect(result).toEqual({
				type: "https-url",
				owner: "org",
				repo: "project",
				ref: "main",
				constraint: null,
				manifestKey: "org/project",
				cloneUrl: "https://gitlab.com/org/project.git",
			});
		});

		it("strips trailing slash from URL", async () => {
			const result = await parseSource("https://github.com/owner/repo/");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("strips .git suffix from repo in URL", async () => {
			const result = await parseSource("https://github.com/owner/repo.git");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("strips both trailing slash and .git suffix", async () => {
			const result = await parseSource("https://github.com/owner/repo.git/");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("strips .git suffix before extracting ref", async () => {
			const result = await parseSource(
				"https://github.com/owner/repo.git@v2.0",
			);
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: "v2.0",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("manifestKey is host-independent (owner/repo only)", async () => {
			const github = await parseSource("https://github.com/owner/repo");
			const gitlab = await parseSource("https://gitlab.com/owner/repo");
			expect(github.manifestKey).toBe("owner/repo");
			expect(gitlab.manifestKey).toBe("owner/repo");
		});

		it("trims whitespace from HTTPS URL input", async () => {
			const result = await parseSource("  https://github.com/owner/repo  ");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
			});
		});

		it("throws for HTTPS URL with no path segments", async () => {
			await expect(parseSource("https://github.com")).rejects.toThrow();
		});

		it("throws for HTTPS URL with single path segment", async () => {
			await expect(parseSource("https://github.com/owner")).rejects.toThrow();
		});

		it("throws for HTTPS URL with empty ref after @", async () => {
			await expect(
				parseSource("https://github.com/owner/repo@"),
			).rejects.toThrow(/ref cannot be empty/);
		});

		it("supports self-hosted git hosts", async () => {
			const result = await parseSource(
				"https://git.mycompany.com/team/project",
			);
			expect(result).toEqual({
				type: "https-url",
				owner: "team",
				repo: "project",
				ref: null,
				constraint: null,
				manifestKey: "team/project",
				cloneUrl: "https://git.mycompany.com/team/project.git",
			});
		});

		describe("a login before the host", () => {
			it("keeps the login in the host and the clone URL", async () => {
				const result = await parseSource("https://user@gitlab.com/acme/skills");
				expect(result).toEqual({
					type: "https-url",
					owner: "acme",
					repo: "skills",
					ref: null,
					constraint: null,
					manifestKey: "acme/skills",
					cloneUrl: "https://user@gitlab.com/acme/skills.git",
				});
			});

			it("reads only an @ after the host as the ref", async () => {
				const result = await parseSource("https://user@host/owner/repo@v1");
				expect(result).toEqual({
					type: "https-url",
					owner: "owner",
					repo: "repo",
					ref: "v1",
					constraint: null,
					manifestKey: "owner/repo",
					cloneUrl: "https://user@host/owner/repo.git",
				});
			});

			it("takes a start path and constraint after the host", async () => {
				const result = await parseSource(
					"https://user@gitlab.com/acme/skills.git/tools/lint@^1.2",
				);
				expect(result).toEqual({
					type: "https-url",
					owner: "acme",
					repo: "skills",
					ref: null,
					constraint: "^1.2",
					manifestKey: "acme/skills",
					cloneUrl: "https://user@gitlab.com/acme/skills.git",
					startPath: "tools/lint",
				});
			});

			it("still needs owner/repo after the host", async () => {
				await expect(
					parseSource("https://user@gitlab.com/acme"),
				).rejects.toThrow(/invalid HTTPS URL/);
			});
		});
	});

	describe("SSH URL sources", () => {
		it("parses git@github.com:owner/repo.git without ref", async () => {
			const result = await parseSource("git@github.com:owner/repo.git");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});

		it("parses git@github.com:owner/repo.git@v1.0 with tag ref", async () => {
			const result = await parseSource("git@github.com:owner/repo.git@v1.0");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: "v1.0",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});

		it("parses SSH URL with branch ref", async () => {
			const result = await parseSource("git@github.com:owner/repo.git@main");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: "main",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});

		it("handles missing .git suffix by adding it to cloneUrl", async () => {
			const result = await parseSource("git@github.com:owner/repo");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});

		it("handles missing .git suffix with ref", async () => {
			const result = await parseSource("git@github.com:owner/repo@v2.0");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: "v2.0",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});

		it("supports non-GitHub hosts (GitLab)", async () => {
			const result = await parseSource("git@gitlab.com:org/project.git");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "org",
				repo: "project",
				ref: null,
				constraint: null,
				manifestKey: "org/project",
				cloneUrl: "git@gitlab.com:org/project.git",
			});
		});

		it("supports non-GitHub hosts (Bitbucket)", async () => {
			const result = await parseSource("git@bitbucket.org:team/tools.git@v3.0");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "team",
				repo: "tools",
				ref: "v3.0",
				constraint: null,
				manifestKey: "team/tools",
				cloneUrl: "git@bitbucket.org:team/tools.git",
			});
		});

		it("supports self-hosted git hosts", async () => {
			const result = await parseSource(
				"git@git.mycompany.com:team/project.git",
			);
			expect(result).toEqual({
				type: "ssh-url",
				owner: "team",
				repo: "project",
				ref: null,
				constraint: null,
				manifestKey: "team/project",
				cloneUrl: "git@git.mycompany.com:team/project.git",
			});
		});

		it("manifestKey is owner/repo regardless of host", async () => {
			const github = await parseSource("git@github.com:owner/repo.git");
			const gitlab = await parseSource("git@gitlab.com:owner/repo.git");
			expect(github.manifestKey).toBe("owner/repo");
			expect(gitlab.manifestKey).toBe("owner/repo");
		});

		it("trims whitespace from SSH URL input", async () => {
			const result = await parseSource("  git@github.com:owner/repo.git  ");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});

		it("throws for malformed SSH URL missing colon", async () => {
			await expect(
				parseSource("git@github.com/owner/repo.git"),
			).rejects.toThrow(/invalid SSH URL/);
		});

		it("throws for malformed SSH URL missing owner/repo path", async () => {
			await expect(parseSource("git@github.com:")).rejects.toThrow(
				/invalid SSH URL/,
			);
		});

		it("throws for malformed SSH URL with only owner (no repo)", async () => {
			await expect(parseSource("git@github.com:owner")).rejects.toThrow(
				/invalid SSH URL/,
			);
		});

		it("throws for SSH URL with empty ref after @", async () => {
			await expect(
				parseSource("git@github.com:owner/repo.git@"),
			).rejects.toThrow(/ref cannot be empty/);
		});

		it("handles ref with special characters", async () => {
			const result = await parseSource(
				"git@github.com:owner/repo.git@v2.0.0-beta.1",
			);
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: "v2.0.0-beta.1",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
			});
		});
	});

	describe("URLs with a path inside the repo", () => {
		it("takes owner and repo from the first two HTTPS segments, the rest as start path", async () => {
			const result = await parseSource("https://github.com/owner/repo/laravel");
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "laravel",
				unmarked: true,
			});
		});

		it("keeps a nested HTTPS path whole, with a ref", async () => {
			const result = await parseSource(
				"https://github.com/owner/repo/skills/laravel@v1.2.0",
			);
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: "v1.2.0",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "skills/laravel",
				unmarked: true,
			});
		});

		it("strips .git from the HTTPS repo segment before a path, with a constraint", async () => {
			const result = await parseSource(
				"https://github.com/owner/repo.git/laravel/@^1.0",
			);
			expect(result).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: "^1.0",
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "laravel",
			});
		});

		it("takes owner and repo from the first two SSH segments, the rest as start path", async () => {
			const result = await parseSource("git@github.com:owner/repo/laravel");
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
				startPath: "laravel",
				unmarked: true,
			});
		});

		it("strips .git from the SSH repo segment before a path, with a ref", async () => {
			const result = await parseSource(
				"git@github.com:owner/repo.git/skills/laravel@main",
			);
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: "main",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@github.com:owner/repo.git",
				startPath: "skills/laravel",
			});
		});

		it("reads an SSH path with a constraint", async () => {
			const result = await parseSource("git@github.com:owner/repo/laravel@^2");
			expect(result).toMatchObject({
				repo: "repo",
				ref: null,
				constraint: "^2",
				startPath: "laravel",
			});
		});

		it("strips .git only as a suffix of the SSH repo segment", async () => {
			const result = await parseSource(
				"git@github.com:owner/owner.github.io.git",
			);
			expect(result).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "owner.github.io",
				ref: null,
				constraint: null,
				manifestKey: "owner/owner.github.io",
				cloneUrl: "git@github.com:owner/owner.github.io.git",
			});
		});

		it("refuses a URL whose repo segment is only .git", async () => {
			await expect(
				parseSource("https://github.com/owner/.git"),
			).rejects.toThrow(/invalid HTTPS URL/);
			await expect(parseSource("git@github.com:owner/.git")).rejects.toThrow(
				/invalid SSH URL/,
			);
		});
	});

	describe("GitLab subgroup URLs", () => {
		const subgroup = {
			owner: "group/sub",
			repo: "repo",
			manifestKey: "group/sub/repo",
		};

		it("ends an HTTPS repo at the segment ending .git", async () => {
			expect(
				await parseSource("https://gitlab.com/group/sub/repo.git"),
			).toEqual({
				type: "https-url",
				...subgroup,
				ref: null,
				constraint: null,
				cloneUrl: "https://gitlab.com/group/sub/repo.git",
			});
		});

		it("reads what follows the .git as the start path", async () => {
			expect(
				await parseSource("https://gitlab.com/group/sub/repo.git/laravel"),
			).toEqual({
				type: "https-url",
				...subgroup,
				ref: null,
				constraint: null,
				cloneUrl: "https://gitlab.com/group/sub/repo.git",
				startPath: "laravel",
			});
		});

		it("reads a constraint after the start path", async () => {
			expect(
				await parseSource("https://gitlab.com/group/sub/repo.git/laravel@^1.0"),
			).toEqual({
				type: "https-url",
				...subgroup,
				ref: null,
				constraint: "^1.0",
				cloneUrl: "https://gitlab.com/group/sub/repo.git",
				startPath: "laravel",
			});
		});

		it("ends an SSH repo at the segment ending .git", async () => {
			expect(await parseSource("git@gitlab.com:group/sub/repo.git")).toEqual({
				type: "ssh-url",
				...subgroup,
				ref: null,
				constraint: null,
				cloneUrl: "git@gitlab.com:group/sub/repo.git",
			});
			expect(
				await parseSource("git@gitlab.com:group/sub/repo.git/laravel@v1.0.0"),
			).toEqual({
				type: "ssh-url",
				...subgroup,
				ref: "v1.0.0",
				constraint: null,
				cloneUrl: "git@gitlab.com:group/sub/repo.git",
				startPath: "laravel",
			});
		});

		it("ends a tree URL's repo before GitLab's /-/", async () => {
			expect(
				await parseSource(
					"https://gitlab.com/group/sub/repo/-/tree/main/laravel",
				),
			).toEqual({
				type: "tree-url",
				...subgroup,
				ref: "main",
				constraint: null,
				cloneUrl: "https://gitlab.com/group/sub/repo.git",
				startPath: "laravel",
			});
		});

		it("ends an HTTPS repo before /-/, what follows being the start path", async () => {
			expect(
				await parseSource("https://gitlab.com/group/sub/repo/-/laravel"),
			).toMatchObject({
				...subgroup,
				cloneUrl: "https://gitlab.com/group/sub/repo.git",
				startPath: "laravel",
			});
		});

		it("ends the repo at whichever marker comes first", async () => {
			expect(
				await parseSource("https://gitlab.com/group/repo/-/tools/x.git"),
			).toMatchObject({
				owner: "group",
				repo: "repo",
				startPath: "tools/x.git",
			});
			expect(
				await parseSource("https://gitlab.com/group/sub/repo.git/-/x"),
			).toMatchObject({ ...subgroup, startPath: "-/x" });
		});

		it("takes deeper subgroups whole", async () => {
			expect(
				await parseSource("https://gitlab.com/a/b/c/repo.git/skills/go"),
			).toMatchObject({
				owner: "a/b/c",
				repo: "repo",
				manifestKey: "a/b/c/repo",
				cloneUrl: "https://gitlab.com/a/b/c/repo.git",
				startPath: "skills/go",
			});
		});

		it("reads a two-segment GitLab repo as before, marked as found by count", async () => {
			expect(
				await parseSource("https://gitlab.com/owner/repo/laravel"),
			).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://gitlab.com/owner/repo.git",
				startPath: "laravel",
				unmarked: true,
			});
			expect(
				await parseSource("https://gitlab.com/owner/repo.git/laravel"),
			).toEqual({
				type: "https-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://gitlab.com/owner/repo.git",
				startPath: "laravel",
			});
			expect(await parseSource("git@gitlab.com:owner/repo/laravel")).toEqual({
				type: "ssh-url",
				owner: "owner",
				repo: "repo",
				ref: null,
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "git@gitlab.com:owner/repo.git",
				startPath: "laravel",
				unmarked: true,
			});
		});

		it("marks no URL of two segments or fewer as unmarked", async () => {
			expect(
				await parseSource("https://gitlab.com/owner/repo"),
			).not.toHaveProperty("unmarked");
			expect(
				await parseSource("https://github.com/owner/repo/tree/main/x"),
			).not.toHaveProperty("unmarked");
		});

		it("marks a tree URL with more than two segments before /tree/ and no marker", async () => {
			expect(
				await parseSource("https://gitlab.com/group/sub/repo/tree/main/x"),
			).toMatchObject({ owner: "group", repo: "sub", unmarked: true });
		});

		it("leaves GitHub shorthand at two segments", async () => {
			expect(await parseSource("owner/repo.git/laravel")).toMatchObject({
				owner: "owner",
				repo: "repo.git",
				startPath: "laravel",
			});
		});

		it("refuses a .git or /-/ with no namespace before it", async () => {
			await expect(
				parseSource("https://gitlab.com/repo.git/laravel"),
			).rejects.toThrow(/invalid HTTPS URL/);
			await expect(
				parseSource("https://gitlab.com/repo/-/tree/main/x"),
			).rejects.toThrow(/invalid tree URL/);
		});
	});

	describe("constraint detection from source input", () => {
		describe("GitHub shorthand constraints", () => {
			it("extracts caret constraint from github shorthand", async () => {
				const result = await parseSource("owner/repo@^1.2.3");
				expect(result).toEqual({
					type: "github-shorthand",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "^1.2.3",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("extracts tilde constraint from github shorthand", async () => {
				const result = await parseSource("owner/repo@~1.2.3");
				expect(result).toEqual({
					type: "github-shorthand",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "~1.2.3",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("extracts partial caret constraint", async () => {
				const result = await parseSource("owner/repo@^1");
				expect(result).toEqual({
					type: "github-shorthand",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "^1",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("extracts partial tilde constraint", async () => {
				const result = await parseSource("owner/repo@~1.2");
				expect(result).toEqual({
					type: "github-shorthand",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "~1.2",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("preserves exact ref when no constraint prefix", async () => {
				const result = await parseSource("owner/repo@v1.2.3");
				expect(result).toEqual({
					type: "github-shorthand",
					owner: "owner",
					repo: "repo",
					ref: "v1.2.3",
					constraint: null,
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("preserves branch ref when no constraint prefix", async () => {
				const result = await parseSource("owner/repo@main");
				expect(result).toEqual({
					type: "github-shorthand",
					owner: "owner",
					repo: "repo",
					ref: "main",
					constraint: null,
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("rejects bare caret operator (^)", async () => {
				await expect(parseSource("owner/repo@^")).rejects.toThrow(
					"invalid version constraint: ^",
				);
			});

			it("rejects bare tilde operator (~)", async () => {
				await expect(parseSource("owner/repo@~")).rejects.toThrow(
					"invalid version constraint: ~",
				);
			});
		});

		describe("HTTPS URL constraints", () => {
			it("extracts constraint from HTTPS URL", async () => {
				const result = await parseSource("https://github.com/owner/repo@^1.0");
				expect(result).toEqual({
					type: "https-url",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "^1.0",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("extracts constraint from HTTPS URL with .git suffix", async () => {
				const result = await parseSource(
					"https://github.com/owner/repo.git@^1.0",
				);
				expect(result).toEqual({
					type: "https-url",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "^1.0",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});

			it("extracts tilde constraint from HTTPS URL", async () => {
				const result = await parseSource("https://github.com/owner/repo@~1.2");
				expect(result).toEqual({
					type: "https-url",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "~1.2",
					manifestKey: "owner/repo",
					cloneUrl: "https://github.com/owner/repo.git",
				});
			});
		});

		describe("SSH URL constraints", () => {
			it("extracts constraint from SSH URL with .git suffix", async () => {
				const result = await parseSource("git@github.com:owner/repo.git@^1.0");
				expect(result).toEqual({
					type: "ssh-url",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "^1.0",
					manifestKey: "owner/repo",
					cloneUrl: "git@github.com:owner/repo.git",
				});
			});

			it("extracts constraint from SSH URL without .git suffix", async () => {
				const result = await parseSource("git@github.com:owner/repo@~1.2");
				expect(result).toEqual({
					type: "ssh-url",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "~1.2",
					manifestKey: "owner/repo",
					cloneUrl: "git@github.com:owner/repo.git",
				});
			});

			it("extracts caret constraint from SSH URL without .git suffix", async () => {
				const result = await parseSource("git@github.com:owner/repo@^1.0");
				expect(result).toEqual({
					type: "ssh-url",
					owner: "owner",
					repo: "repo",
					ref: null,
					constraint: "^1.0",
					manifestKey: "owner/repo",
					cloneUrl: "git@github.com:owner/repo.git",
				});
			});
		});
	});

	describe("constraint validation", () => {
		it("rejects constraint with non-semver version (^abc)", async () => {
			await expect(parseSource("owner/repo@^abc")).rejects.toThrow(
				"invalid version constraint: ^abc",
			);
		});

		it("rejects constraint with too many segments (^1.2.3.4)", async () => {
			await expect(parseSource("owner/repo@^1.2.3.4")).rejects.toThrow(
				"invalid version constraint: ^1.2.3.4",
			);
		});

		it("accepts valid partial caret constraint (^1)", async () => {
			const result = await parseSource("owner/repo@^1");
			expect(result.constraint).toBe("^1");
			expect(result.ref).toBeNull();
		});

		it("accepts valid partial caret constraint (^1.2)", async () => {
			const result = await parseSource("owner/repo@^1.2");
			expect(result.constraint).toBe("^1.2");
			expect(result.ref).toBeNull();
		});

		it("accepts valid full caret constraint (^1.2.3)", async () => {
			const result = await parseSource("owner/repo@^1.2.3");
			expect(result.constraint).toBe("^1.2.3");
			expect(result.ref).toBeNull();
		});

		it("accepts valid partial tilde constraint (~1)", async () => {
			const result = await parseSource("owner/repo@~1");
			expect(result.constraint).toBe("~1");
			expect(result.ref).toBeNull();
		});

		it("accepts valid partial tilde constraint (~1.2)", async () => {
			const result = await parseSource("owner/repo@~1.2");
			expect(result.constraint).toBe("~1.2");
			expect(result.ref).toBeNull();
		});

		it("accepts valid full tilde constraint (~1.2.3)", async () => {
			const result = await parseSource("owner/repo@~1.2.3");
			expect(result.constraint).toBe("~1.2.3");
			expect(result.ref).toBeNull();
		});

		it("accepts pre-1.0 caret constraint (^0.2.3)", async () => {
			const result = await parseSource("owner/repo@^0.2.3");
			expect(result.constraint).toBe("^0.2.3");
			expect(result.ref).toBeNull();
		});

		it("rejects constraint on HTTPS URL with invalid version", async () => {
			await expect(
				parseSource("https://github.com/owner/repo@^abc"),
			).rejects.toThrow("invalid version constraint: ^abc");
		});

		it("rejects constraint on SSH URL with invalid version", async () => {
			await expect(
				parseSource("git@github.com:owner/repo.git@^abc"),
			).rejects.toThrow("invalid version constraint: ^abc");
		});
	});

	describe("GitHub shorthand still works (no regression)", () => {
		it("simple owner/repo still returns github-shorthand type", async () => {
			const result = await parseSource("owner/repo");
			expect(result.type).toBe("github-shorthand");
		});

		it("owner/repo@ref still returns github-shorthand type", async () => {
			const result = await parseSource("owner/repo@v1.0");
			expect(result.type).toBe("github-shorthand");
		});
	});

	describe("HTTPS URL sources still work (no regression)", () => {
		it("HTTPS URL still returns https-url type", async () => {
			const result = await parseSource("https://github.com/owner/repo");
			expect(result.type).toBe("https-url");
		});

		it("HTTPS URL with ref still returns https-url type", async () => {
			const result = await parseSource("https://github.com/owner/repo@v1.0");
			expect(result.type).toBe("https-url");
		});
	});

	describe("tree URL sources", () => {
		it("parses tree URL with branch ref", async () => {
			const result = await parseSource(
				"https://github.com/owner/repo/tree/main/plugin-name",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "owner",
				repo: "repo",
				ref: "main",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "plugin-name",
			});
		});

		it("parses tree URL with tag ref", async () => {
			const result = await parseSource(
				"https://github.com/owner/repo/tree/v2.0/my-plugin",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "owner",
				repo: "repo",
				ref: "v2.0",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "my-plugin",
			});
		});

		it("parses tree URL with a nested path", async () => {
			const result = await parseSource(
				"https://github.com/owner/repo/tree/develop/nested/plugin",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "owner",
				repo: "repo",
				ref: "develop",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "nested/plugin",
			});
		});

		it("parses tree URL from non-GitHub host", async () => {
			const result = await parseSource(
				"https://gitlab.com/org/project/tree/main/my-skill",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "org",
				repo: "project",
				ref: "main",
				constraint: null,
				manifestKey: "org/project",
				cloneUrl: "https://gitlab.com/org/project.git",
				startPath: "my-skill",
			});
		});

		it("parses tree URL from self-hosted git host", async () => {
			const result = await parseSource(
				"https://git.mycompany.com/team/tools/tree/main/helper",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "team",
				repo: "tools",
				ref: "main",
				constraint: null,
				manifestKey: "team/tools",
				cloneUrl: "https://git.mycompany.com/team/tools.git",
				startPath: "helper",
			});
		});

		it("throws for @ref suffix on tree URL", async () => {
			await expect(
				parseSource("https://github.com/owner/repo/tree/main/plugin@v1.0"),
			).rejects.toThrow(/tree URLs cannot have @ref suffix/);
		});

		it("accepts tree URL with @ in auth portion of hostname", async () => {
			const result = await parseSource(
				"https://user@github.com/owner/repo/tree/main/plugin",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "owner",
				repo: "repo",
				ref: "main",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://user@github.com/owner/repo.git",
				startPath: "plugin",
			});
		});

		it("rejects @ in path portion after /tree/ segment", async () => {
			await expect(
				parseSource("https://github.com/owner/repo/tree/main/nested/plugin@v2"),
			).rejects.toThrow(/tree URLs cannot have @ref suffix/);
		});

		it("throws for tree URL missing path after ref", async () => {
			await expect(
				parseSource("https://github.com/owner/repo/tree/main"),
			).rejects.toThrow(/invalid tree URL: missing path after ref/);
		});

		it("throws for tree URL missing ref and path", async () => {
			await expect(
				parseSource("https://github.com/owner/repo/tree/"),
			).rejects.toThrow(/invalid tree URL: missing ref and path/);
		});

		it("trims whitespace from tree URL input", async () => {
			const result = await parseSource(
				"  https://github.com/owner/repo/tree/main/plugin-name  ",
			);
			expect(result).toEqual({
				type: "tree-url",
				owner: "owner",
				repo: "repo",
				ref: "main",
				constraint: null,
				manifestKey: "owner/repo",
				cloneUrl: "https://github.com/owner/repo.git",
				startPath: "plugin-name",
			});
		});

		it("rejects tree URL with constraint-like caret suffix in path", async () => {
			await expect(
				parseSource("https://github.com/owner/repo/tree/main/plugin@^1.0"),
			).rejects.toThrow("tree URLs cannot have @ref suffix");
		});

		it("rejects tree URL with tilde constraint-like suffix", async () => {
			await expect(
				parseSource("https://github.com/owner/repo/tree/main/plugin@~1.2"),
			).rejects.toThrow("tree URLs cannot have @ref suffix");
		});
	});

	describe("local path sources", () => {
		let testDir: string;

		beforeEach(() => {
			testDir = join(
				tmpdir(),
				`agntc-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
			);
			mkdirSync(testDir, { recursive: true });
			testDir = realpathSync(testDir);
		});

		afterEach(() => {
			rmSync(testDir, { recursive: true, force: true });
		});

		it("parses absolute path starting with /", async () => {
			const result = await parseSource(testDir);
			expect(result).toEqual({
				type: "local-path",
				resolvedPath: testDir,
				ref: null,
				constraint: null,
				manifestKey: testDir,
			});
		});

		it("resolves ./ relative path to absolute", async () => {
			// Create a subdir in cwd to test ./ prefix
			const cwd = process.cwd();
			const subName = `agntc-dotslash-test-${Date.now()}`;
			const subDir = join(cwd, subName);
			mkdirSync(subDir, { recursive: true });
			try {
				const result = await parseSource(`./${subName}`);
				expect(result.type).toBe("local-path");
				if (result.type === "local-path") {
					expect(result.resolvedPath).toBe(subDir);
					expect(result.manifestKey).toBe(subDir);
				}
			} finally {
				rmSync(subDir, { recursive: true, force: true });
			}
		});

		it("resolves ../ relative paths to absolute", async () => {
			// path.resolve normalizes ../ segments
			const subDir = join(testDir, "sub");
			mkdirSync(subDir);
			const relativePath = `${testDir}/sub/..`;
			const result = await parseSource(relativePath);
			expect(result.type).toBe("local-path");
			if (result.type === "local-path") {
				expect(result.resolvedPath).toBe(testDir);
				expect(result.manifestKey).toBe(testDir);
			}
		});

		it("expands tilde to home directory", async () => {
			// ~ alone should resolve to the home directory
			const home = homedir();
			const result = await parseSource("~");
			expect(result.type).toBe("local-path");
			if (result.type === "local-path") {
				expect(result.resolvedPath).toBe(home);
				expect(result.manifestKey).toBe(home);
			}
		});

		it("has ref as null for local paths", async () => {
			const result = await parseSource(testDir);
			expect(result.ref).toBeNull();
		});

		it("uses resolved absolute path as manifestKey", async () => {
			const result = await parseSource(testDir);
			expect(result.manifestKey).toBe(testDir);
		});

		it("throws for non-existent path", async () => {
			const fakePath = join(testDir, "does-not-exist");
			await expect(parseSource(fakePath)).rejects.toThrow(
				`Path ${fakePath} does not exist or is not a directory`,
			);
		});

		it("throws for path that is a file, not a directory", async () => {
			const filePath = join(testDir, "somefile.txt");
			writeFileSync(filePath, "content");
			await expect(parseSource(filePath)).rejects.toThrow(
				`Path ${filePath} does not exist or is not a directory`,
			);
		});

		describe("through a symlink", () => {
			let real: string;

			beforeEach(() => {
				real = join(testDir, "code", "foo");
				mkdirSync(real, { recursive: true });
			});

			it("is the folder a linked folder leads to", async () => {
				const link = join(testDir, "foo");
				symlinkSync(real, link);

				const result = await parseSource(link);

				expect(result).toMatchObject({ resolvedPath: real, manifestKey: real });
			});

			it("is the real folder below a linked parent", async () => {
				mkdirSync(join(real, "skills"));
				symlinkSync(join(testDir, "code"), join(testDir, "linked"));

				const result = await parseSource(join(testDir, "linked/foo/skills"));

				expect(result).toMatchObject({
					resolvedPath: join(real, "skills"),
					manifestKey: join(real, "skills"),
				});
			});

			it.each([
				["a missing folder", () => join(testDir, "gone")],
				["a file", () => join(testDir, "somefile.txt")],
			])("throws naming the path given for a link to %s", async (_target, to) => {
				writeFileSync(join(testDir, "somefile.txt"), "content");
				const link = join(testDir, "link");
				symlinkSync(to(), link);

				await expect(parseSource(link)).rejects.toThrow(
					`Path ${link} does not exist or is not a directory`,
				);
			});
		});

		it("detects ./ prefix as local path", async () => {
			const cwd = process.cwd();
			const subName = `agntc-dotprefix-test-${Date.now()}`;
			const subDir = join(cwd, subName);
			mkdirSync(subDir, { recursive: true });
			try {
				const result = await parseSource(`./${subName}`);
				expect(result.type).toBe("local-path");
			} finally {
				rmSync(subDir, { recursive: true, force: true });
			}
		});

		it("detects ../ prefix as local path", async () => {
			// ../agntc should resolve to parent dir / agntc = cwd
			// This tests that ../ prefix triggers local path detection
			const cwd = process.cwd();
			const cwdName = cwd.split("/").pop()!;
			const result = await parseSource(`../${cwdName}`);
			expect(result.type).toBe("local-path");
			if (result.type === "local-path") {
				expect(result.resolvedPath).toBe(cwd);
			}
		});

		it("detects / prefix as local path", async () => {
			const result = await parseSource(testDir);
			expect(result.type).toBe("local-path");
		});

		it("detects ~ prefix as local path", async () => {
			const home = homedir();
			const result = await parseSource("~");
			expect(result.type).toBe("local-path");
			if (result.type === "local-path") {
				expect(result.resolvedPath).toBe(home);
			}
		});

		it("trims whitespace before detecting local path", async () => {
			const result = await parseSource(`  ${testDir}  `);
			expect(result.type).toBe("local-path");
			if (result.type === "local-path") {
				expect(result.resolvedPath).toBe(testDir);
			}
		});

		it("treats @^ in local path as part of filesystem path, not constraint", async () => {
			const pathWithConstraint = `./my-plugin@^1.0`;
			const resolved = resolve(`./my-plugin@^1.0`);
			await expect(parseSource(pathWithConstraint)).rejects.toThrow(
				`Path ${resolved} does not exist or is not a directory`,
			);
		});

		it("local path with tilde prefix is filesystem tilde expansion, not constraint", async () => {
			const home = homedir();
			const resolved = join(home, "my-plugin");
			await expect(parseSource("~/my-plugin")).rejects.toThrow(
				`Path ${resolved} does not exist or is not a directory`,
			);
		});
	});
});

describe("buildParsedSourceFromKey", () => {
	it("returns github-shorthand for standalone key without cloneUrl", () => {
		const result = buildParsedSourceFromKey("owner/repo", "v1.0", null);
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: "v1.0",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("returns github-shorthand with null ref", () => {
		const result = buildParsedSourceFromKey("owner/repo", null, null);
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: null,
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("returns https-url when cloneUrl is provided", () => {
		const result = buildParsedSourceFromKey(
			"owner/repo",
			"main",
			"https://github.com/owner/repo.git",
		);
		expect(result).toEqual({
			type: "https-url",
			owner: "owner",
			repo: "repo",
			ref: "main",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("extracts owner/repo from collection key (owner/repo/plugin)", () => {
		const result = buildParsedSourceFromKey("owner/repo/plugin", "v2.0", null);
		expect(result).toEqual({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: "v2.0",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
	});

	it("extracts owner/repo from collection key with cloneUrl", () => {
		const result = buildParsedSourceFromKey(
			"owner/repo/plugin",
			"v2.0",
			"https://gitlab.com/owner/repo.git",
		);
		expect(result).toEqual({
			type: "https-url",
			owner: "owner",
			repo: "repo",
			ref: "v2.0",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://gitlab.com/owner/repo.git",
		});
	});
});

describe("buildParsedSourceFromKey for a subgroup repo", () => {
	it("reads the repo's end from the clone URL", () => {
		expect(
			buildParsedSourceFromKey(
				"group/sub/repo/laravel",
				"v1.0.0",
				"https://gitlab.com/group/sub/repo.git",
			),
		).toEqual({
			type: "https-url",
			owner: "group/sub",
			repo: "repo",
			ref: "v1.0.0",
			constraint: null,
			manifestKey: "group/sub/repo",
			cloneUrl: "https://gitlab.com/group/sub/repo.git",
		});
	});
});

describe("localSourceRoot", () => {
	it("is the key itself for an entry without a sourceSubpath", () => {
		expect(localSourceRoot("/home/me/skills/laravel", undefined)).toBe(
			"/home/me/skills/laravel",
		);
	});

	it("is the folder the key's name hangs off when a sourceSubpath is recorded", () => {
		expect(localSourceRoot("/home/me/skills/hooks", "react/hooks")).toBe(
			"/home/me/skills",
		);
	});
});

describe("resolveGuardedSourceDir", () => {
	// The single home of the guard + source-dir resolution both clone entry
	// points compose. Exercised here against the REAL assertSubpathWithinClone.

	it("returns ok:true with the resolved sourceDir for a contained sourceSubpath", () => {
		const result = resolveGuardedSourceDir(
			"/tmp/clone-abc",
			"owner/repo/alpha",
			{ sourceSubpath: "skills/alpha", cloneUrl: null },
		);
		expect(result).toEqual({
			ok: true,
			sourceDir: join("/tmp/clone-abc", "skills/alpha"),
		});
	});

	it("returns ok:true with the key-derived sourceDir when sourceSubpath is absent", () => {
		const result = resolveGuardedSourceDir(
			"/tmp/clone-abc",
			"owner/repo/alpha",
			{ cloneUrl: null },
		);
		expect(result).toEqual({
			ok: true,
			sourceDir: join("/tmp/clone-abc", "alpha"),
		});
	});

	it("returns the clone root itself for a root key", () => {
		expect(
			resolveGuardedSourceDir("/tmp/clone-abc", "owner/repo", {
				cloneUrl: null,
			}),
		).toEqual({ ok: true, sourceDir: "/tmp/clone-abc" });
	});

	it("follows a nested key's whole suffix", () => {
		expect(
			resolveGuardedSourceDir("/tmp/clone-abc", "owner/repo/nested/plugin", {
				cloneUrl: null,
			}),
		).toEqual({ ok: true, sourceDir: join("/tmp/clone-abc", "nested/plugin") });
	});

	it("returns ok:false carrying the containment message for a subpath that lexically escapes the clone", () => {
		const result = resolveGuardedSourceDir(
			"/tmp/clone-abc",
			"owner/repo/evil",
			{ sourceSubpath: "../evil", cloneUrl: null },
		);
		expect(result).toEqual({
			ok: false,
			message: 'subpath "../evil" resolves outside the clone root',
		});
	});

	it("returns ok:false for a key whose own suffix escapes the clone when no sourceSubpath is recorded", () => {
		const result = resolveGuardedSourceDir(
			"/tmp/clone-abc",
			"owner/repo/../../etc",
			{ cloneUrl: null },
		);
		expect(result).toEqual({
			ok: false,
			message: 'subpath "../../etc" resolves outside the clone root',
		});
	});

	it("guards the recorded sourceSubpath, not the key, when both are present", () => {
		expect(
			resolveGuardedSourceDir("/tmp/clone-abc", "owner/repo/../evil", {
				sourceSubpath: "skills/evil",
				cloneUrl: null,
			}),
		).toEqual({
			ok: true,
			sourceDir: join("/tmp/clone-abc", "skills/evil"),
		});
	});

	it("accepts a key suffix that stays inside the clone", () => {
		expect(
			resolveGuardedSourceDir("/tmp/clone-abc", "owner/repo/a/../b", {
				cloneUrl: null,
			}),
		).toEqual({ ok: true, sourceDir: join("/tmp/clone-abc", "b") });
	});
});

describe("resolveCloneUrl", () => {
	it("returns cloneUrl for github-shorthand source", () => {
		const result = resolveCloneUrl({
			type: "github-shorthand",
			owner: "owner",
			repo: "repo",
			ref: null,
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
		});
		expect(result).toBe("https://github.com/owner/repo.git");
	});

	it("returns cloneUrl for https-url source", () => {
		const result = resolveCloneUrl({
			type: "https-url",
			owner: "org",
			repo: "project",
			ref: null,
			constraint: null,
			manifestKey: "org/project",
			cloneUrl: "https://gitlab.com/org/project.git",
		});
		expect(result).toBe("https://gitlab.com/org/project.git");
	});

	it("returns cloneUrl for ssh-url source", () => {
		const result = resolveCloneUrl({
			type: "ssh-url",
			owner: "team",
			repo: "tools",
			ref: null,
			constraint: null,
			manifestKey: "team/tools",
			cloneUrl: "git@github.com:team/tools.git",
		});
		expect(result).toBe("git@github.com:team/tools.git");
	});

	it("returns cloneUrl for tree-url source", () => {
		const result = resolveCloneUrl({
			type: "tree-url",
			owner: "owner",
			repo: "repo",
			ref: "main",
			constraint: null,
			manifestKey: "owner/repo",
			cloneUrl: "https://github.com/owner/repo.git",
			startPath: "plugin-name",
		});
		expect(result).toBe("https://github.com/owner/repo.git");
	});

	it("throws for local-path source", () => {
		expect(() =>
			resolveCloneUrl({
				type: "local-path",
				resolvedPath: "/Users/lee/Code/my-skill",
				ref: null,
				constraint: null,
				manifestKey: "/Users/lee/Code/my-skill",
			}),
		).toThrow();
	});
});

describe("deriveCloneUrlFromKey", () => {
	it("returns cloneUrl when non-null", () => {
		const result = deriveCloneUrlFromKey(
			"owner/repo",
			"https://gitlab.com/owner/repo.git",
		);
		expect(result).toBe("https://gitlab.com/owner/repo.git");
	});

	it("constructs GitHub URL from key when cloneUrl is null", () => {
		const result = deriveCloneUrlFromKey("owner/repo", null);
		expect(result).toBe("https://github.com/owner/repo.git");
	});

	it("constructs GitHub URL from collection key when cloneUrl is null", () => {
		const result = deriveCloneUrlFromKey("alice/my-skills/go", null);
		expect(result).toBe("https://github.com/alice/my-skills.git");
	});

	it("returns SSH cloneUrl when provided", () => {
		const result = deriveCloneUrlFromKey(
			"owner/repo",
			"git@github.com:owner/repo.git",
		);
		expect(result).toBe("git@github.com:owner/repo.git");
	});
});

describe("deriveCloneUrlFromKey for a subgroup repo", () => {
	it("returns the recorded clone URL", () => {
		expect(
			deriveCloneUrlFromKey(
				"group/sub/repo/go",
				"git@gitlab.com:group/sub/repo.git",
			),
		).toBe("git@gitlab.com:group/sub/repo.git");
	});
});

describe("constraint type guarantees", () => {
	it("LocalPathSource.constraint is typed as literal null", () => {
		const source: ParsedSource = {} as ParsedSource;
		if (source.type === "local-path") {
			expectTypeOf(source.constraint).toEqualTypeOf<null>();
		}
	});

	it("TreeUrlSource.constraint is typed as literal null", () => {
		const source: ParsedSource = {} as ParsedSource;
		if (source.type === "tree-url") {
			expectTypeOf(source.constraint).toEqualTypeOf<null>();
		}
	});
});

describe("keySubpath", () => {
	it("is the path below owner/repo", () => {
		expect(keySubpath("owner/repo/skills/go", null)).toBe("skills/go");
	});

	it("is empty for a root key", () => {
		expect(keySubpath("owner/repo", null)).toBe("");
	});

	it("is the path below a subgroup repo, which the clone URL ends", () => {
		expect(
			keySubpath(
				"group/sub/repo/skills/go",
				"https://gitlab.com/group/sub/repo.git",
			),
		).toBe("skills/go");
		expect(
			keySubpath("group/sub/repo", "git@gitlab.com:group/sub/repo.git"),
		).toBe("");
	});

	it("keeps two segments for a two-segment clone URL", () => {
		expect(
			keySubpath("acme/skills/packs/go", "https://gitlab.com/acme/skills.git"),
		).toBe("packs/go");
	});
});

describe("entryItemPath", () => {
	it("is the recorded path when there is one", () => {
		expect(
			entryItemPath("acme/skills/go", {
				sourceSubpath: "skills/go",
				cloneUrl: null,
			}),
		).toBe("skills/go");
	});

	it("is the path the key spells otherwise", () => {
		expect(entryItemPath("acme/skills/packs/tools", { cloneUrl: null })).toBe(
			"packs/tools",
		);
	});

	it("is the root for a key naming the repo alone", () => {
		expect(entryItemPath("acme/skills", { cloneUrl: null })).toBe("");
	});

	it("reads a subgroup repo's end from the entry's clone URL", () => {
		const cloneUrl = "https://gitlab.com/group/sub/repo.git";
		expect(entryItemPath("group/sub/repo/laravel", { cloneUrl })).toBe(
			"laravel",
		);
		expect(entryItemPath("group/sub/repo", { cloneUrl })).toBe("");
	});
});

describe("addSourceFor", () => {
	it("is owner/repo shorthand with no clone URL recorded", () => {
		expect(addSourceFor("owner/repo/go", null)).toBe("owner/repo");
	});

	it("is owner/repo shorthand for GitHub over HTTPS, with or without .git", () => {
		expect(
			addSourceFor("owner/repo/go", "https://github.com/owner/repo.git"),
		).toBe("owner/repo");
		expect(addSourceFor("owner/repo", "https://github.com/owner/repo")).toBe(
			"owner/repo",
		);
	});

	it("is the clone URL without .git for another host", () => {
		expect(
			addSourceFor("acme/skills/go", "https://gitlab.com/acme/skills.git"),
		).toBe("https://gitlab.com/acme/skills");
	});

	it("is the SSH form without .git for an SSH clone, GitHub included", () => {
		expect(addSourceFor("acme/skills", "git@gitlab.com:acme/skills.git")).toBe(
			"git@gitlab.com:acme/skills",
		);
		expect(addSourceFor("acme/skills", "git@github.com:acme/skills.git")).toBe(
			"git@github.com:acme/skills",
		);
	});

	it("keeps the .git of a subgroup repo, which says where it ends", () => {
		expect(
			addSourceFor(
				"group/sub/repo/laravel",
				"https://gitlab.com/group/sub/repo.git",
			),
		).toBe("https://gitlab.com/group/sub/repo.git");
		expect(
			addSourceFor("group/sub/repo", "git@gitlab.com:group/sub/repo.git"),
		).toBe("git@gitlab.com:group/sub/repo.git");
	});

	it("puts a .git on a subgroup clone URL recorded without one", () => {
		expect(
			addSourceFor("group/sub/repo", "https://gitlab.com/group/sub/repo"),
		).toBe("https://gitlab.com/group/sub/repo.git");
	});

	it("reads back through parseSource as the same repo and path, at a version", async () => {
		for (const cloneUrl of [
			"https://gitlab.com/group/sub/repo.git",
			"git@gitlab.com:group/sub/repo.git",
		]) {
			const key = "group/sub/repo/laravel";
			const line = locateSource(
				addSourceFor(key, cloneUrl),
				entryItemPath(key, { cloneUrl }),
				"^1.0",
			);
			expect(await parseSource(line)).toMatchObject({
				manifestKey: "group/sub/repo",
				cloneUrl,
				startPath: "laravel",
				constraint: "^1.0",
			});
		}
	});
});

describe("locateSource", () => {
	it.each([
		["https://gitlab.com/acme/skills", "tools.git/go"],
		["https://gitlab.com/acme/skills", "-/go"],
		["git@gitlab.com:acme/skills", "packs/x.git"],
	])("keeps the repo of %s where it ends before the path %s", async (source, path) => {
		const line = locateSource(source, path, "v1.0.0");

		expect(line).toBe(`${source}.git/${path}@v1.0.0`);
		expect(await parseSource(line)).toMatchObject({
			manifestKey: "acme/skills",
			startPath: path,
			ref: "v1.0.0",
		});
	});

	it("leaves a source ending .git, a shorthand and a plain path as they are", () => {
		expect(locateSource("https://gitlab.com/group/sub/repo.git", "x.git")).toBe(
			"https://gitlab.com/group/sub/repo.git/x.git",
		);
		expect(locateSource("owner/repo", "x.git")).toBe("owner/repo/x.git");
		expect(locateSource("https://gitlab.com/acme/skills", "skills/go")).toBe(
			"https://gitlab.com/acme/skills/skills/go",
		);
	});

	it("appends a path, then a version", () => {
		expect(locateSource("owner/repo", "skills/go", "v1.0.0")).toBe(
			"owner/repo/skills/go@v1.0.0",
		);
	});

	it("leaves out an empty path and a missing version", () => {
		expect(locateSource("git@gitlab.com:acme/skills", "")).toBe(
			"git@gitlab.com:acme/skills",
		);
	});
});

describe("repoFromKey", () => {
	it("returns a standalone owner/repo key unchanged", () => {
		expect(repoFromKey("owner/repo", null)).toBe("owner/repo");
	});

	it("strips the /<member> suffix from a collection member key", () => {
		expect(repoFromKey("owner/repo/my-skill", null)).toBe("owner/repo");
	});

	it("strips a nested member path to the first two segments without a clone URL", () => {
		expect(repoFromKey("owner/repo/nested/member", null)).toBe("owner/repo");
	});

	it("keeps two segments for a two-segment clone URL", () => {
		expect(
			repoFromKey("owner/repo/nested/member", "git@gitlab.com:owner/repo.git"),
		).toBe("owner/repo");
	});

	it("takes as many segments as the clone URL's path has", () => {
		expect(
			repoFromKey(
				"group/sub/repo/laravel",
				"https://gitlab.com/group/sub/repo.git",
			),
		).toBe("group/sub/repo");
		expect(
			repoFromKey("group/a/b/repo", "git@gitlab.com:group/a/b/repo.git"),
		).toBe("group/a/b/repo");
	});

	it("reads the clone URL's path past a login and port", () => {
		expect(
			repoFromKey(
				"group/sub/repo/go",
				"https://user@gitlab.example.com:8443/group/sub/repo.git",
			),
		).toBe("group/sub/repo");
	});
});

describe("memberName", () => {
	it("returns the repo name for a standalone owner/repo key", () => {
		expect(memberName("owner/repo")).toBe("repo");
	});

	it("returns the last segment for a collection member key", () => {
		expect(memberName("owner/repo/my-skill")).toBe("my-skill");
	});

	it("returns the final segment of a nested member path", () => {
		expect(memberName("owner/repo/nested/member")).toBe("member");
	});
});
