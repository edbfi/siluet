import { expect, test } from "bun:test";
import { derivedVerifiedOperations } from "./derived-verified";
import {
	manyReferencesClass,
	optionClass,
	poyoAccessNote,
	qualifiedClasses,
	secondRoleClass,
	videoQualifiedClasses,
} from "./eligibility";
import { poyoQueueRows as queueRows } from "./image-queue";

test("booleans and integers join once qwen-image-2.1 qualifies them; a listed-set rule is an enum", () => {
	expect(qualifiedClasses(fixed)).toEqual([
		"prompt",
		"enum",
		"output_format",
		"boolean",
		"integer",
		// mai-image-2.7 qualifies custom WIDTHxHEIGHT sizes (G6).
		"custom size",
	]);
	// Free text and numbers stay unqualified on Poyo.ai images (questions 6 and 3).
	expect(qualifiedClasses(fixed)).not.toContain("free text");
	expect(qualifiedClasses(fixed)).not.toContain("number");
	expect(optionClass({ field: "prompt", kind: "free-text", domain: {} })).toBe("prompt");
	expect(optionClass({ field: "negative_prompt", kind: "free-text", domain: {} })).toBe(
		"free text",
	);
	expect(optionClass({ field: "output_format", kind: "enum", domain: { values: ["png"] } })).toBe(
		"output_format",
	);
	expect(optionClass({ field: "size", kind: "rule", domain: { values: ["1:1"] } })).toBe("enum");
	expect(optionClass({ field: "size", kind: "rule", domain: {} })).toBe("rule");
	expect(optionClass({ field: "seed", kind: "integer", domain: {} })).toBe("integer");
	expect(optionClass({ field: "web", kind: "boolean", domain: {} })).toBe("boolean");
});

// Isolate the two representatives behind the baseline image option classes.
const fixed = derivedVerifiedOperations.filter(
	({ profile }) => profile === "qwen-image-2.1-generate" || profile === "mai-image-2.7-generate",
);

test("a registered image representative adds its input class; video representatives add none", () => {
	const edit = {
		provider: "poyo",
		model: "minimax-h3-image",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	} as const;
	const registered = {
		key: edit,
		classes: [manyReferencesClass],
		profile: "fixture",
		evidence: { d4: "closed-absent", closedBy: "both" },
	} as const;
	const video = {
		...registered,
		key: { ...edit, operation: "text-to-video" },
		classes: ["optional seed"],
	} as const;
	expect(qualifiedClasses(fixed)).toHaveLength(6);
	expect(qualifiedClasses([...fixed, registered])).toEqual([
		...qualifiedClasses(fixed),
		manyReferencesClass,
	]);
	expect(qualifiedClasses([...fixed, registered, registered, video])).toEqual(
		qualifiedClasses([...fixed, registered]),
	);
	expect(manyReferencesClass).toBe("more than 10 references");
	expect(secondRoleClass).toBe("second-role reference");
});

test("the access note says what Siluet checked and what Poyo.ai does not publish", () => {
	expect(poyoAccessNote).toBe(
		"Poyo.ai does not publish per-key model access. Siluet has checked only that this key works.",
	);
});

test("Poyo.ai video classes ignore ToAPIs representatives", () => {
	expect(videoQualifiedClasses()).toContain("reference video");
	expect(
		videoQualifiedClasses(
			derivedVerifiedOperations.filter(({ key }) => key.model !== "wan3.0-reference-to-video"),
		),
	).not.toContain("reference video");
	expect(videoQualifiedClasses()).toContain("image references");
});

test("nano-banana-pro and wan-2.7-image and -pro queue once booleans and integers qualify", () => {
	const textToImage = (model: string) =>
		queueRows.find((row) => row.key.model === model && row.key.operation === "text-to-image");
	const models = queueRows
		.filter((row) => row.key.operation === "text-to-image")
		.map((row) => row.key.model);
	for (const model of ["nano-banana-pro", "wan-2.7-image", "wan-2.7-image-pro", "qwen-image-2.1"])
		expect(models).toContain(model);
	const pro = textToImage("nano-banana-pro");
	expect(pro?.fields.find((field) => field.wire === "enable_web_search")).toEqual({
		wire: "enable_web_search",
		kind: "boolean",
		preselect: false,
	});
	const wan = textToImage("wan-2.7-image");
	expect(wan?.fields.find((field) => field.wire === "seed")).toEqual({
		wire: "seed",
		kind: "integer",
		optional: true,
	});
});
