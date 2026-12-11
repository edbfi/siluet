/** The `cache-control` every response from the hook carries, by route. */
export function cacheControl(route: string | null, fromHistory = false) {
	return route?.startsWith("/gallery/[jobId]/media") ||
		route === "/image/files/[draft]/[handle]" ||
		route === "/jobs" ||
		route === "/jobs/[jobId]/prompt" ||
		route === "/jobs/prompts/state" ||
		(fromHistory && (route === "/image" || route === "/video")) ||
		route === "/activity"
		? "private, no-store"
		: "no-store";
}
