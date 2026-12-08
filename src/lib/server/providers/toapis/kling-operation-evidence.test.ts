import { expect, test } from "bun:test";
import {
	assertKlingInventoryPins,
	type KlingModel,
	klingEvidenceProblems,
	klingOperationEvidence,
} from "./kling-operation-evidence";
import inventory from "./video-rows-inventory.json";

test("binds every Kling verdict to its exact operation and source lines", () => {
	expect(
		klingOperationEvidence.map(({ key, state, excerpts }) => [
			key.model,
			key.operation,
			state,
			excerpts.map(({ line }) => line),
		]),
	).toEqual([
		["kling-v2-6", "image-reference-to-video", "alias", [102, 106, 151]],
		["kling-v2-6", "frame-and-image-reference-to-video", "unsupported", [81]],
		["kling-v3", "image-reference-to-video", "alias", [103, 107, 203]],
		["kling-v3", "frame-and-image-reference-to-video", "unsupported", [82]],
		["kling-v3", "image-and-motion-video-to-video", "pending", [111, 205]],
		["kling-v3", "multi-shot-video-generation", "pending", [129, 133, 135, 136]],
	]);
	for (const record of klingOperationEvidence) {
		const { key, source } = record;
		const pin = inventory.text.find(({ model }) => model === key.model);
		if (!pin) throw new Error(`Missing inventory pin for ${key.model}.`);
		expect(key.provider).toBe("toapis");
		expect(key.route).toBe("POST /v1/videos/generations");
		expect(source).toEqual({
			observedOn: "2026-12-06",
			url: `${pin.source}.md`,
			sha256: String(pin.sha256),
		});
		if (record.state === "alias") {
			expect(record.target).toEqual({ ...key, operation: "first-frame-to-video" });
		}
	}
});

test("the reviewed Kling guide pins cannot follow an inventory re-pin", () => {
	assertKlingInventoryPins();
	for (const change of [
		{ sha256: "0".repeat(64) },
		{ source: "https://docs.toapis.com/docs/en/api-reference/videos/moved/generation" },
	]) {
		const pins = inventory.text.map((row) =>
			row.model === "kling-v3" ? { ...row, ...change } : row,
		);
		expect(() => assertKlingInventoryPins(pins)).toThrow("kling-v3 needs evidence re-review");
	}
	const pins = inventory.text.filter(({ model }) => model !== "kling-v3");
	expect(() => assertKlingInventoryPins(pins)).toThrow("kling-v3 needs evidence re-review");
});

function evidence(model: KlingModel, operation: string) {
	const record = klingOperationEvidence.find(
		({ key }) => key.model === model && key.operation === operation,
	);
	if (!record) throw new Error(`Missing evidence for ${model} ${operation}.`);
	return record;
}

test("records reject unreviewed sources and changed Markdown bytes", () => {
	const record = evidence("kling-v3", "frame-and-image-reference-to-video");
	expect(klingEvidenceProblems(record)).toEqual([]);
	expect(klingEvidenceProblems(record, "# Changed guide\r\n")).toEqual([
		"source hash does not match the reviewed pin",
	]);
	for (const change of [
		{ url: "https://example.com/fixture.md" },
		{ sha256: "0".repeat(64) },
		{ observedOn: "2026-12-07" },
	]) {
		expect(klingEvidenceProblems({ ...record, source: { ...record.source, ...change } })).toEqual([
			expect.stringContaining("expected guide"),
		]);
	}
});

test.each(["kling-v2-6", "kling-v3"] as const)(
	"%s alias requires all three reviewed excerpts",
	(model) => {
		const record = evidence(model, "image-reference-to-video");
		expect(klingEvidenceProblems(record)).toEqual([]);
		for (const removed of record.excerpts) {
			const excerpts = record.excerpts.filter((item) => item !== removed);
			expect(klingEvidenceProblems({ ...record, excerpts })).toEqual([
				`missing required evidence line ${removed.line}`,
			]);
		}
	},
);

test("v3 motion duration evidence cannot come from the character orientation line", () => {
	const record = evidence("kling-v3", "image-and-motion-video-to-video");
	expect(klingEvidenceProblems(record)).toEqual([]);
	const excerpts = record.excerpts.map((item) =>
		item.line === 205 ? { line: 184, quote: "follows reference video" } : item,
	);
	expect(klingEvidenceProblems({ ...record, excerpts })).toEqual([
		"unexpected evidence line 184",
		"missing required evidence line 205",
	]);
	const shortened = record.excerpts.map((item) =>
		item.line === 205 ? { ...item, quote: "follows reference video" } : item,
	);
	expect(klingEvidenceProblems({ ...record, excerpts: shortened })).toEqual([
		"line 205 does not match its full reviewed quote",
	]);
});

test("an excerpt cannot substitute a duplicate or another reviewed line", () => {
	const record = evidence("kling-v3", "image-reference-to-video");
	const [role, precedence, input] = record.excerpts;
	expect(klingEvidenceProblems({ ...record, excerpts: [role, role, input] })).toEqual([
		"duplicate evidence line 103",
		"missing required evidence line 107",
	]);
	expect(
		klingEvidenceProblems({
			...record,
			excerpts: [role, { ...precedence, quote: role.quote }, input],
		}),
	).toEqual(["line 107 does not match its full reviewed quote"]);
});
