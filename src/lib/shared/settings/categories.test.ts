import { expect, test } from "bun:test";
import { categoryOf, providerSections, settingsCategories } from "./categories";

test("five categories in their order, each with its own path", () => {
	expect(settingsCategories.map(({ label, href }) => [label, href])).toEqual([
		["Providers", "/settings/providers"],
		["Privacy", "/settings/privacy"],
		["Security", "/settings/security"],
		["Appearance", "/settings/appearance"],
		["Diagnostics", "/settings/diagnostics"],
	]);
});

test("each Settings path belongs to one category, matched by whole segments", () => {
	expect(categoryOf("/settings/providers")?.label).toBe("Providers");
	expect(categoryOf("/settings/providers/toapis/models")?.label).toBe("Providers");
	expect(categoryOf("/settings/privacy")?.label).toBe("Privacy");
	expect(categoryOf("/settings/security")?.label).toBe("Security");
	expect(categoryOf("/settings/diagnostics")?.label).toBe("Diagnostics");
	expect(categoryOf("/settings/privacyx")).toBeUndefined();
	expect(categoryOf("/settings")).toBeUndefined();
	expect(categoryOf("/image")).toBeUndefined();
});

test("only a provider with a second section gets sub-tabs", () => {
	expect(providerSections.poyo.map(({ label }) => label)).toEqual(["General"]);
	expect(providerSections.toapis.map(({ label, path }) => [label, path])).toEqual([
		["General", ""],
		["Models", "/models"],
	]);
});
