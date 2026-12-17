import { expect, test } from "bun:test";
import { derivedWording } from "#lib/shared/image-studio/catalog-review.ts";
import { createDerivedDraft } from "#lib/shared/image-studio/derived.ts";
import { geminiOutput } from "#lib/shared/media-catalog/gemini-output.ts";
import { queueRowFor } from "#lib/shared/media-catalog/image-queue.ts";
import { hasDisclosure, type ReviewTerms } from "./terms";

test("a Gemini Review cannot authorize a different format, omitted quality or older evidence", () => {
	const row = queueRowFor({
		provider: "toapis",
		model: "gemini-3.1-flash-image-official",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw new Error("Missing Gemini 3.1 Flash Official.");
	const draft = createDerivedDraft(row, "Morning mist");
	const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
	const jpeg = { ...draft.options, [geminiOutput.mime]: "image/jpeg" };
	draft.options = { ...jpeg, [geminiOutput.quality]: 0 };
	const bound = derivedWording(row, draft.options);
	const terms: ReviewTerms = {
		token: "review",
		quote: { status: "unknown", reason: "missing-feed", maxAttempts: 1 },
		requiresConsent: true,
		wording: bound,
	};
	expect(hasDisclosure(input, terms, row, bound)).toBe(true);
	for (const wording of [
		derivedWording(row, jpeg),
		derivedWording(row, { ...jpeg, [geminiOutput.quality]: 1 }),
		derivedWording(row, { [geminiOutput.mime]: "image/webp" }),
		{ ...bound, samePath: "Old evidence" },
		{ ...bound, output: undefined },
	])
		expect(hasDisclosure(input, { ...terms, wording }, row, bound)).toBe(false);
});
