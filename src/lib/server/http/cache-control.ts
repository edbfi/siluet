/** The `cache-control` every response from the hook carries, by route. */
export function cacheControl(route: string | null, fromHistory = false) {
	return route?.startsWith("/gallery/[jobId]/media") ||
		route?.startsWith("/gallery/[jobId]/export") ||
		route?.startsWith("/gallery/[jobId]/poster") ||
		route?.startsWith("/gallery/[jobId]/thumbnail") ||
		route === "/image/files/[draft]/[handle]" ||
		route === "/jobs" ||
		route?.startsWith("/jobs/") ||
		(fromHistory && (route === "/image" || route === "/video")) ||
		route === "/activity"
		? "private, no-store"
		: "no-store";
}
