export const canRunAgain = (state: string) =>
	state === "failed" || state === "rejected" || state === "unsent";

export const promptMissing = "This job's prompt is no longer saved.";

export const promptsUnavailable = "Saved prompts are unavailable.";

export const hasRunAgain = ({
	pathname,
	searchParams,
}: {
	pathname: string;
	searchParams: Pick<URLSearchParams, "has">;
}) =>
	searchParams.has("from") ||
	searchParams.has("slot") ||
	(pathname === "/image" && searchParams.has("continue"));

export function clearRunAgain({ pathname, searchParams }: URL) {
	searchParams.delete("from");
	searchParams.delete("slot");
	// The client hook also clears consumed parameters from SvelteKit data requests.
	if (pathname === "/image" || pathname === "/image/__data.json") searchParams.delete("continue");
}
