import { expect, test } from "bun:test";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { createPreferences, isPreference, readPreference } from "./preferences";

test("choices start on, are kept, and raise their revision only when they change", async () => {
	await using opened = await temporaryStorage();
	const preferences = createPreferences(opened.storage);
	const revision = async () =>
		(await opened.storage.use((db) => readPreference(db, "savePrompts"))).revision;
	expect(await preferences.read()).toEqual({ savePrompts: true, cleanImages: true });
	await preferences.set("savePrompts", true);
	expect(await revision()).toBe(0);
	await preferences.set("savePrompts", false);
	await preferences.set("savePrompts", false);
	expect(await revision()).toBe(1);
	expect(await preferences.read()).toEqual({ savePrompts: false, cleanImages: true });
	await preferences.set("savePrompts", true);
	expect(await revision()).toBe(2);
});

test("only known names are choices", () => {
	expect(isPreference("cleanImages")).toBe(true);
	for (const name of ["constructor", "other", null]) expect(isPreference(name)).toBe(false);
});
