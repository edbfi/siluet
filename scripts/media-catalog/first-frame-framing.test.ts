import { expect, test } from "bun:test";
import type { VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { coverage } from "./coverage";
import { deriveRows } from "./derive";
import { excludedOn } from "./domains";
import { committedBaseline, quoteProblems } from "./drift";
import { firstFrameEvidence, firstFrameEvidenceBinds } from "./first-frame-evidence";
import { holds, sentOptions, videoCells } from "./holds";
import { pickerRows } from "./picker";
import { sha256 } from "./project";
import { queueRow, shippedRow } from "./queue-build";
import firstFramePages from "./sources/first-frame-pages.json";

const operation = "first-frame-to-video";
const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};

test.each([
	["grok-imagine-video-1.5", ["480p", "720p"], true],
	["happy-horse", ["720p"], true],
	["happy-horse-1.1", ["720p"], true],
	["wan2.2-image-to-video-fast", [], false],
	["wan2.5-image-to-video", ["480p", "720p"], false],
	["wan2.6-image-to-video", [], false],
	["vidu-q4", ["540p", "720p"], false],
	["seedance-1.0-pro", [], false],
] as const)(
	"%s has operation-specific frame evidence separate from Queue",
	(model, tiers, admits) => {
		const candidate = row(model);
		const cells = videoCells(candidate, operation);
		expect(cells.fields).toEqual(["resolution"]);
		expect(cells.offered.map(({ resolution }) => resolution)).toEqual([...tiers]);
		const admission = queueRow(candidate, operation);
		expect(typeof admission === "object").toBe(admits);
		if (typeof admission !== "string") {
			expect(admission.frames).toMatchObject([{ wire: "image_urls", index: 0, role: "start" }]);
			expect(admission.save).toMatchObject({ seconds: 15, basis: "provider" });
			expect(admission.fields.find(({ wire }) => wire === "resolution")?.preselect).toBe("720p");
			expect(admission.following).toBe(true);
		}
	},
);

test("Vidu Q4's first-frame example separately names no file", () => {
	const vidu = row("vidu-q4");
	expect(holds(vidu, operation).output).toContain("names no file");
	expect(vidu.outputPending?.[operation]).toContain("no evidence of one output");
	expect(excludedOn(vidu, operation).has("generate_audio")).toBe(true);
	expect(excludedOn(vidu, "reference-to-video").has("generate_audio")).toBe(false);
	expect(sentOptions(vidu, "reference-to-video").map(({ field }) => field)).toContain(
		"generate_audio",
	);
	// Fixture lifts just the no-file and count holds so we can inspect the resulting wire.
	const built = queueRow(
		{
			...vidu,
			examples: {},
			outputPending: {},
			counts: { [operation]: null },
		},
		operation,
	);
	if (typeof built === "string") throw new Error(built);
	const fixture = shippedRow(built) as VideoQueueRow;
	const draft = createDerivedVideoDraft(fixture, "A still lake ripples", [
		"https://media.example/lake.png",
	]);
	expect(fixture.fields.map(({ wire }) => wire)).not.toContain("generate_audio");
	expect(buildDerivedVideoBody(fixture, draft).input).not.toHaveProperty("generate_audio");
	expect(
		validateDerivedVideoDraft(fixture, {
			...draft,
			options: { ...draft.options, generate_audio: true },
		}).ok,
	).toBe(false);
});

test("three C1 keys move from A to D and the five Review-only keys remain A", () => {
	const result = coverage({ rows });
	const picker = pickerRows(rows);
	// Wan 2.6 text also moved from A to C. Its admission leaves these first-frame verdicts intact.
	// D11 defers ToAPIs image local GIF for v0.1.0 (B-local −1).
	// Qwen text generation qualifies ToAPIs image free text (B −1, C +2).
	// Nano Banana 3 Standard adds five pending operations and two incomplete composers (A +5, C +2). Midjourney adds 15 A.
	// The ToAPIs ledger adds 14 pending keys (A).
	// Holding Official’s reference edit costs availability: A +1, C −1, D −1.
	// The seven named Qwen ratios cover all four keys (C −4).
	// Seedream 4.5 qualifies nested objects on ToAPIs images (B −1, C +14).
	// Wan 3.0 qualifies ToAPIs video free text (B −1, C +2).
	// Wan frame links move four keys from A to C and D.
	// G8e clears the video reference class and exposes three incomplete composers.
	// Standard Seedance 2.5 keeps four C items and adds four D items.
	// Wan 2.2 Fast text leaves A. Both Flux 3.1 text keys move from A to C and D.
	// Poyo.ai Seedance 2.5’s two frame keys move from A to D (1080p and 4k codec holds).
	expect(result.tagBlocking).toBe(609);
	expect(result.blocking).toEqual({ A: 409, B: 11, "B-local": 3, C: 96, D: 90, E: 0 });
	const expected = [
		["grok-imagine-video-1.5", "D", "no qualified starting-frame range"],
		["happy-horse", "D", "no qualified starting-frame range"],
		["happy-horse-1.1", "D", "no qualified starting-frame range"],
		["wan2.2-image-to-video-fast", "A", "bind Wan 2.2 Fast to Flash"],
		["wan2.5-image-to-video", "A", "no evidence of one output"],
		["wan2.6-image-to-video", "A", "720p first-frame ceiling"],
		["vidu-q4", "A", "names no file"],
		["seedance-1.0-pro", "A", "omitted-ratio default"],
	] as const;
	for (const [model, kind, reason] of expected) {
		const blockers = result.tag.filter(
			({ key }) => key?.provider === "poyo" && key.model === model && key.operation === operation,
		);
		expect(blockers.map((item) => item.kind)).toEqual([kind]);
		expect(blockers[0].reason).toContain(reason);
		const picked = picker.find((entry) => entry.model === model);
		expect(picked?.queue?.includes(operation) ?? false).toBe(kind === "D");
		if (kind === "A") {
			expect(picked?.reason).toContain(
				model === "wan2.5-image-to-video" ? "returns one video" : reason,
			);
		}
	}
});

test.each(["wan2.2-image-to-video-fast", "wan2.6-image-to-video"])(
	"%s still needs one output when its frame, role and duration are supplied",
	(model) => {
		const wan = row(model);
		const duration = row("happy-horse").options.find(({ field }) => field === "duration");
		if (!duration) throw new Error("Missing duration fixture.");
		const firstFrames = { [model]: { tiers: ["720p"], source: "Fixture" } };
		const fixture = {
			...wan,
			options: [...wan.options.filter(({ field }) => field !== "duration"), duration],
			frames: {
				[operation]: [
					{
						wire: "image_urls",
						role: "start" as const,
						index: 0,
						quote: "Fixture starting frame.",
					},
				],
			},
		};
		expect(holds(fixture, operation, { firstFrames })).toEqual({});
		expect(queueRow(fixture, operation, { records: { firstFrames } })).toBe(
			"no evidence of one output",
		);
	},
);

test("each C1 record binds both expanded schemas, tier domain, mode and absent ratio wire", () => {
	for (const evidence of firstFrameEvidence) {
		const bound = row(evidence.model);
		expect(firstFrameEvidenceBinds(bound, evidence)).toBe(true);
		expect(firstFrameEvidenceBinds({ ...bound, catalog: "stale" }, evidence)).toBe(false);
		expect(firstFrameEvidenceBinds({ ...bound, rest: "stale" }, evidence)).toBe(false);
		expect(firstFrameEvidenceBinds({ ...bound, operations: ["text-to-video"] }, evidence)).toBe(
			false,
		);
		const resolution = bound.options.find(({ field }) => field === "resolution");
		if (!resolution) throw new Error("Missing resolution.");
		const replacement = { ...resolution, domain: { values: ["720p"] } };
		expect(
			firstFrameEvidenceBinds(
				{
					...bound,
					options: bound.options.map((option) => (option === resolution ? replacement : option)),
				},
				evidence,
			),
		).toBe(false);
		expect(
			firstFrameEvidenceBinds(
				{
					...bound,
					options: [...bound.options, { ...resolution, field: "ratio" }],
				},
				evidence,
			),
		).toBe(false);
		if (evidence.framing) {
			const [source, , rule] = evidence.framing;
			expect(
				firstFrameEvidenceBinds(bound, { ...evidence, framing: [source, "a sibling model", rule] }),
			).toBe(false);
		}
	}
	// A matching Flash tier list and a ToAPIs text measurement provide no Poyo.ai frame verdict.
	const fast = row("wan2.2-image-to-video-fast");
	expect(videoCells(fast, operation).held.map(({ cell }) => cell.resolution)).toEqual([
		"480p",
		"720p",
	]);
	expect(videoCells(row("wan2.6-image-to-video"), operation).offered).toEqual([]);
	expect(videoCells(row("seedance-1.0-pro"), operation).offered).toEqual([]);
});

test("C1 watches the whole model and framing section through incidental HTML changes", () => {
	// Wan 2.2 Fast shares its existing C1 digest with G7’s text-only output review.
	const pages = committedBaseline().pages;
	const watched = pages.filter(({ note }) => note.startsWith("C1 first frame:"));
	expect(watched).toHaveLength(8);
	expect(new Set(watched.map(({ url }) => url)).size).toBe(8);
	expect(pages.filter(({ url }) => url === firstFramePages.wan22.url)).toMatchObject([
		{ ...firstFramePages.wan22, kind: "poyo-model", verdict: { problems: [] } },
	]);
	const html =
		'<article data-trace="first"><h2>Example I2V</h2><table><tr><th>Model</th><th>Resolution</th></tr><tr><td>Example 1.5</td><td>480p, 720p</td></tr></table><p>Output follows the first frame.</p><h2>Other mode</h2></article>';
	const section =
		"Example I2V | Model | Resolution | | Example 1.5 | 480p, 720p | Output follows the first frame.";
	const evidence = {
		quotes: [],
		sections: [
			{
				from: "Example I2V",
				to: "Other mode",
				tableCells: true,
				sha256: sha256(section),
				quotes: ["Example 1.5", "480p, 720p", "Output follows the first frame."],
			},
		],
	};
	expect(quoteProblems(html, evidence)).toEqual([]);
	expect(
		quoteProblems(html.replace('data-trace="first"', 'data-trace="second"'), evidence),
	).toEqual([]);
	for (const changed of [
		html.replace("480p, 720p", "480p"),
		html.replace("Example 1.5", "Example 1.5 Lite"),
		html.replace("follows", "crops"),
		html.replace("<h2>Other mode", "<p>Wide inputs are now cropped.</p><h2>Other mode"),
	])
		expect(quoteProblems(changed, evidence)).toContain("section changed: Example I2V");
});
