import type { Manifest } from "./manifest.js";
import { writeManifest } from "./manifest.js";
import { remedyItem } from "./terminal/next.js";
import type { NextItem } from "./terminal/types.js";
import type { Ui } from "./ui.js";
import {
	applyOutcome,
	isSuccessOutcome,
	type PluginOutcome,
} from "./update-groups.js";

/**
 * What a unit's outcomes leave the reader: a reinstall's notes, which print
 * under the row the unit settles into, and a failure's remedy, under Next.
 */
export function reportOutcomes(
	outcomes: PluginOutcome[],
	ui: Ui,
	home: string,
): void {
	reportNotes(outcomes, ui);
	reportRemedies(outcomes, ui, home);
}

/** A reinstall's notes, which print under the row the unit settles into. */
export function reportNotes(outcomes: PluginOutcome[], ui: Ui): void {
	for (const outcome of outcomes) {
		if (isSuccessOutcome(outcome)) {
			for (const note of outcome.notes) {
				ui.note(note);
			}
		}
	}
}

/**
 * A failure's remedy, under Next, named as its row names it, a local entry's
 * folder shortened against `home`. Returns each item it queued by the
 * outcome it's for, for a later {@link Ui.revise}.
 */
export function reportRemedies(
	outcomes: PluginOutcome[],
	ui: Ui,
	home: string,
): Map<PluginOutcome, NextItem> {
	const queued = new Map<PluginOutcome, NextItem>();
	for (const outcome of outcomes) {
		const item = remedyOf(outcome, home);
		if (item !== null) {
			ui.next(item);
			queued.set(outcome, item);
		}
	}
	return queued;
}

/** The Next item of an outcome's remedy, if it has one. */
export function remedyOf(
	outcome: PluginOutcome,
	home: string,
): NextItem | null {
	return "message" in outcome && outcome.message !== undefined
		? remedyItem(outcome.message, home)
		: null;
}

/**
 * Folds ONE unit's (group, local or single key) outcomes into the working
 * manifest via {@link applyOutcome} and writes it — the per-unit persistence
 * boundary. The write is SKIPPED for a no-op unit. Returns the
 * (possibly-updated) manifest so the caller threads it into the next unit,
 * keeping each write cumulative.
 */
export async function persistUnitOutcomes(
	root: string,
	manifest: Manifest,
	outcomes: PluginOutcome[],
): Promise<Manifest> {
	const updatedManifest = outcomes.reduce(applyOutcome, manifest);
	if (updatedManifest !== manifest) {
		await writeManifest(root, updatedManifest);
	}
	return updatedManifest;
}
