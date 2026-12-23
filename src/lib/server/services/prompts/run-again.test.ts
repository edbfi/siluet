import { expect, mock, test } from "bun:test";
import { loadRunAgain } from "./run-again";

const saved = {
	claimId: "batch",
	savedAt: 1,
	studio: "image",
	prompt: "Keep the lighthouse in frame",
	draft: JSON.stringify({
		v: 1,
		provider: "poyo",
		model: "retired",
		operation: "text-to-image",
		options: { seed: -0.75 },
		text: { negative_prompt: "clouds" },
	}),
} as const;

test("missing and wrong-route requests never read stored prompts", async () => {
	const target = mock(async () => false as const);
	const prefill = mock(async () => ({ value: saved, revision: 3, state: "available" as const }));
	const studio = { jobs: { runAgainTarget: target }, prompts: { prefill } };
	for (const [media, search] of [
		["image", ""],
		["image", "?from=a&from=b"],
		["image", "?from=a&slot=0"],
		["image", "?from=a&slot=1.5"],
		["video", "?from=a&slot=1"],
	] as const) {
		await loadRunAgain(studio, media, new URLSearchParams(search));
	}
	expect(target).not.toHaveBeenCalled();
	await loadRunAgain(studio, "image", new URLSearchParams("from=completed"));
	expect(target).toHaveBeenCalledWith("image", "completed", undefined);
	expect(prefill).not.toHaveBeenCalled();
});

test("prefill reads the claim ID with its revision and keeps finite number values", async () => {
	const target = mock(async () => ({ elements: true }));
	const prefill = mock(async () => ({ value: saved, revision: 3, state: "available" as const }));
	const studio = { jobs: { runAgainTarget: target }, prompts: { prefill } };
	expect(await loadRunAgain(studio, "image", new URLSearchParams("from=batch&slot=2"))).toEqual({
		revision: 3,
		prompt: saved.prompt,
		draft: JSON.parse(saved.draft),
		elements: true,
	});
	expect(target).toHaveBeenCalledWith("image", "batch", 2);
	expect(prefill).toHaveBeenCalledWith("batch");
	expect(await loadRunAgain(studio, "video", new URLSearchParams("from=wrong-studio"))).toEqual({
		message: "This job's prompt is no longer saved.",
	});
});

test("an unreadable target reports unavailable without opening the prompt store", async () => {
	const target = mock(async () => {
		throw new Error("target lookup failed");
	});
	const prefill = mock(async () => ({ value: saved, revision: 3, state: "available" as const }));
	expect(
		await loadRunAgain(
			{ jobs: { runAgainTarget: target }, prompts: { prefill } },
			"image",
			new URLSearchParams("from=batch&slot=2"),
		),
	).toEqual({ message: "Saved prompts are unavailable." });
	expect(prefill).not.toHaveBeenCalled();
});
