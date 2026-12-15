import { rcompare } from "semver";
import { errorMessage, gitErrorCause } from "../errors.js";
import { fetchRemoteTagRefs, type TagRef } from "../git-utils.js";
import { keyHead, type UpdateRun } from "../key-update.js";
import {
	type ListActionResult,
	reinstallResult,
	versionUnchangedRow,
} from "../list-render.js";
import type { Manifest, ManifestEntry } from "../manifest.js";
import { itemTags, releasableOf, tagVersion } from "../release-tags.js";
import { deriveCloneUrlFromKey, entryItemPath } from "../source-parser.js";
import type { Detail, Row, Status } from "../terminal/types.js";
import type { Ui } from "../ui.js";
import type { GroupMember } from "../update-groups.js";
import { reinstallInSession } from "./list-update-action.js";

/**
 * Caps the version list's window, so a repo with hundreds of tags scrolls
 * within it rather than flooding the terminal.
 */
const MAX_VISIBLE_VERSIONS = 15;

function stripConstraint(manifestEntry: ManifestEntry): ManifestEntry {
	const { constraint: _, ...rest } = manifestEntry;
	return rest;
}

/**
 * Pins the entry to a tag the user picks, newer or older, under the entry's
 * row, then reinstalls it there under the row `update <key>` draws. The pick
 * and its confirmation erase with the question, leaving nothing when either
 * is turned down.
 */
export async function executeChangeVersionAction(
	member: GroupMember,
	row: Row,
	manifest: Manifest,
	run: UpdateRun,
): Promise<ListActionResult> {
	const { key, entry } = member;
	const unchanged = (status: Status, detail: Detail): ListActionResult => {
		const said = versionUnchangedRow(
			keyHead(member, run.home),
			key,
			status,
			detail,
		);
		run.ui.block([said]).row(said);
		return { key, change: null };
	};

	const fetched = await fetchVersions(member, run.ui);
	if ("cause" in fetched) {
		return unchanged("attention", {
			label: "couldn't fetch its versions — left untouched",
			aside: fetched.cause,
		});
	}
	if (fetched.tags.length === 0) {
		return unchanged("attention", { label: "no tagged versions available" });
	}

	const block = run.ui.block([row]);
	const picked = await block.select(row, {
		message: "Select a version",
		// Newest first, the installed tag flagged, so either way is in view.
		options: fetched.tags.map((tag) => ({
			value: tag,
			label: tag.tag,
			...(tag.tag === entry.ref ? { hint: "current" } : {}),
		})),
		maxItems: MAX_VISIBLE_VERSIONS,
		escape: "back",
	});
	if (picked === null) {
		return { key, change: null };
	}
	if (picked.tag === entry.ref) {
		return unchanged("unchanged", `already on ${picked.tag}`);
	}

	// Changing version reinstalls at the exact tag, dropping any constraint:
	// confirmed before anything changes.
	const confirmed = await block.confirm(row, {
		message: `Change ${key} to ${picked.tag}? This re-installs it at the new version.`,
	});
	if (!confirmed) {
		return { key, change: null };
	}

	// It reinstalls as the entry it becomes, pinned to the tag, so a recovery
	// re-adds that tag.
	const outcome = await reinstallInSession(
		{ key, entry: stripConstraint(entry) },
		manifest,
		run,
		{
			target: { newRef: picked.tag, newCommit: picked.sha },
			overrides: { newRef: picked.tag },
			version: picked.tag,
		},
	);
	return reinstallResult(key, outcome, "versionChanged");
}

/**
 * The versions the entry can change to ({@link versionsOf}), or why they
 * couldn't be listed: a network round-trip, under progress that clears.
 */
async function fetchVersions(
	{ key, entry }: GroupMember,
	ui: Ui,
): Promise<{ tags: TagRef[] } | { cause: string }> {
	const fetching = ui
		.block([])
		.task({ text: `fetching the versions of ${key}…` });
	try {
		const listed = await fetchRemoteTagRefs(
			deriveCloneUrlFromKey(key, entry.cloneUrl),
		);
		return { tags: versionsOf(listed, entryItemPath(key, entry)) };
	} catch (err: unknown) {
		return { cause: gitErrorCause(errorMessage(err)) };
	} finally {
		fetching.clear();
	}
}

/**
 * The tags of the item at `path`, newest first by version: its releasable's
 * with their history, else the plain tags, then the tags with no version
 * inside, last listed first, as a repo without folder tags always offered them.
 */
function versionsOf(listed: TagRef[], path: string): TagRef[] {
	const versioned = newestFirst(itemTags(listed, path));
	if (releasableOf(listed, path) !== null) {
		return versioned;
	}
	const unversioned = listed.filter(({ tag }) => tagVersion(tag) === null);
	return [...versioned, ...unversioned.reverse()];
}

/** Version tags by the version inside each, newest first; ties keep their order. */
function newestFirst(tags: TagRef[]): TagRef[] {
	return [...tags].sort((a, b) =>
		rcompare(tagVersion(a.tag)!, tagVersion(b.tag)!),
	);
}
