import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, isNodeError } from "./errors.js";

export interface AgntcConfig {
	type?: string;
}

/** `"pack"`, and `"plugin"`, which declared a pack before v2. */
const PACK_TYPES = new Set(["pack", "plugin"]);

/** Whether a folder's config declares it a pack. */
export function declaresPack(config: AgntcConfig | null): boolean {
	return PACK_TYPES.has(config?.type ?? "");
}

export interface ReadConfigOptions {
	onWarn?: (message: string) => void;
}

export async function readConfig(
	dir: string,
	options?: ReadConfigOptions,
): Promise<AgntcConfig | null> {
	const type = (await readFields(dir, options))?.type;
	return typeof type === "string" ? { type } : null;
}

/** What a folder's config gives as `with`, unchecked; undefined where it has none. */
export async function readWith(dir: string): Promise<unknown> {
	return (await readFields(dir))?.with;
}

async function readFields(
	dir: string,
	options?: ReadConfigOptions,
): Promise<Record<string, unknown> | null> {
	const filePath = join(dir, "agntc.json");

	let raw: string;
	try {
		raw = await readFile(filePath, "utf-8");
	} catch (err: unknown) {
		if (isNodeError(err) && err.code === "ENOENT") {
			return null;
		}
		throw err;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (err: unknown) {
		options?.onWarn?.(`Ignoring malformed agntc.json: ${errorMessage(err)}`);
		return null;
	}

	return typeof parsed === "object" && parsed !== null
		? (parsed as Record<string, unknown>)
		: null;
}
