// Settings categories and provider sections (docs/SPEC-settings.md). Browser-safe: the
// Settings layout and the studio shell's location both read them.
import type { ProviderId } from "../providers/connections";

export const settingsCategories = [
	{ id: "providers", label: "Providers", href: "/settings/providers" },
	{ id: "privacy", label: "Privacy", href: "/settings/privacy" },
	{ id: "security", label: "Security", href: "/settings/security" },
	{ id: "appearance", label: "Appearance", href: "/settings/appearance" },
	{ id: "diagnostics", label: "Diagnostics", href: "/settings/diagnostics" },
] as const;

export type SettingsCategory = (typeof settingsCategories)[number];

/** The category a Settings path belongs to, matched by whole path segments. */
export function categoryOf(pathname: string): SettingsCategory | undefined {
	return settingsCategories.find(
		({ href }) => pathname === href || pathname.startsWith(`${href}/`),
	);
}

export const providerNames: Record<ProviderId, string> = { poyo: "Poyo.ai", toapis: "ToAPIs" };

/** A provider's sections, General first. One section shows no sub-tab row. */
export const providerSections: Record<ProviderId, readonly { label: string; path: string }[]> = {
	poyo: [{ label: "General", path: "" }],
	toapis: [
		{ label: "General", path: "" },
		{ label: "Models", path: "/models" },
	],
};
