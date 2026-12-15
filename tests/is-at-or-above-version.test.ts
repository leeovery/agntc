import { describe, expect, it } from "vitest";
import { isAtOrAboveVersion } from "../src/version-resolve.js";

describe("isAtOrAboveVersion", () => {
	it("returns true when current ref is greater than candidate tag", () => {
		expect(isAtOrAboveVersion("v1.3.0", "v1.2.0")).toBe(true);
	});

	it("returns false when current ref is less than candidate tag", () => {
		expect(isAtOrAboveVersion("v1.2.0", "v1.3.0")).toBe(false);
	});

	it("returns false when current ref is non-semver", () => {
		expect(isAtOrAboveVersion("main", "v1.0.0")).toBe(false);
	});

	it("returns false when current ref is null", () => {
		expect(isAtOrAboveVersion(null, "v1.0.0")).toBe(false);
	});

	it("returns true when versions are equal", () => {
		expect(isAtOrAboveVersion("v1.0.0", "v1.0.0")).toBe(true);
	});

	it("returns false when candidate tag is non-semver", () => {
		expect(isAtOrAboveVersion("v1.0.0", "latest")).toBe(false);
	});

	it("returns false when both are non-semver", () => {
		expect(isAtOrAboveVersion("main", "develop")).toBe(false);
	});

	it("compares the versions inside a plain and a folder tag", () => {
		expect(isAtOrAboveVersion("v0.2.8", "laravel/v0.2.9")).toBe(false);
		expect(isAtOrAboveVersion("laravel/v0.2.9", "v0.2.8")).toBe(true);
		expect(isAtOrAboveVersion("laravel/v0.2.9", "v0.2.9")).toBe(true);
	});

	it("compares two folder tags by the versions inside them", () => {
		expect(isAtOrAboveVersion("laravel/v0.2.10", "laravel/v0.2.9")).toBe(true);
		expect(isAtOrAboveVersion("laravel/v0.2.9", "laravel/v0.2.10")).toBe(false);
	});

	it("returns false for a tag that is neither plain nor folder", () => {
		expect(isAtOrAboveVersion("laravel/0.3.0", "v0.2.9")).toBe(false);
	});
});
