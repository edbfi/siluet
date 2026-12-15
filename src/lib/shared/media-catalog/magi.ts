import { frameOperations } from "./frame-roles";

export const operations = ["text-to-video", ...frameOperations] as const;
export const route = "POST /v1/videos/generations";

export function isMagiKey(key: unknown) {
	return (
		!!key &&
		typeof key === "object" &&
		"provider" in key &&
		key.provider === "toapis" &&
		"route" in key &&
		key.route === route &&
		"model" in key &&
		key.model === "magi-2" &&
		"operation" in key &&
		operations.some((operation) => operation === key.operation)
	);
}
