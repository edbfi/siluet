/** The `cache-control` every response from the hook carries, by route. */
export function cacheControl(route: string | null) {
	return route?.startsWith("/gallery/[jobId]/media") ||
		route === "/image/files/[draft]/[handle]" ||
		route === "/activity"
		? "private, no-store"
		: "no-store";
}
