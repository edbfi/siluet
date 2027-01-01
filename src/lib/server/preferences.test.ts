import { expect, test } from "bun:test";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { createPreferences, isPreference, openLockAfter } from "./preferences";

test("choices start at their defaults and are kept", async () => {
	await using opened = await temporaryStorage();
	const preferences = createPreferences(opened.storage);
	expect(await preferences.read()).toEqual({
		savePrompts: false,
		saveInputs: false,
		cleanImages: true,
		creativeSuggestions: false,
	});
	await preferences.set("cleanImages", false);
	await preferences.set("saveInputs", true);
	expect((await preferences.read()).savePrompts).toBe(false);
	await preferences.set("savePrompts", true);
	await preferences.set("creativeSuggestions", true);
	expect(await preferences.read()).toEqual({
		savePrompts: true,
		saveInputs: true,
		cleanImages: false,
		creativeSuggestions: true,
	});
});

test("Siluet locks after an unused hour, or the time that the owner chose", async () => {
	await using opened = await temporaryStorage();
	const lockAfter = await openLockAfter(opened.storage);
	expect(lockAfter.minutes).toBe(60);
	await lockAfter.set(480);
	expect(lockAfter.minutes).toBe(480);
	expect((await openLockAfter(opened.storage)).minutes).toBe(480);
});

test("only known names are choices", () => {
	expect(isPreference("cleanImages")).toBe(true);
	for (const name of ["constructor", "other", null]) expect(isPreference(name)).toBe(false);
});
