import { expect, test } from "bun:test";
import { accessText, type ModelAccess, rateLimitText, resolveAccess } from "./inventory";

const at = Date.UTC(2026, 10, 28, 9, 30, 5);
const access = (state: ModelAccess["state"], extra: Partial<ModelAccess> = {}): ModelAccess => ({
	state,
	revision: 1,
	checkedAt: at,
	basis: "snapshot",
	...extra,
});

test.each([
	[access("listed"), "ToAPIs listed doubao-seedream-5-5 for this key at 2026-11-28 09:30:05 UTC."],
	[
		access("absent"),
		"ToAPIs did not list doubao-seedream-5-5 for this key at 2026-11-28 09:30:05 UTC.",
	],
	[
		access("failed", { failure: "rejected" }),
		"The ToAPIs model check failed at 2026-11-28 09:30:05 UTC (key refused). Check again.",
	],
	[
		access("failed", { failure: "unavailable" }),
		"The ToAPIs model check failed at 2026-11-28 09:30:05 UTC (service unavailable). Check again.",
	],
	[access("stale"), "The ToAPIs model list is more than 24 hours old. Check again."],
	[access("unchecked", { checkedAt: null }), "Check ToAPIs model access."],
	[
		access("disconnected", { checkedAt: null, revision: null }),
		"Connect a readable ToAPIs model key in Settings.",
	],
] as const)("Review and Settings say what the evidence says", (state, text) => {
	expect(accessText(state, "doubao-seedream-5-5")).toBe(text);
});

test("a refused check says when to try again", () => {
	expect(rateLimitText(41.2)).toBe("Three checks a minute per scope. Try again in 42 s.");
});

test("an exact ID on another origin or in another scope leaves access unchecked", () => {
	const key = {
		provider: "toapis",
		model: "fixture",
		route: "POST /fixture",
		operation: "text-to-image",
	};
	const listed = { revision: 1, checkedAt: at, outcome: "succeeded", models: [key.model] } as const;
	for (const snapshot of [
		{ ...listed, origin: "https://toapis.com", scope: "image" },
		{ ...listed, origin: "https://api.toapis.com", scope: "video" },
	] as const) {
		expect(resolveAccess(key, "image", { revision: 1, snapshot }, at).state).toBe("unchecked");
	}
});
