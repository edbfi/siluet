export const settingsCategories = [
	{ id: "providers", label: "Providers", href: "/settings/providers" },
	{ id: "enhancer", label: "Prompt enhancer", href: "/settings/enhancer" },
	{ id: "privacy", label: "Privacy", href: "/settings/privacy" },
	{ id: "storage", label: "Storage", href: "/settings/storage" },
	{ id: "security", label: "Security", href: "/settings/security" },
	{ id: "appearance", label: "Appearance", href: "/settings/appearance" },
	{ id: "diagnostics", label: "Diagnostics", href: "/settings/diagnostics" },
] as const;

/** The category a Settings path belongs to, matched by whole path segments. */
export function categoryOf(pathname: string) {
	return settingsCategories.find(
		({ href }) => pathname === href || pathname.startsWith(`${href}/`),
	);
}
