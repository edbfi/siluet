import { expect, test } from "bun:test";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { createPreferences, isPreference } from "./preferences";

test("choices start on and are kept", async () => {
	await using opened = await temporaryStorage();
	const preferences = createPreferences(opened.storage);
	expect(await preferences.read()).toEqual({ savePrompts: true, cleanImages: true });
	await preferences.set("savePrompts", false);
	expect(await preferences.read()).toEqual({ savePrompts: false, cleanImages: true });
	await preferences.set("savePrompts", true);
	expect(await preferences.read()).toEqual({ savePrompts: true, cleanImages: true });
});

test("only known names are choices", () => {
	expect(isPreference("cleanImages")).toBe(true);
	for (const name of ["constructor", "other", null]) expect(isPreference(name)).toBe(false);
});
