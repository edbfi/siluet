export const canRunAgain = (state: string) =>
	state === "failed" || state === "rejected" || state === "unsent";

export const promptMissing = "This job's prompt is no longer saved.";

export const promptsUnavailable = "Saved prompts are unavailable.";

export const hasRunAgain = ({ searchParams }: { searchParams: Pick<URLSearchParams, "has"> }) =>
	searchParams.has("from") || searchParams.has("slot") || searchParams.has("continue");

export function clearRunAgain({ searchParams }: URL) {
	searchParams.delete("from");
	searchParams.delete("slot");
	searchParams.delete("continue");
}
