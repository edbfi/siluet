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
import { committedBaseline, drift, mirrorPath, quoteProblems } from "./drift";
import { firstFrameEvidence, firstFrameEvidenceBinds } from "./first-frame-evidence";
import { holds, sentOptions, videoCells } from "./holds";
import { pickerRows } from "./picker";
import { sha256 } from "./project";
import { kling4Evidence, klingEvidenceFor } from "./providers/poyo/kling4";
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
		if (!resolution)
			expect(["kling-2.1/standard", "kling-3.0-turbo/standard", "kling-o3/standard"]).toContain(
				bound.model,
			);
		const replacement = {
			...(resolution ?? bound.options[0]),
			field: "resolution",
			domain: { values: ["720p"] },
		};
		expect(
			firstFrameEvidenceBinds(
				{
					...bound,
					options: [...bound.options.filter((option) => option !== resolution), replacement],
				},
				evidence,
			),
		).toBe(false);
		expect(
			firstFrameEvidenceBinds(
				{
					...bound,
					options: [...bound.options, { ...replacement, field: "ratio" }],
				},
				evidence,
			),
		).toBe(false);
		if (evidence.operation) {
			expect(firstFrameEvidenceBinds(bound, { ...evidence, pairQuote: "another model" })).toBe(
				false,
			);
		}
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

test("Hailuo binds a scalar starting image and both published tiers while holding 1080p", () => {
	const source = row("hailuo-2.3");
	const record = firstFrameEvidence.find(({ model }) => model === source.model);
	if (!record) throw new Error("Missing Hailuo starting image evidence");
	const cells = videoCells(source, operation);
	expect(cells.offered).toEqual([{ resolution: "768p" }]);
	expect(cells.held.map(({ cell }) => cell)).toEqual([{ resolution: "1080p" }]);
	const options = source.options.filter(({ field }) => field !== "resolution");
	const slot = source.frames?.[operation]?.[0];
	if (!slot) throw new Error("Missing Hailuo starting image slot");
	for (const change of [
		{ inputs: ["image_urls"] },
		{ frames: { [operation]: [{ ...slot, index: 0 }] } },
		{ options },
		{
			options: source.options.map((option) =>
				option.field === "resolution" ? { ...option, domain: { values: ["768p"] } } : option,
			),
		},
	])
		expect(firstFrameEvidenceBinds({ ...source, ...change }, record)).toBe(false);
	for (const pages of [["hailuoHost"], ["hailuoPage"]])
		expect(firstFrameEvidenceBinds(source, { ...record, pages })).toBe(false);
});

test("Hailuo watches the whole Leonardo guide and rechecks the image mode on a repin", () => {
	const baseline = committedBaseline();
	const url = "https://docs.leonardo.ai/v1.0/docs/hailuo-23.md";
	const watched = baseline.pages.filter((page) => page.url === url);
	expect(watched).toEqual([
		{
			kind: "frame-source",
			url,
			sha256: "683c843215598fec7f6f1132b10129b88f667fef39198dfb5829a2f565b52fbf",
			note: "C1 first frame: hailuo-2.3",
		},
	]);
	const text = "# Hailuo 2.3\n\nText-to-video outputs are fixed to a 16:9 aspect ratio.";
	const result = drift({ ...baseline, pages: [{ ...watched[0], sha256: sha256(text) }] }, (path) =>
		path === mirrorPath(url) ? text : undefined,
	);
	expect(result.findings).toContainEqual(
		expect.objectContaining({ subject: url, detail: "Hailuo 2.3 frame quote missing" }),
	);
});

test("C1 watches the whole model and framing section through incidental HTML changes", () => {
	// Wan 2.2 Fast shares its existing C1 digest with G7’s text-only output review.
	const pages = committedBaseline().pages;
	const watched = pages.filter(({ note }) => note.startsWith("C1 first frame:"));
	expect(watched).toHaveLength(17);
	expect(new Set(watched.map(({ url }) => url)).size).toBe(17);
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

test("Kling 4.5 Preview uses Poyo.ai’s paired frame instructions independently of Kling 4.0", () => {
	const baseline = committedBaseline();
	const manual = baseline.pages.find(({ url }) => url.endsWith("/kling-4-5-preview.md"));
	if (!manual) throw new Error("Missing Kling 4.5 manual");
	const text = "In **image-to-video** mode the output follows the starting frame's aspect ratio.";
	const result = drift({ ...baseline, pages: [{ ...manual, sha256: sha256(text) }] }, (path) =>
		path === mirrorPath(manual.url) ? text : undefined,
	);
	expect(result.findings).toContainEqual(
		expect.objectContaining({
			subject: manual.url,
			detail: "Kling 4.5 Preview frame quote missing",
		}),
	);
});

test("Kling 4.0 watches its eight sources and binds the provider Save ceiling across modes", () => {
	const pages = committedBaseline().pages;
	for (const evidence of Object.values(kling4Evidence)) {
		const page = pages.find((page) => page.url === evidence.url);
		if (!page) throw new Error(evidence.url);
		expect(page.sha256).toBe(evidence.sha256);
		// A repin to new bytes cannot compensate for a missing quotation.
		const text = evidence.quotes.slice(1).join("\n");
		const result = drift(
			{ ...committedBaseline(), pages: [{ ...page, sha256: sha256(text) }] },
			(path) => (path === mirrorPath(page.url) ? text : undefined),
		);
		expect(result.findings).toContainEqual(
			expect.objectContaining({ subject: page.url, detail: "Kling 4.0 evidence quote missing" }),
		);
	}
	const source = row("kling-4.0");
	for (const mode of [
		"text-to-video",
		"reference-to-video",
		operation,
		"first-and-last-frame-to-video",
	] as const) {
		const bound = queueRow(source, mode);
		if (typeof bound === "string") throw new Error(bound);
		expect(bound.save).toEqual({
			seconds: 30,
			basis: "provider",
			quote: "Output duration from 3 to 30 seconds.",
		});
		expect(queueRow({ ...source, rest: "stale" }, mode)).toContain("evidence changed");
	}
});

test("Kling 4.0 holds changed subject evidence even with refreshed page hashes", () => {
	const baseline = committedBaseline();
	const bound = klingEvidenceFor("reference-to-video");
	if (!("referenceQuotes" in bound)) throw new Error("Missing subject evidence");
	for (const source of ["manual", "api"] as const) {
		const evidence = kling4Evidence[source];
		const page = baseline.pages.find((p) => p.url === evidence.url);
		if (!page) throw new Error(evidence.url);
		const text = [...evidence.quotes, ...bound.referenceQuotes[source].slice(0, -1)].join("\n");
		const result = drift({ ...baseline, pages: [{ ...page, sha256: sha256(text) }] }, (path) =>
			path === mirrorPath(page.url) ? text : undefined,
		);
		expect(result.findings).toContainEqual(
			expect.objectContaining({ subject: page.url, detail: "Kling 4.0 evidence quote missing" }),
		);
	}
	const source = row("kling-4.0");
	for (const changed of [
		{ catalog: "changed" },
		{ inputs: source.inputs.filter((input) => input !== "kling_elements") },
	]) {
		expect(queueRow({ ...source, ...changed }, "reference-to-video")).toEqual(expect.any(String));
	}
});

test("Kling 4.0 requalification is scoped to the operations using each source", () => {
	for (const [source, page] of Object.entries(kling4Evidence)) {
		const before = page.sha256;
		try {
			Object.assign(page, { sha256: "0".repeat(64) });
			for (const mode of [
				"text-to-video",
				"reference-to-video",
				operation,
				"first-and-last-frame-to-video",
			] as const) {
				const affected =
					source === "guide" || source === "frames"
						? mode.startsWith("first-")
						: source === "references"
							? mode === "reference-to-video"
							: source === "prompt"
								? mode === "text-to-video"
								: true;
				expect([source, mode, typeof queueRow(row("kling-4.0"), mode)]).toEqual([
					source,
					mode,
					affected ? "string" : "object",
				]);
			}
		} finally {
			Object.assign(page, { sha256: before });
		}
	}
});

test("Vidu follows the starting frame in the visible image mode alone", () => {
	const page = committedBaseline().pages.find(
		({ url }) => url === firstFramePages.viduFraming.url,
	)?.quoted;
	const section = page?.sections?.[0];
	if (!section) throw new Error("Missing Vidu framing evidence.");
	const frame =
		"Vidu Q4 API Generation Modes on PoYo 01 Image to Video Send one image. It animates it as the first frame and the video keeps the image's aspect ratio.";
	const reference = "02 Reference to Video";
	const check = (html: string) =>
		quoteProblems(html, { ...page, quotes: [], sections: [{ ...section, sha256: sha256(frame) }] });
	const visible = `${frame} ${reference}`;
	expect(check(visible)).toEqual([]);
	expect(check(`<div hidden>${visible}</div>${visible.replace("keeps", "changes")}`)).toEqual([
		`section changed: ${section.from}`,
		`quote not found in ${section.from}: the video keeps the image's aspect ratio`,
	]);
});

test("Grok watches the visible pricing and policy sections even with a duplicate in a script", () => {
	const pages = committedBaseline().pages;
	const url = "https://poyo.ai/models/grok-imagine-video-1-5";
	const evidence = pages.find((page) => page.url === url)?.quoted;
	const watched = evidence?.sections;
	if (!watched) throw new Error("Missing Grok pricing evidence");
	expect(watched.map((s) => s.from)).toEqual([
		"Pricing details",
		"05 Are credits refunded if a request violates xAI terms?",
	]);
	const faq = watched[1];
	const original =
		"05 Are credits refunded if a request violates xAI terms? No. When a request is deemed to violate xAI terms, generation may still be charged, so credits are not refunded for that rejected request. See xAI docs: https://docs.x.ai/developers/models";
	const check = (text: string) =>
		quoteProblems(`<script>${original} 06 Does</script><h3>${text}</h3> 06 Does`, {
			...evidence,
			quotes: [],
			sections: [faq],
		});
	expect(check(original)).toEqual([]);
	expect(check(original.replace("not refunded", "refunded"))).toContain(
		`section changed: ${faq.from}`,
	);
	expect(
		pages.find(
			(page) =>
				page.url === "https://docs.poyo.ai/api-manual/video-series/grok-imagine-video-1-5.md",
		)?.sha256,
	).toBe("20964cea04faa55e045ba2542ebdab7ef9fe127cf64057d820db15b7ae278d81");
});

test("Runway’s O3 guide watches the Standard endpoint tables separately from pricing", () => {
	const { url, sections } = firstFramePages.klingO3Guide;
	const watched = committedBaseline().pages.find((page) => page.url === url);
	expect(watched?.quoted?.sections).toEqual(sections);
	const table = sections[1];
	const fields = table.quotes.join(" ");
	const pricing = "### Kling O3 Standard Pricing";
	const document = [pricing, table.from, fields, table.to].join(" ");
	const check = (body: string) =>
		quoteProblems(body, {
			quotes: [],
			sections: [{ ...table, sha256: sha256(`${table.from} ${fields}`) }],
		});
	expect(check(document)).toEqual([]);
	expect(check(document.replace("Pricing", "New prices"))).toEqual([]);
	expect(check(document.replace(fields, `${fields} New restriction`))).toEqual([
		`section changed: ${table.from}`,
	]);
});
