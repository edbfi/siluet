import { expect, test } from "bun:test";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { createPreferences, isPreference } from "./preferences";

test("choices start at their defaults and are kept", async () => {
	await using opened = await temporaryStorage();
	const preferences = createPreferences(opened.storage);
	expect(await preferences.read()).toEqual({
		savePrompts: true,
		cleanImages: true,
		creativeSuggestions: false,
	});
	await preferences.set("savePrompts", false);
	expect(await preferences.read()).toEqual({
		savePrompts: false,
		cleanImages: true,
		creativeSuggestions: false,
	});
	await preferences.set("savePrompts", true);
	await preferences.set("creativeSuggestions", true);
	expect(await preferences.read()).toEqual({
		savePrompts: true,
		cleanImages: true,
		creativeSuggestions: true,
	});
});

test("only known names are choices", () => {
	expect(isPreference("cleanImages")).toBe(true);
	for (const name of ["constructor", "other", null]) expect(isPreference(name)).toBe(false);
});
