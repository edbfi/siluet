import { frameOperations } from "./frame-roles";

// ToAPIs H3 generation 46–75, 101, 148–156, 204–206. Keep text ratios and
// resolution defaults out of these automatically framed requests.
export const models = [
	["MiniMax-H3", ["768p"], 4, "2K"],
	["MiniMax-H3-Highspeed", ["480P", "768P"], 4],
	["MiniMax-H3-Lite", ["480P", "768P"], 4],
	["MiniMax-H3-Max", ["480P", "768P"], 5, "1080P"],
] as const;
export const route = "POST /v1/videos/generations";

// Stored jobs keep strict MP4 handling even if a future re-pin blocks Queue.
export function isH3Frame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		key.route === route &&
		models.some(([model]) => model === key.model) &&
		frameOperations.some((operation) => operation === key.operation)
	);
}
