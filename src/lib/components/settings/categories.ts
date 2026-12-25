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
