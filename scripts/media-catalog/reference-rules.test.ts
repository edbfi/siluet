// G8b: the reference-mode ratio records (rule (a) prose and rule (b) example), the cells they
// release, the remaining holds and the per-row rules of reference mode.
import { describe, expect, test } from "bun:test";
import { frameBounds } from "../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type { ExplicitRatio } from "../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { explicitRatios } from "../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { cellVerdict } from "../../src/lib/server/providers/poyo/catalog/frames/verdict";
import {
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import {
	dispositionBilling,
	videoDispositions,
} from "../../src/lib/server/providers/poyo/catalog/video/dispositions";
import { videoRules } from "../../src/lib/server/providers/poyo/catalog/video/rules";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import {
	happyHorsePromptLimit,
	videoPromptBytes,
} from "../../src/lib/shared/video-studio/prompt-limit";
import { coverage } from "./coverage";
import { deriveRows, narrowedDomain, pinned, qualifierProblems, staleBindings } from "./derive";
import { firstHold, holdSentences, holds, videoCells } from "./holds";
import { frameRecordBinds } from "./providers/poyo/frames";
import { queueRow, rowSchemas } from "./queue-build";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const r2v = "reference-to-video";
const pages = pinned.pages ?? {};

/**
 * The reference-mode ratio records, each by its rule: H3 Max's and Vidu Q4's, then those of the
 * rows that queue.
 */
const registeredRecords: Record<string, "prose" | "example"> = {
	"h3-max": "prose",
	happywan: "prose",
	"happywan-prime": "prose",
	"veo3.1-fast-official": "prose",
	"veo3.1-quality-official": "example",
	"vidu-q4": "prose",
	// The declared and open-absent rows.
	"grok-imagine-video-1.5": "prose",
	"happy-horse": "prose",
	"happy-horse-1.1": "prose",
	"seedance-2-fast": "example",
	"wan2.7-reference-to-video": "example",
	"runway-gen-4.5": "example",
	// The closed-absent rows.
	"flux-3.1/reference-to-video": "example",
	"gemini-omni-1.1-flash": "example",
	"gemini-omni-1.2-flash": "example",
	"kling-4.0": "prose",
	"kling-4.0-flash": "prose",
	"magi-2": "prose",
	"muse-video-2": "prose",
	"pixverse-v7": "prose",
	"seedance-2.5-flash": "example",
	// Wan 3.0 and its Prime, on Alibaba Cloud's pages (decisions, "Vendor frame evidence").
	"wan3.0-reference-to-video": "prose",
	"wan3.0-prime-reference-to-video": "prose",
	// Seedance 2.0, 2.0 Mini and 2.5 on Runway's and BytePlus' pages (owner decisions, 2026-12-10),
	// and Kling O3 4K on its own field.
	"seedance-2": "prose",
	"seedance-2-mini": "prose",
	"seedance-2.5": "prose",
	"kling-o3/4K": "prose",
};
const referenceRecords = explicitRatios.filter((record) => record.operations.includes(r2v));
const recordOf = (model: string) =>
	referenceRecords.find((record) => record.model === model) as ExplicitRatio;
/** The two rule (b) records the example tests vary: one JSON example, one YAML. */
const geminiExample = recordOf("gemini-omni-1.1-flash");
const fastExample = recordOf("seedance-2-fast");

describe("reference-mode ratio records (G8b)", () => {
	test("the registered records, each by its rule, and every frame record names its rule too", () => {
		expect(
			Object.fromEntries(referenceRecords.map((record) => [record.model, record.rule])),
		).toEqual(registeredRecords);
		for (const record of referenceRecords) expect(record.operations).toEqual([r2v]);
		expect(explicitRatios.every((record) => !!record.rule)).toBe(true);
		expect(staleBindings(rows)).toEqual([]);
	});

	test("each record is stale on a changed hash, and a vendor's when its words leave the pages", () => {
		for (const record of referenceRecords) {
			expect(frameRecordBinds(record, true, rows, pages)).toBe(true);
			const { source } = record;
			const stale = (
				source.kind === "vendor"
					? {
							...record,
							source: {
								...source,
								sources: source.sources.map((page) => ({
									...page,
									quote: page.quote.replace(source.quote, "Ratio follows the references."),
								})),
							},
						}
					: { ...record, source: { ...source, sha256: "0".repeat(64) } }
			) as ExplicitRatio;
			expect(frameRecordBinds(stale, true, rows, pages)).toBe(false);
			expect(staleBindings(rows, [], [], [], [], undefined, [], [], [], [stale])).toEqual([
				`${record.model} reference-to-video (ratio note)`,
			]);
		}
	});

	test("a vendor's prose binds only as prose, naming reference mode, in the pages it cites", () => {
		const wan = recordOf("wan3.0-reference-to-video");
		if (wan.source.kind !== "vendor") throw new Error("Wan 3.0's record cites no vendor");
		expect(wan.source.sources.map(({ url, sha256 }) => [url, sha256])).toEqual([
			[
				"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference",
				undefined,
			],
			["https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide", undefined],
		]);
		expect(wan.source.quote).toContain("reference assets");
		expect(frameRecordBinds({ ...wan, rule: "example" }, true, rows, pages)).toBe(false);
		expect(frameRecordBinds(wan, false, rows, pages)).toBe(false);
		const unnamed = {
			...wan,
			source: { ...wan.source, quote: "Aspect ratio of the generated video." },
		};
		expect(frameRecordBinds(unnamed as ExplicitRatio, true, rows, pages)).toBe(false);
		// Each documented fixed ratio is available. Adaptive stays held.
		expect(
			cellVerdict(
				"wan3.0-reference-to-video",
				{ resolution: "720p", aspect_ratio: "4:3" },
				{},
				r2v,
			),
		).toMatchObject({ state: "offered", frame: { width: 960, height: 720 } });
		for (const model of ["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"])
			for (const ratio of wan.source.ratios)
				expect(
					cellVerdict(model, { resolution: "1080p", aspect_ratio: ratio }, {}, r2v).state,
				).toBe("offered");
		expect(
			cellVerdict(
				"wan3.0-prime-reference-to-video",
				{ resolution: "720p", aspect_ratio: "adaptive" },
				{},
				r2v,
			),
		).toMatchObject({ state: "unknown", reason: "720p × adaptive: no stated frame" });
		// A tier or ratio the vendor's pages do not state stays held, even where it would fit.
		for (const cell of [
			{ resolution: "960p", aspect_ratio: "16:9" },
			{ resolution: "720p", aspect_ratio: "5:4" },
			{ resolution: "720p", aspect_ratio: "1280*720" },
		])
			expect(cellVerdict("wan3.0-reference-to-video", cell, {}, r2v)).toMatchObject({
				state: "unknown",
				reason: `${cell.resolution} × ${cell.aspect_ratio}: outside the tiers and ratios the vendor documents`,
			});
		// Without the pages that state its tiers and ratios, the record no longer binds.
		const modeOnly = {
			...wan,
			source: {
				...wan.source,
				sources: [{ ...wan.source.sources[1], quote: wan.source.quote }],
			},
		};
		expect(frameRecordBinds(modeOnly, true, rows, pages)).toBe(false);
		// A listed value stands only whole: `9:1` is not read out of `9:16`.
		const partial = { ...wan, source: { ...wan.source, ratios: [...wan.source.ratios, "9:1"] } };
		expect(frameRecordBinds(partial, true, rows, pages)).toBe(false);
	});

	test("rule (a): H3 Max's page prose binds by quote and hash, and a missing quote is refused", () => {
		const h3 = recordOf("h3-max");
		expect(h3.source).toMatchObject({
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/h3-max.md",
			quote: "Reference mode supports the same ratios plus `adaptive`, which is its default.",
		});
		const moved = { ...h3, source: { ...h3.source, quote: "Reference mode supports 21:9 only." } };
		expect(frameRecordBinds(moved as ExplicitRatio, true, rows, pages)).toBe(false);
		// A prose quote must name reference mode: Gemini's field description does not.
		const gemini = explicitRatios.find(
			(record) => record.model === "gemini-omni-1.1-flash" && record.source.kind === "schema",
		) as ExplicitRatio;
		expect(
			frameRecordBinds({ ...gemini, operations: [r2v], rule: "prose" }, true, rows, pages),
		).toBe(false);
		// Vidu Q4's catalog prose names reference-to-video.
		expect(recordOf("vidu-q4").source).toMatchObject({
			kind: "schema",
			source: "catalog",
			quote: "Output aspect ratio for reference-to-video.",
		});
	});

	describe("rule (b): the model's own example sends references and a ratio", () => {
		const withText = (record: ExplicitRatio, text: string) => {
			const url = (record.source as { url: string }).url;
			return {
				...pages,
				[url]: {
					...pages[url],
					ratios: { ...pages[url]?.ratios, [record.model]: { [r2v]: text } },
				},
			};
		};
		const recorded = (record: ExplicitRatio) =>
			pages[(record.source as { url: string }).url]?.ratios?.[record.model]?.[r2v] as string;

		test("JSON (Gemini Omni 1.1 Flash) and YAML (Seedance 2 Fast) both bind", () => {
			expect(recorded(geminiExample)).toContain('"reference_image_urls": [');
			expect(recorded(fastExample)).toContain("reference_image_urls:\n");
			const quoted = recorded(fastExample).replace(/- (https?:\/\/\S+)/, '- "$1"');
			expect(quoted).not.toBe(recorded(fastExample));
			expect(frameRecordBinds(fastExample, true, rows, withText(fastExample, quoted))).toBe(true);
			expect(recorded(fastExample)).toContain("aspect_ratio: '9:16'");
		});

		test("Flux 3.1 binds only its reference example and its own image wire", () => {
			const record = recordOf("flux-3.1/reference-to-video");
			const text = recorded(record);
			expect(text).toContain("reference_audio_urls:");
			expect(text).toContain("aspect_ratio: '16:9'");
			for (const changed of [
				text.replace("image_urls:", "reference_image_urls:"),
				text.replace("image_urls:", "image_urls: []"),
				text.replace(/https:.*\.png/, ""),
				text.replace(record.model, "flux-3.1/image-to-video"),
				text.replace("16:9", "auto"),
			])
				expect(frameRecordBinds(record, true, rows, withText(record, changed))).toBe(false);
		});

		test("an example without a ratio, with empty references, or naming another model is refused", () => {
			for (const record of [geminiExample, fastExample]) {
				const noRatio = recorded(record).replace(/.*aspect_ratio.*\n?/, "");
				expect(frameRecordBinds(record, true, rows, withText(record, noRatio))).toBe(false);
			}
			const empty = recorded(geminiExample).replace(
				/"reference_image_urls": \[[\s\S]*?\]/,
				'"reference_image_urls": []',
			);
			expect(frameRecordBinds(geminiExample, true, rows, withText(geminiExample, empty))).toBe(
				false,
			);
			const yamlEmpty = recorded(fastExample).replace(
				/reference_image_urls:\n(\s+- .*\n)+/,
				"reference_image_urls: []\n",
			);
			expect(frameRecordBinds(fastExample, true, rows, withText(fastExample, yamlEmpty))).toBe(
				false,
			);
			// Seedance 2 cannot bind Seedance 2 Fast's example: the record must name its own model.
			const seedance2 = { ...fastExample, model: "seedance-2" };
			expect(
				frameRecordBinds(seedance2, true, rows, withText(seedance2, recorded(fastExample))),
			).toBe(false);
		});

		test("only an explicit W:H ratio binds: auto and adaptive are refused in JSON and YAML, quoted or not", () => {
			const json = (value: string) =>
				recorded(geminiExample).replace(/"aspect_ratio": "[^"]+"/, `"aspect_ratio": ${value}`);
			const yaml = (value: string) =>
				recorded(fastExample).replace(/aspect_ratio: '9:16'/, `aspect_ratio: ${value}`);
			const binds = (record: ExplicitRatio, text: string) =>
				frameRecordBinds(record, true, rows, withText(record, text));
			for (const value of ["auto", "adaptive"]) {
				expect([value, binds(geminiExample, json(`"${value}"`))]).toEqual([value, false]);
				for (const form of [value, `'${value}'`, `"${value}"`])
					expect([form, binds(fastExample, yaml(form))]).toEqual([form, false]);
			}
			expect(binds(geminiExample, json('"16:9"'))).toBe(true);
			for (const form of ["9:16", "'9:16'", '"9:16"', "'9:16' # portrait"])
				expect([form, binds(fastExample, yaml(form))]).toEqual([form, true]);
		});

		test("the example's own ratio decides: a second aspect_ratio line or trailing words refuse it", () => {
			const binds = (record: ExplicitRatio, text: string) =>
				frameRecordBinds(record, true, rows, withText(record, text));
			const autoJson = recorded(geminiExample).replace(
				/"aspect_ratio": "[^"]+"/,
				'"aspect_ratio": "auto"',
			);
			// An `auto` example next to an unrelated numeric ratio, in prose or in another block.
			for (const extra of [
				'\nOr send "aspect_ratio": "16:9".',
				'\n```json\n{"aspect_ratio": "16:9"}\n```',
			])
				expect([extra, binds(geminiExample, autoJson + extra)]).toEqual([extra, false]);
			const autoYaml = recorded(fastExample).replace(/aspect_ratio: '9:16'/, "aspect_ratio: auto");
			expect(binds(fastExample, `${autoYaml}\naspect_ratio: 16:9\n`)).toBe(false);
			// Words after the value are not a ratio.
			const tail = recorded(fastExample).replace(
				/aspect_ratio: '9:16'/,
				"aspect_ratio: 9:16 or adaptive",
			);
			expect(binds(fastExample, tail)).toBe(false);
			// YAML reads `9:16#x` as one plain string; only a `#` after whitespace starts a comment.
			for (const form of ["9:16#x", "'9:16'#x"])
				expect([
					form,
					binds(
						fastExample,
						recorded(fastExample).replace(/aspect_ratio: '9:16'/, `aspect_ratio: ${form}`),
					),
				]).toEqual([form, false]);
		});

		test("the example's own media and model decide: another block or prose cannot lend them", () => {
			const binds = (record: ExplicitRatio, text: string) =>
				frameRecordBinds(record, true, rows, withText(record, text));
			const bare = recorded(geminiExample).replace(/"reference_image_urls": \[[\s\S]*?\],?\n/, "");
			expect(bare).not.toContain("reference_image_urls");
			for (const extra of [
				'\nAlso send "reference_image_urls": ["https://example.com/a.png"].',
				`\n\`\`\`json\n{\n  "model": "${geminiExample.model}",\n  "reference_image_urls": ["https://example.com/a.png"]\n}\n\`\`\``,
			])
				expect([extra, binds(geminiExample, bare + extra)]).toEqual([extra, false]);
			// A second block naming the same model is a second example, not this one.
			const twice = `${recorded(geminiExample)}\n"model": "${geminiExample.model}"\n`;
			expect(binds(geminiExample, twice)).toBe(false);
		});

		test("Windows line endings read as the same excerpt, in JSON and YAML", () => {
			const binds = (record: ExplicitRatio, text: string) =>
				frameRecordBinds(record, true, rows, withText(record, text));
			for (const record of [geminiExample, fastExample])
				expect([record.model, binds(record, recorded(record).replace(/\n/g, "\r\n"))]).toEqual([
					record.model,
					true,
				]);
		});

		test("every bound rule (b) excerpt has exactly one aspect_ratio line", () => {
			const bound = explicitRatios.filter(({ rule }) => rule === "example");
			// The two Flux 3.1 examples replace retired Seedance 1.5 Pro’s two.
			expect(bound).toHaveLength(12);
			for (const record of bound)
				for (const operation of record.operations) {
					const text = pages[(record.source as { url: string }).url]?.ratios?.[record.model]?.[
						operation
					] as string;
					const lines = text.split("\n").filter((line) => /aspect_ratio/.test(line));
					expect([record.model, operation, lines.length]).toEqual([record.model, operation, 1]);
				}
		});

		test("the reviewed reference examples stand on their pages: Gemini ×2, Seedance 2 Fast and 2.5 Flash, Wan 2.7", () => {
			for (const [url, model] of [
				["https://poyo.ai/models/gemini-omni-1-1-flash/llms.txt", "gemini-omni-1.1-flash"],
				["https://poyo.ai/models/gemini-omni-1-2-flash/llms.txt", "gemini-omni-1.2-flash"],
				["https://docs.poyo.ai/api-manual/video-series/seedance-2.md", "seedance-2-fast"],
				[
					"https://docs.poyo.ai/api-manual/video-series/seedance-2-5-flash.md",
					"seedance-2.5-flash",
				],
				["https://poyo.ai/models/wan-2-7-video/llms.txt", "wan2.7-reference-to-video"],
			] as const)
				expect([model, pages[url]?.ratios?.[model]?.[r2v]]).toEqual([
					model,
					expect.stringContaining("reference_image_urls"),
				]);
		});
	});
});

describe("reference cells read as text cells through their record", () => {
	test("H3 Max: 1080p 21:9 is over Gallery's frame, adaptive is unknown", () => {
		const { offered, held } = videoCells(row("h3-max"), r2v);
		expect(offered).toHaveLength(17);
		const reason = (resolution: string, ratio: string) =>
			held.find((cell) => cell.cell.resolution === resolution && cell.cell.aspect_ratio === ratio);
		expect(reason("1080p", "21:9")).toMatchObject({ state: "pending", envelope: true });
		for (const aspect_ratio of ["4:3", "3:4"])
			expect(offered).toContainEqual({ resolution: "1080p", aspect_ratio });
		for (const tier of ["480p", "768p", "1080p"])
			expect(reason(tier, "adaptive")).toMatchObject({ state: "unknown", question: 11 });
		expect(held).toHaveLength(4);
	});

	test("auto stays unknown on reference mode, even where a text-mode auto note reads it as 16:9", () => {
		const prose = (model: string): ExplicitRatio => ({
			model,
			operations: [r2v],
			rule: "prose",
			source: { kind: "ratio", source: "catalog", field: "aspect_ratio", sha256: "0".repeat(64) },
		});
		for (const model of ["kling-4.0-flash", "seedance-2-fast", "seedance-2.5-flash"]) {
			const verdict = cellVerdict(
				model,
				{ resolution: "720p", aspect_ratio: "auto" },
				{ explicit: [prose(model)] },
				r2v,
			);
			expect([model, verdict.state]).toEqual([model, "unknown"]);
		}
		expect(
			cellVerdict("kling-4.0-flash", { resolution: "720p", aspect_ratio: "auto" }),
		).toMatchObject({ state: "offered" });
	});

	test("H3 Max's two edge cells sit exactly at 1,920 px and are offered", () => {
		for (const [ratio, width, height] of [
			["16:9", 1920, 1080],
			["9:16", 1080, 1920],
		] as const)
			expect(
				cellVerdict("h3-max", { resolution: "1080p", aspect_ratio: ratio }, {}, r2v),
			).toMatchObject({ state: "offered", frame: { width, height } });
	});
});

describe("the Review-only reference keys and their holds", () => {
	const frame = holdSentences.frame;
	// Google's Gemini Omni statement covers text to video alone, so Omni Flash's
	// reference key keeps its WebM hold, read before its frame hold.
	const expected: Record<string, string> = {
		"hailuo-03": frame,
		// Runway's text and keyframe sizes do not cover reference-only requests.
		"kling-o3/pro": frame,
		"kling-o3/standard": frame,
		"omni-flash": holdSentences.output("webm"),
		"vidu-q4": holdSentences.output("none"),
	};
	// Host documentation lifts the frame hold (owner decisions, 2026-12-10): Seedance 2.0, 2.0 Mini
	// and 2.5 queue, and Kling O3 4K's reference key, lifted on Poyo.ai's own 4K statement, stays
	// Review-only on its queue row's reason: no offered cell.
	const lifted = ["seedance-2", "seedance-2-mini", "seedance-2.5", "kling-o3/4K"];

	test("each key's first hold, the output hold before the frame hold", () => {
		for (const [model, sentence] of Object.entries(expected)) {
			const operation = row(model).operations.find((op) =>
				/reference-to-video$/.test(op),
			) as string;
			expect([model, firstHold(holds(row(model), operation))]).toEqual([model, sentence]);
		}
		for (const model of lifted) {
			const operation = row(model).operations.find((op) =>
				/reference-to-video$/.test(op),
			) as string;
			expect([model, holds(row(model), operation)]).toEqual([model, {}]);
		}
		expect(typeof queueRow(row("kling-o3/4K"), r2v)).toBe("string");
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official"])
			expect(holds(row(model), r2v)).toEqual({});
		expect(holds(row("omni-flash"), r2v)).toEqual({ frame, output: holdSentences.output("webm") });
	});

	test("Veo Fast and Quality pairs clear the frame hold while single frames, Omni Flash and Lite remain held", () => {
		// Google's Veo page covers Lite's text alone: its Modalities row says "Image Not supported".
		for (const [model, operation] of [
			["omni-flash", "first-frame-to-video"],
			["veo3.1-lite-official", "first-frame-to-video"],
			["veo3.1-lite-official", "first-and-last-frame-to-video"],
		])
			expect([model, operation, firstHold(holds(row(model), operation))]).toEqual([
				model,
				operation,
				holdSentences.output("webm"),
			]);
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official"]) {
			expect(firstHold(holds(row(model), "first-frame-to-video"))).toBe(frame);
			expect(firstHold(holds(row(model), "first-and-last-frame-to-video"))).toBeUndefined();
		}
	});

	test("the codec filter covers reference mode: Seedance 2's 4k and 2.5's 1080p and 4k stay held", () => {
		for (const [model, codec] of [
			["seedance-2", ["4k"]],
			["seedance-2.5", ["1080p", "4k"]],
		] as const) {
			const { offered, held } = videoCells(row(model), r2v);
			expect(
				offered.some((cell) => (codec as readonly string[]).includes(String(cell.resolution))),
			).toBe(false);
			expect(
				held
					.filter((cell) => cell.reason === "D6 codec: 10-bit HEVC or HDR")
					.every((cell) => (codec as readonly string[]).includes(String(cell.cell.resolution))),
			).toBe(true);
			expect(held.some((cell) => cell.reason === "D6 codec: 10-bit HEVC or HDR")).toBe(true);
			expect(holds(row(model), r2v).frame).toBeUndefined();
		}
	});

	test("G8 covers four Veo pair options and keeps the remaining ten frame items on question 11", () => {
		const { items } = coverage({ rows });
		const webmFrame = new Set([
			"omni-flash",
			"veo3.1-fast-official",
			"veo3.1-quality-official",
			"veo3.1-lite-official",
		]);
		const frameItems = items.filter(
			(item) =>
				item.provider === "poyo" &&
				webmFrame.has(item.model) &&
				/frame-to-video$/.test(item.operation) &&
				["resolution", "aspect_ratio", "dynamic_range"].includes(item.option ?? ""),
		);
		expect(frameItems).toHaveLength(14);
		const covered = frameItems.filter(
			(item) =>
				item.operation === "first-and-last-frame-to-video" &&
				["veo3.1-fast-official", "veo3.1-quality-official"].includes(item.model),
		);
		expect(covered).toHaveLength(4);
		for (const item of frameItems)
			expect(item).toMatchObject(
				covered.includes(item)
					? { state: "contract-covered", slice: "G8" }
					: {
							state: "unknown",
							question: 11,
							slice: "Q · documented frame size",
							reason: frame,
						},
			);
	});
});

describe("G8b: the per-row rules of reference mode", () => {
	test("Happy Horse and Wan 2.7 reference keys leave their video-edit audio_setting out", () => {
		const excluded = reviewedFieldExclusions.filter(
			(entry) => entry.operation === r2v && entry.field === "audio_setting",
		);
		expect(excluded.map(({ model, quote }) => [model, quote])).toEqual([
			["happy-horse", "Video-edit audio handling"],
			["wan2.7-reference-to-video", "for edit-video"],
		]);
		expect(row("wan2.7-reference-to-video").options.map(({ field }) => field)).not.toContain(
			"audio_setting",
		);
	});

	test("Grok's reference mode offers 480p and 720p; the Veo keys send generation_type reference", () => {
		const domain = (model: string, field: string) => {
			const option = row(model).options.find((candidate) => candidate.field === field);
			if (!option) throw new Error(`${model} ${field}`);
			return narrowedDomain(row(model), option, r2v).values;
		};
		expect(domain("grok-imagine-video-1.5", "resolution")).toEqual(["480p", "720p"]);
		// Retired Veo 3.1 Fast's reference override left with its catalog entry (c7d4ccd).
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official"])
			expect([model, domain(model, "generation_type")]).toEqual([model, ["reference"]]);
		expect(
			reviewedOverrides.filter((entry) => entry.operation === r2v).map(({ model }) => model),
		).toEqual(
			expect.arrayContaining([
				"grok-imagine-video-1.5",
				"veo3.1-fast-official",
				"veo3.1-quality-official",
			]),
		);
		expect(
			reviewedOverrides.some(({ model }) => model === "veo3.1-fast" || model === "veo3.1-quality"),
		).toBe(false);
	});

	test("reviewed duration rules: Veo Official 8, Seedance 2 4–15, Wan 2.7 2–10", () => {
		const duration = (model: string) => {
			const option = row(model).options.find((candidate) => candidate.field === "duration");
			if (!option) throw new Error(model);
			return narrowedDomain(row(model), option, r2v);
		};
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official"])
			expect([model, duration(model).values]).toEqual([model, [8]]);
		for (const model of ["seedance-2", "seedance-2-fast"])
			expect([model, duration(model).minimum, duration(model).maximum]).toEqual([model, 4, 15]);
		expect(duration("wan2.7-reference-to-video")).toMatchObject({ minimum: 2, maximum: 10 });
		const ids = videoRules.filter((rule) => rule.operations?.includes(r2v)).map(({ id }) => id);
		expect(ids).toEqual(
			expect.arrayContaining([
				"veo3.1-official-reference-duration-catalog",
				"seedance-2-duration-catalog",
				"happy-horse-prompt-catalog",
				"wan2.7-reference-to-video-duration-catalog",
			]),
		);
	});

	test("Happy Horse's reference prompt refuses 2,501 Chinese characters", () => {
		const happy = row("happy-horse");
		const schemas = rowSchemas(happy);
		const body = (prompt: string) => ({
			prompt,
			reference_image_urls: ["https://media.example/a.png"],
			enable_safety_checker: false,
		});
		const errors = (prompt: string) =>
			validateBody(schemas, body(prompt), videoRules, {
				model: "happy-horse",
				operation: r2v,
				dispositions: videoDispositions,
			});
		expect(happyHorsePromptLimit("马".repeat(2500))).toBe(2500);
		expect(errors("马".repeat(2500)).filter((error) => error.includes("prompt"))).toEqual([]);
		expect(errors("马".repeat(2501)).join(" ")).toContain("longer than 2500");
		expect(videoPromptBytes).toBeGreaterThan(0);
	});

	test("single-value enums on reference-to-video are sent fixed and are no choice", () => {
		const { items } = coverage({ rows });
		const at = (model: string, field: string) =>
			items.filter(
				(item) => item.model === model && item.operation === r2v && item.option === field,
			);
		for (const [model, field] of [
			["kling-4.0-flash", "resolution"],
			["hailuo-03", "resolution"],
			["veo3.1-fast-official", "generation_type"],
			["veo3.1-quality-official", "generation_type"],
			["veo3.1-fast-official", "duration"],
			["veo3.1-quality-official", "duration"],
		] as const)
			expect([model, field, at(model, field)]).toEqual([model, field, []]);
		// The queue row's paired site: a reference row's one-value field is sent fixed. Stand in the
		// class and a record so Kling Flash's row builds.
		const klingRecord: ExplicitRatio = {
			model: "kling-4.0-flash",
			operations: [r2v],
			rule: "prose",
			source: { kind: "ratio", source: "catalog", field: "aspect_ratio", sha256: "0".repeat(64) },
		};
		const built = queueRow(row("kling-4.0-flash"), r2v, {
			records: { explicit: [klingRecord] },
			classes: [
				"prompt",
				"enum",
				"integer",
				"boolean",
				"optional seed",
				"free text",
				"image references",
			],
		});
		if (typeof built === "string") throw new Error(built);
		expect(built.fixed).toMatchObject({ resolution: "720p" });
		expect(built.fields.map(({ wire }) => wire)).not.toContain("resolution");
	});

	test("the reference x-server-validation dispositions on Gemini Omni 1.2 Flash and Kling 4.0 Flash", () => {
		const byId = (id: string) => videoDispositions.find((entry) => entry.id === id);
		const gemini = byId("gemini-omni-1.2-flash-server-validation-references");
		expect(gemini?.operations).toEqual([r2v]);
		expect(
			Object.fromEntries(
				Object.entries(gemini?.effects ?? {}).map(([key, { applies }]) => [key, applies]),
			),
		).toEqual({
			unsupported_fields: true,
			empty_values: true,
			billing_duration: true,
			mode_priority: true,
			video_duration: true,
		});
		const kling = byId("kling-4.0-flash-server-validation-references");
		expect(
			Object.fromEntries(
				Object.entries(kling?.effects ?? {}).map(([key, { applies }]) => [key, applies]),
			),
		).toEqual({
			unsupported_fields: true,
			billing_duration: true,
			mode_priority: true,
			image_count: true,
			reference_assets: true,
			video_duration: false,
		});
		expect(dispositionBilling["kling-4.0-flash-server-validation-references"]).toEqual([
			"parameters",
			"billed_seconds",
		]);
		for (const model of ["gemini-omni-1.2-flash", "kling-4.0-flash"])
			expect([model, row(model).operationPending?.[r2v]]).toEqual([model, undefined]);
	});

	test("G8b has landed: every shared-schema qualifier is resolved", () => {
		expect(qualifierProblems()).toEqual([]);
	});
});

test("Runway needs independent ratio and image evidence for all six reference shapes", () => {
	const model = "runway-gen-4.5";
	const text = queueRow(row(model), "text-to-video");
	if (typeof text === "string") throw new Error(text);
	expect(text.contract).toBe("90ed95c9c8fe13320c30ee09547bb08ef73e21d9eb1e8b99ee65026e488e34c4");
	const textOnly = frameBounds.filter(
		(bound) => bound.model !== model || !bound.operations?.includes(r2v),
	);
	for (const aspect_ratio of ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"]) {
		const cell = { aspect_ratio };
		expect(cellVerdict(model, cell, {}, r2v)).toMatchObject({
			state: "offered",
			basis: { kind: "bound", edge: 1584, area: 1_064_448 },
		});
		expect(cellVerdict(model, cell, { bounds: textOnly }, r2v).state).toBe("unknown");
		expect(cellVerdict(model, cell, { explicit: [] }, r2v).state).toBe("unknown");
		expect(cellVerdict(model, cell).state).toBe(
			["16:9", "9:16"].includes(aspect_ratio) ? "offered" : "unknown",
		);
	}
});

test("Runway cannot inherit an altered bound or a replacement reference example", () => {
	const model = "runway-gen-4.5";
	const image = frameBounds.find(
		(bound) => bound.model === model && bound.operations?.includes(r2v),
	);
	if (!image) throw new Error(model);
	const [maker] = image.sources;
	expect(maker.quote).toStartWith("#### POST /v1/image_to_video - model `gen4.5`");
	expect(maker.quote).toContain("one of `first`");
	expect(maker.quote).toContain("`1584:672`");
	for (const records of [
		{ bounds: [{ ...image, sources: [] }] },
		{ bounds: [{ ...image, sources: [{ ...maker, sha256: "0".repeat(64) }] }] },
		{ explicit: [{ ...recordOf(model), exampleSha256: "0".repeat(64) }] },
	])
		expect(queueRow(row(model), r2v, { records })).toBe("Runway reference evidence changed");
});
