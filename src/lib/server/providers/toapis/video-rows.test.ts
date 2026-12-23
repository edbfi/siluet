import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import catalog from "../../../../../docs/media-catalog.v1.json";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import {
	grokFrames,
	grokReferences,
	klingFlashFrame,
	klingOmniFrames,
	toapisVideoRows,
	wan26TextKey,
} from "../../../shared/media-catalog/toapis-video-rows";
import { wanMediaAddress } from "../../../shared/media-catalog/toapis-wan26";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { labelFrame } from "../../../shared/video-studio/frame-geometry";
import { fitsLabelFrame } from "../../../shared/video-studio/frame-limits";
import { containerNoteBlocker, containerNoteProblem } from "./container-notes";
import { countNoteBlocker, countNoteProblem } from "./count-notes";
import { contractDigest } from "./video/frame-evidence";
import { videoNumberProblem } from "./video/numbers";
import { wan26EvidenceProblem, wan26FrameCandidate } from "./video/wan26-frame";
import { toapisVideoQueueRowFor } from "./video-rows";
import inventory from "./video-rows-inventory.json";
import { videoStatusGuide } from "./video-status-guide";

test("records an admission decision and public evidence for every G11 text-to-video key", () => {
	const byDisposition: Record<string, number> = {};
	const seen = new Set<string>();
	for (const entry of inventory.text) {
		const { model, disposition, source } = entry;
		const sha256: string | undefined = "sha256" in entry ? entry.sha256 : undefined;
		expect(seen.has(model)).toBe(false);
		seen.add(model);
		expect(source).toMatch(/^https:\/\/(docs\.)?toapis\.com\//);
		// A redirected page is pinned as its status and Location, never followed (G11a review).
		if ("redirect" in entry) {
			expect(sha256).toBeUndefined();
			expect(entry.redirect).toEqual({
				status: 308,
				location:
					model === "muse-video"
						? "/docs/en/api-reference/videos/muse-video-2/generation.md"
						: "/docs/en/api-reference/videos/seedance-2-ext/generation.md",
			});
		} else expect(sha256).toMatch(/^[a-f0-9]{64}$/);
		const row = toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (disposition === "covered") {
			const accessed = String("accessed" in entry ? entry.accessed : inventory.accessed);
			expect(row?.page).toEqual({ accessed, sha256: String(sha256) });
		} else {
			expect(row).toBeUndefined();
		}
		byDisposition[disposition] = (byDisposition[disposition] ?? 0) + 1;
	}
	const historical = catalog.providers.toapis.rows
		.filter(
			(row) =>
				row.media === "video" &&
				((row.operations as readonly string[]).includes("text-to-video") ||
					("advertisedOperations" in row &&
						row.advertisedOperations?.some((operation) => operation === "text-to-video"))),
		)
		.flatMap(({ ids }) => ids)
		.filter((model) => model !== "seedance-2-5");
	expect([...seen].sort()).toEqual([...new Set(historical)].sort());
	expect(byDisposition).toEqual({
		correlation: 12,
		"output-count": 1,
		redirected: 2,
		availability: 4,
		request: 4,
		unsupported: 1,
		"exact-global-contract": 4,
		covered: 30,
	});
});

test("binds the standard Mini's evidence and complete server contract", () => {
	const [composer] = toapisVideoRows;
	const row = toapisVideoQueueRowFor(composer.key);
	if (!row) throw new Error("Missing standard Mini video descriptor.");
	const { contract, ...descriptor } = row;

	expect(row.count).toBeNull();
	expect(row.fixed).toEqual({ disable_nsfw: false, return_last_frame: false });
	expect(row.formats).toEqual(["mp4"]);
	expect(row.save?.seconds).toBe(15);
	expect(contract).not.toBe(row.page?.sha256);
	expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
});

test("offers optional seed and watermark on all six standard Mini rows", () => {
	const mini = toapisVideoRows.filter(({ key }) => key.model === "seedance-2-mini");
	expect(mini).toHaveLength(6);
	for (const { key } of mini) {
		const scalars = toapisVideoQueueRowFor(key)?.fields.filter(
			({ wire }) => wire === "seed" || wire === "watermark",
		);
		expect(scalars).toEqual([
			{ wire: "seed", kind: "integer", optional: true, min: -1, max: 4_294_967_295 },
			{ wire: "watermark", kind: "boolean", optional: true },
		]);
	}
});

test.each([
	["first-frame-to-video", ["first_frame"]],
	["first-and-last-frame-to-video", ["first_frame", "last_frame"]],
] as const)("builds the Mini %s request with ordered frame roles", (operation, roles) => {
	const key = { ...toapisVideoRows[0].key, operation };
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing standard Mini frame descriptor.");
	const { contract, localFrames, ...descriptor } = row;
	expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
	expect(localFrames).toBe(operation === "first-frame-to-video" ? true : undefined);
	expect(row.save?.seconds).toBe(15);
	expect(toapisVideoQueueRowFor({ ...key, model: "seedance-2-mini-global" })).toBeUndefined();
	const options = { duration: 10, resolution: "720p", aspect_ratio: "4:3", generate_audio: false };
	const frames = roles.map(
		(_, index) => `https://frames.example.com/${index}.png?sig=signed#slice`,
	);
	const checked = validateDerivedVideoDraft(row, {
		model: key.model,
		operation,
		prompt: " A quiet pier ",
		options,
		frames,
	});
	if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
	const expected = {
		model: key.model,
		prompt: "A quiet pier",
		...options,
		disable_nsfw: false,
		return_last_frame: false,
		image_with_roles: roles.map((role, index) => ({ role, url: frames[index] })),
	};
	expect(buildToapisDerivedVideoBody(row, checked.draft)).toEqual(expected);
});

test.each([
	[
		"image-reference-to-video",
		"image_with_roles",
		"reference_image",
		"https://cdn.example.com/image.png?sig=one#crop",
		9,
	],
	[
		"video-reference-to-video",
		"video_with_roles",
		"reference_video",
		"http://cdn.example.com/video.mp4?sig=one#clip",
		3,
	],
] as const)("builds only the Mini %s role wire", (operation, wire, role, url, max) => {
	const key = { ...toapisVideoRows[0].key, operation };
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing standard Mini reference descriptor.");
	const { contract, ...descriptor } = row;
	expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
	const options = { duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: true };
	const draft = { model: key.model, operation, prompt: "A quiet pier", options };
	const urls = Array.from({ length: max }, (_, index) =>
		index < 2 ? url : url.replace("sig=one", `sig=${index}`),
	);
	const counts = role === "reference_video" ? [1, 2, 3] : [1, max];
	for (const count of counts) {
		const selected = urls.slice(0, count);
		const checked = validateDerivedVideoDraft(row, {
			...draft,
			references: selected.map((value) => `  ${value}  `),
		});
		if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
		expect(buildToapisDerivedVideoBody(row, checked.draft) as Record<string, unknown>).toEqual({
			model: key.model,
			prompt: draft.prompt,
			...options,
			disable_nsfw: false,
			return_last_frame: false,
			[wire]: selected.map((url) => ({ url, role })),
		});
	}
	for (const invalid of [
		{ ...draft, references: [url], options: { ...options, aspect_ratio: "adaptive" } },
		{ ...draft, references: [url], options: { ...options, aspect_ratio: undefined } },
		{ ...draft, references: [url], options: { ...options, duration: -1 } },
		{ ...draft, references: [url], options: { ...options, tools: ["web_search"] } },
		{ ...draft, references: [url], frames: [url] },
		{ ...draft, references: [url], video_operation: "edit" },
		{ ...draft, video_with_roles: [{ url, role }] },
		{ ...draft, image_urls: [url] },
		{ ...draft, references: [{ url, role }] },
		{ ...draft, operation: "text-to-video", references: [url] },
	])
		expect(validateDerivedVideoDraft(row, invalid).ok).toBe(false);
	for (const references of [
		[],
		[...urls, url],
		["https://127.0.0.1/image.png"],
		["ftp://cdn.example.com/image.png"],
		["https://user:pass@cdn.example.com/a"],
		[`https://cdn.example.com/${"é".repeat(1024)}`],
	]) {
		expect(validateDerivedVideoDraft(row, { ...draft, references }).ok).toBe(false);
	}
	if (role === "reference_image") {
		expect(
			validateDerivedVideoDraft(row, { ...draft, references: [url.replace("https:", "http:")] }).ok,
		).toBe(false);
	}
	expect(toapisVideoQueueRowFor({ ...key, model: "seedance-2-mini-global" })).toBeUndefined();
});

test("Mini keeps the video reference count error separate from the middle slot error", () => {
	const key = { ...toapisVideoRows[0].key, operation: "video-reference-to-video" } as const;
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing standard Mini video reference descriptor.");
	const draft = {
		model: key.model,
		operation: key.operation,
		prompt: "A quiet pier",
		options: { duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: true },
	};
	const url = "https://cdn.example.com/clip.mp4";
	for (const references of [[], [url, url, url, url]]) {
		expect(validateDerivedVideoDraft(row, { ...draft, references })).toEqual({
			ok: false,
			errors: { references: "Enter one to three public video URLs." },
		});
	}
	expect(validateDerivedVideoDraft(row, { ...draft, references: [url, " ", url] })).toEqual({
		ok: false,
		errors: {
			"reference-2":
				"Enter one public HTTP or HTTPS video URL without credentials, up to 2,048 UTF-8 bytes.",
		},
	});
});

describe("the G11a admission review's three text rows", () => {
	const page = (model: string) => {
		const entry = inventory.text.find((entry) => entry.model === model);
		if (!entry?.accessed || !entry.sha256) throw new Error(`Missing pinned evidence for ${model}.`);
		return { accessed: entry.accessed, sha256: entry.sha256 };
	};
	const text = (model: string) =>
		toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});

	test.each([
		[
			"seedance-2-5-flash",
			30,
			{ output_format: "mp4", return_last_frame: false, disable_nsfw: false },
			"declared",
		],
		["seedance-2-ext", 15, { resolution: "720p", disable_nsfw: false }, "open-absent"],
		["seedance-2.5-ext", 30, { resolution: "720p", disable_nsfw: false }, "open-absent"],
	] as const)(
		"binds %s's page, Save bound, fixed values, D4 state and count note",
		(model, seconds, fixed, d4) => {
			const row = text(model);
			if (!row) throw new Error(`Missing ${model}.`);
			const { contract, ...descriptor } = row;
			expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
			const { accessed, sha256 } = page(model);
			expect(row.page).toEqual({ accessed, sha256 });
			expect(row.basis).toBe(sha256);
			expect(row.save).toMatchObject({ seconds, basis: "provider" });
			expect(row.fixed).toEqual(fixed);
			expect(row.d4).toEqual({ d4 });
			expect(row.accountRegion).toBe(model === "seedance-2-5-flash" ? true : undefined);
			expect(row.count).toBeNull();
			expect(row.formats).toEqual(["mp4"]);
			expect(row.rateKey).toBe(model);
			expect(row.countNote).toEqual({
				page: sha256,
				statusGuide: videoStatusGuide.sha256,
			});
			expect(countNoteProblem(row)).toBeNull();
			// Every documented field is typed: sent, fixed, or recorded with why it is left out.
			const recorded = row.recorded?.map(({ wire }) => wire) ?? [];
			expect(recorded).toEqual(
				model === "seedance-2-5-flash"
					? [
							"video_operation",
							"image_urls",
							"image_with_roles",
							"video_with_roles",
							"audio_with_roles",
							"callback_url",
							"trace_id",
							"client_business_id",
						]
					: [
							"duration",
							"aspect_ratio",
							"reference_image",
							"reference_images",
							"image_with_roles",
							...(model === "seedance-2.5-ext" ? ["video_with_roles", "audio_with_roles"] : []),
							"callback_url",
							"trace_id",
							"client_business_id",
						],
			);
			const sent = [...row.fields.map(({ wire }) => wire), ...Object.keys(row.fixed ?? {})];
			expect(recorded.filter((wire) => sent.includes(wire))).toEqual([]);
			// The ledger records the same D4 state.
			const ledgerRow = catalog.providers.toapis.rows.find((entry) => entry.ids.includes(model));
			expect(ledgerRow && "d4" in ledgerRow ? ledgerRow.d4 : undefined).toBe(d4);
		},
	);

	// Each recorded field's line on the pinned page, the start of its quote and its stated domain,
	// re-read from the three pages on 2026-12-08. A field without a domain states none. A shared cap
	// cites the model-wide section that limits every image, whatever its wire.
	const extDomains = (
		max: number,
		ratios: readonly string[],
		lines: readonly number[],
		imageCap: { maxItems: number; cap: { line: number; quote: string } },
	) =>
		[
			[
				"duration",
				lines[0],
				"from `4` to",
				{ default: max === 15 ? 5 : 4, range: { min: 4, max } },
			],
			["aspect_ratio", lines[1], "Supported: `16:9`", { default: "16:9", values: ratios }],
			["reference_image", lines[2], "Public URL of a single", {}],
			[
				"reference_images",
				lines[3],
				"Array of reference image URLs",
				{ maxItems: max === 15 ? 9 : 30 },
			],
			["image_with_roles", lines[3], "You can also use `image_with_roles`", imageCap],
		] as const;
	test.each([
		[
			"seedance-2-5-flash",
			[
				[
					"video_operation",
					48,
					"Video operation:",
					{ default: "generate", values: ["generate", "edit", "extend"] },
				],
				[
					"image_urls",
					68,
					"Compatibility image URL array",
					{
						maxItems: 10,
						cap: {
							line: 145,
							quote:
								"The combined limit is 20 reference items: up to 10 images, 5 videos, and 5 audio clips.",
						},
					},
				],
				["image_with_roles", 76, "Up to 10 images", { maxItems: 10 }],
				["video_with_roles", 80, "Up to 5 videos", { maxItems: 5 }],
				["audio_with_roles", 84, "Up to 5 audio clips", { maxItems: 5 }],
				["callback_url", 126, "ToAPIs task-completion callback URL.", {}],
				["trace_id", 130, "A caller-supplied tracing ID.", {}],
				["client_business_id", 52, "Your order number or internal job ID.", {}],
			],
		],
		[
			"seedance-2-ext",
			[
				...extDomains(15, ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"], [40, 46, 56, 60], {
					maxItems: 9,
					cap: { line: 79, quote: "| Reference images | Yes | Up to 9 |" },
				}),
				["callback_url", 64, "ToAPIs task completion callback URL.", {}],
				["client_business_id", 68, "Your order number or business task ID.", {}],
				["trace_id", 72, "Custom trace ID for request tracking.", {}],
			],
		],
		[
			"seedance-2.5-ext",
			[
				...extDomains(30, ["16:9", "9:16", "4:3", "3:4", "1:1"], [40, 50, 60, 64], {
					maxItems: 30,
					cap: {
						line: 100,
						quote: "| 11–30 reference images | Yes | Full-feature mode; 15 seconds not supported |",
					},
				}),
				["video_with_roles", 68, "Array of reference videos, up to `10`.", { maxItems: 10 }],
				["audio_with_roles", 75, "Array of reference audios, up to `10`.", { maxItems: 10 }],
				["callback_url", 84, "ToAPIs task completion callback URL.", {}],
				["client_business_id", 88, "Your order number or business task ID.", {}],
				["trace_id", 92, "Custom trace ID for request tracking.", {}],
			],
		],
	] as const)(
		"cites each of %s's recorded fields with its page line, quote and domain",
		(model, cited) => {
			const recorded = text(model)?.recorded ?? [];
			const byWire = new Map(recorded.map((field) => [field.wire, field]));
			expect([...byWire.keys()].sort()).toEqual(cited.map(([wire]) => wire).sort());
			for (const [wire, line, opening, domain] of cited) {
				const field = byWire.get(wire);
				if (!field) throw new Error(`Missing ${wire}.`);
				const { default: fallback, values, range, maxItems, cap } = field;
				// The table's literal domains are narrower than the row's `Json` values.
				const actual: unknown = {
					wire,
					line: field.line,
					domain: { default: fallback, values, range, maxItems, cap },
				};
				expect(actual).toEqual({
					wire,
					line,
					domain: {
						default: undefined,
						values: undefined,
						range: undefined,
						maxItems: undefined,
						cap: undefined,
						...domain,
					},
				});
				expect(field.quote.startsWith(opening)).toBe(true);
				// The quote states the domain it records.
				for (const value of values ?? [])
					expect(field.quote).toContain(typeof value === "string" ? `\`${value}\`` : "`[{");
				if (range) expect(field.quote).toContain(`\`${range.min}\` to \`${range.max}\``);
				// An alias states its canonical field's default; the operation's default is its own line (46).
				if (field.reason === "alias") expect(field.quote).toContain(`(default \`${fallback}\`)`);
				// A shared cap states the limit in its own section; the field's quote then states none.
				if (maxItems !== undefined)
					expect(cap?.quote ?? field.quote).toMatch(new RegExp(`(up to \`?|–)${maxItems}\\b`, "i"));
				if (cap) expect(cap.line).not.toBe(field.line);
			}
		},
	);

	test.each(["seedance-2", "seedance-2-fast", "seedance-2-5-flash"])(
		"%s text Adaptive binds the longest edge and largest area of each BytePlus grid",
		(model) => {
			const row = text(model);
			const [wide, short] = model === "seedance-2-5-flash" ? [854, 480] : [864, 496];
			expect(row?.fields.find(({ wire }) => wire === "aspect_ratio")).toMatchObject({
				preselect: "16:9",
				values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"],
			});
			// BytePlus 551–564, 2.0 and 2.5 columns differ only at 480p 16:9 and 9:16.
			for (const [tier, grid] of [
				[
					"480p",
					[
						[wide, short],
						[752, 560],
						[640, 640],
						[560, 752],
						[short, wide],
						[992, 432],
					],
				],
				[
					"720p",
					[
						[1280, 720],
						[1112, 834],
						[960, 960],
						[834, 1112],
						[720, 1280],
						[1470, 630],
					],
				],
			] as const) {
				expect(grid.every(([width, height]) => fitsLabelFrame({ width, height }))).toBeTrue();
				expect(row).toMatchObject({
					adaptiveLimits: {
						[tier]: {
							edge: Math.max(...grid.flat()),
							area: Math.max(...grid.map(([w, h]) => w * h)),
						},
					},
				});
			}
		},
	);

	test("each fixed ratio's label frame fits Gallery's D6 caps, at the spec's largest frames", () => {
		for (const [model, largest] of [
			["seedance-2-5-flash", { width: 1680, height: 720 }],
			["seedance-2-ext", { width: 1680, height: 720 }],
			["seedance-2.5-ext", { width: 1280, height: 720 }],
		] as const) {
			const row = text(model);
			if (!row) throw new Error(`Missing ${model}.`);
			const values = (wire: string) =>
				(row.fields.find((field) => field.wire === wire)?.values ?? [
					row.fixed?.[wire],
				]) as string[];
			const frames = values("resolution").flatMap((tier) =>
				values(model === "seedance-2-5-flash" ? "aspect_ratio" : "size")
					.filter((ratio) => ratio !== "adaptive")
					.map((ratio) => labelFrame(tier, ratio)),
			);
			expect(frames.every((frame) => frame !== null && fitsLabelFrame(frame))).toBe(true);
			const area = (frame: { width: number; height: number } | null) =>
				frame ? frame.width * frame.height : 0;
			expect(frames.toSorted((a, b) => area(b) - area(a))[0]).toEqual(largest);
		}
	});
});

// G11a Wan 3.0 amendment: one page for both IDs, re-read 2026-12-08 at `2d06c45`.
describe("Wan 3.0's two text rows", () => {
	const wanPage = inventory.text.find((entry) => entry.model === "wan3.0-video") as {
		sha256: string;
	};
	test.each(["wan3.0-video", "wan3.0-video-prime"])(
		"%s binds the page, decision 2, both submit objects, the notes and the ratio wire",
		(model) => {
			const row = toapisVideoQueueRowFor({
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			});
			if (!row) throw new Error(`Missing ${model}.`);
			const { contract, ...descriptor } = row;
			expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
			expect(row.page).toEqual({ accessed: "2026-12-18", sha256: wanPage.sha256 });
			expect(row.save).toMatchObject({ seconds: 30, basis: "provider" });
			expect(row.fixed).toEqual({ disable_nsfw: false });
			expect(row.d4).toEqual({ d4: "declared" });
			expect(row.accountRegion).toBe(true);
			expect(row.recovery).toBe("uncorrelated");
			expect(row.submitObjects).toEqual(["video", "generation.task"]);
			expect(row.countNote).toEqual({
				page: wanPage.sha256,
				statusGuide: videoStatusGuide.sha256,
			});
			expect(countNoteProblem(row)).toBeNull();
			expect(row.fields.map(({ wire }) => wire)).toEqual([
				"duration",
				"resolution",
				"ratio",
				"audio",
				"watermark",
				"prompt_extend",
				"seed",
				"metadata.negative_prompt",
			]);
			expect(row.cells?.fields).toEqual(["resolution", "ratio"]);
			// Every documented field is typed: sent, fixed, or recorded with why it is left out. The
			// page documents no callback, trace or business ID, so none is recorded or sent.
			const recorded = row.recorded ?? [];
			expect(recorded.map(({ wire, line, reason }) => [wire, line, reason] as const)).toEqual([
				["seconds", 65, "alias"],
				["aspect_ratio", 81, "alias"],
				["generate_audio", 93, "alias"],
				["image_with_roles", 115, "another operation's media"],
				["reference_images", 124, "another operation's media"],
				["video_list", 130, "another operation's media"],
				["audio_with_roles", 142, "another operation's media"],
				["metadata.media", 149, "another operation's media"],
			]);
			for (const field of recorded) {
				// An alias's quote names it beside the canonical field it stands for.
				if (field.reason === "alias") expect(field.quote).toContain(`\`${field.wire}\``);
				if (field.maxItems !== undefined)
					expect(field.quote).toContain(`up to \`${field.maxItems}\``);
				if (field.range)
					expect(field.quote).toContain(`\`${field.range.min}\` to \`${field.range.max}\``);
			}
			const sent = [...row.fields.map(({ wire }) => wire), ...Object.keys(row.fixed ?? {})];
			expect(recorded.filter(({ wire }) => sent.includes(wire))).toEqual([]);
			for (const platform of ["callback_url", "trace_id", "client_business_id"])
				expect([...sent, ...recorded.map(({ wire }) => wire)]).not.toContain(platform);
		},
	);
});

// Rule 3: each ID's own paid check settled MP4 on 2026-12-09, and its page was re-read on
// 2026-12-10 at the digest its record ran under.
describe("the rule 3 text rows", () => {
	const pin = (model: string) =>
		String((inventory.text.find((entry) => entry.model === model) as { sha256: string }).sha256);
	const text = (model: string) => {
		const row = toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (!row) throw new Error(`Missing ${model}.`);
		return row;
	};

	test("Grok frame prices distinguish an unpriced request from the wrong image roles", () => {
		const image = "http://frames.example.com/start.png?version=1#crop";
		const end = "https://frames.example.com/end.jpg";
		for (const { key } of grokFrames) {
			const row = toapisVideoQueueRowFor(key);
			if (!row) throw new Error("Missing Grok frame operation");
			const paired = key.operation === "first-and-last-frame-to-video";
			const body = {
				model: key.model,
				prompt: "Drift",
				video_generation_mode: "first_frame_image_to_video",
				image,
				...(paired && { last_frame: end }),
				duration: 8,
				resolution: "720p",
				aspect_ratio: "21:9",
				disable_nsfw: false,
			};
			expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({ reason: "unsupported-model" });
			for (const edit of [
				{ resolution: "1080p" },
				{ last_frame: paired ? image : end },
				{ video_generation_mode: "reference_images_to_video" },
				{ image_urls: [image] },
			]) {
				expect(estimateDerivedPrice({}, row, { ...body, ...edit }, 0)).toMatchObject({
					reason: "unsupported-input",
				});
			}
		}
	});

	test("Grok prices only accept the explicit reference selector and its supported settings", () => {
		const row = toapisVideoQueueRowFor(grokReferences.key);
		if (!row) throw Error("Missing Grok references");
		const link = "http://images.example.com/cloud.png?sig=blue#crop";
		const body = {
			model: row.key.model,
			prompt: "Drift",
			video_generation_mode: "reference_images_to_video",
			reference_images: [link, link],
			duration: 8,
			resolution: "720p",
			aspect_ratio: "16:9",
			disable_nsfw: false,
		};
		expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({ reason: "unsupported-model" });
		for (const edit of [
			{ resolution: "1080p" },
			{ aspect_ratio: "21:9" },
			{ image: link },
			{ video_generation_mode: "first_frame_image_to_video" },
			{ reference_images: [] },
			{ reference_images: Array(8).fill(link) },
			{ reference_images: [{ url: link }] },
		]) {
			expect(estimateDerivedPrice({}, row, { ...body, ...edit }, 0)).toMatchObject({
				reason: "unsupported-input",
			});
		}
	});

	test("replacing the Grok generation date holds both frame operations and references", () => {
		const guide = inventory.text.find((entry) => entry.model === "grok-video-1.5");
		if (!guide || !("accessed" in guide)) throw new Error("Missing Grok guide");
		const date = guide.accessed;
		try {
			guide.accessed = "2026-12-15";
			for (const { key } of [...grokFrames, grokReferences])
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
		} finally {
			guide.accessed = date;
		}
	});

	test("grok-video-1.5 binds its page, decision 2, generation.task, both notes and its fixed text mode", () => {
		const row = text("grok-video-1.5");
		const { contract, ...descriptor } = row;
		expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
		expect(row.page).toEqual({ accessed: "2026-12-09", sha256: pin("grok-video-1.5") });
		expect(row.save).toMatchObject({ seconds: 15, basis: "provider" });
		expect(row.fixed).toEqual({ video_generation_mode: "text_to_video", disable_nsfw: false });
		expect(row.d4).toEqual({ d4: "declared" });
		expect(row.accountRegion).toBe(true);
		expect(row.recovery).toBe("uncorrelated");
		expect(row.submitObjects).toEqual(["generation.task"]);
		expect(row.countNote).toEqual({
			page: pin("grok-video-1.5"),
			statusGuide: videoStatusGuide.sha256,
		});
		expect(countNoteProblem(row)).toBeNull();
		expect(containerNoteProblem(row)).toBeNull();
		expect(row.prompt).toMatchObject({ maxBytes: 4000, documented: false });
		expect(row.fields.map(({ wire }) => wire)).toEqual(["duration", "resolution", "aspect_ratio"]);
		expect(
			row.recorded?.map(({ wire, line, reason, maxItems }) => [wire, line, reason, maxItems]),
		).toEqual([
			["image", 56, "another operation's media", undefined],
			["input_reference", 62, "another operation's media", undefined],
			["last_frame", 66, "another operation's media", undefined],
			["reference_images", 70, "another operation's media", 7],
		]);
		// The page documents no callback, trace or business ID, so none is recorded or sent.
		const sent = [...row.fields.map(({ wire }) => wire), ...Object.keys(row.fixed ?? {})];
		for (const platform of ["callback_url", "trace_id", "client_business_id"])
			expect([...sent, ...(row.recorded ?? []).map(({ wire }) => wire)]).not.toContain(platform);
		// 23 of 24 cells: only 1080p at 21:9 is over Gallery's limits by label.
		expect(row.cells?.offered).toHaveLength(23);
		expect(row.cells?.held.map(({ cell }) => cell)).toEqual([
			{ resolution: "1080p", aspect_ratio: "21:9" },
		]);
		for (const cell of row.cells?.offered ?? []) {
			const frame = labelFrame(String(cell.resolution), String(cell.aspect_ratio));
			expect(frame && fitsLabelFrame(frame)).toBe(true);
		}
		expect(row.fields.find(({ wire }) => wire === "resolution")?.preselect).toBe("1080p");
		expect(row.fields.find(({ wire }) => wire === "aspect_ratio")?.preselect).toBe("16:9");
	});

	const h3Page = "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3";
	test.each([
		["MiniMax-H3", 4, ["768p"], true],
		["MiniMax-H3-Highspeed", 4, ["480P", "768P"], true],
		["MiniMax-H3-Lite", 4, ["480P", "768P"], true],
		["MiniMax-H3-Max", 5, ["480P", "768P", "1080P"], false],
	] as const)(
		"%s binds the H3 page, business-ID lookup, its own container note and its tiers",
		(model, minSeconds, tiers, seed) => {
			const row = text(model);
			const { contract, ...descriptor } = row;
			expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
			expect(row.page).toEqual({ accessed: "2026-12-09", sha256: h3Page });
			expect(pin(model)).toBe(h3Page);
			expect(row.save).toMatchObject({ seconds: 15, basis: "provider" });
			expect(row.fixed).toEqual({ disable_nsfw: false });
			expect(row.d4).toEqual({ d4: "declared" });
			expect(row.accountRegion).toBe(true);
			// The page documents business-ID lookup (158–160): Siluet's ID is sent and recovered.
			expect(row.recovery).toBeUndefined();
			expect(row.submitObjects).toBeUndefined();
			expect(row.countNote).toEqual({ page: h3Page, statusGuide: videoStatusGuide.sha256 });
			expect(countNoteProblem(row)).toBeNull();
			expect(containerNoteProblem(row)).toBeNull();
			// The page's 7,000-character prompt (46).
			expect(row.prompt).toEqual({ min: 1, max: 7000, maxBytes: 28_000, documented: true });
			expect(row.fields.map(({ wire }) => wire)).toEqual([
				"duration",
				"resolution",
				"aspect_ratio",
				"watermark",
				...(seed ? ["seed"] : ["metadata.extra.prompt_expansion_mode"]),
			]);
			expect(row.fields[0]).toMatchObject({ min: minSeconds, max: 15, preselect: 5 });
			expect(row.fields[1]).toMatchObject({ values: tiers, preselect: tiers.at(-1) });
			expect(row.fields[2]).toMatchObject({ preselect: "16:9" });
			expect(row.fields[2].values).not.toContain("adaptive");
			expect(row.recorded?.map(({ wire, line, reason }) => [wire, line, reason])).toEqual([
				["seconds", 52, "alias"],
				["image_urls", 83, "another operation's media"],
				["image_with_roles", 95, "another operation's media"],
				["video_with_roles", 114, "another operation's media"],
				["audio_with_roles", 132, "another operation's media"],
				...(seed ? [] : [["seed", 156, "not this model"]]),
				["client_business_id", 160, "business identifier"],
				["callback_url", 164, "callback"],
				...(seed ? [["metadata", 180, "not this model"]] : []),
			]);
			const sent = [...row.fields.map(({ wire }) => wire), ...Object.keys(row.fixed ?? {})];
			expect((row.recorded ?? []).filter(({ wire }) => sent.includes(wire))).toEqual([]);
			for (const cell of row.cells?.offered ?? []) {
				const frame = labelFrame(String(cell.resolution), String(cell.aspect_ratio));
				expect(frame && fitsLabelFrame(frame)).toBe(true);
			}
		},
	);

	test("H3 holds its 2K tier, which has no label reading; Max holds only 1080P at 21:9", () => {
		expect(labelFrame("2K", "16:9")).toBeNull();
		const h3 = text("MiniMax-H3");
		expect(h3.cells?.offered).toHaveLength(6);
		expect(h3.cells?.held.map(({ cell, state }) => [cell.resolution, state])).toEqual(
			Array(6).fill(["2K", "unknown"]),
		);
		const max = text("MiniMax-H3-Max");
		expect(max.cells?.offered).toHaveLength(17);
		expect(max.cells?.held.map(({ cell }) => cell)).toEqual([
			{ resolution: "1080P", aspect_ratio: "21:9" },
		]);
		expect(max.combinations).toEqual([
			{ when: { resolution: "1080P" }, refuses: { watermark: [true] } },
		]);
		// Highspeed and Lite fit every cell by label, whatever their 864 × 480 checks suggest.
		for (const model of ["MiniMax-H3-Highspeed", "MiniMax-H3-Lite"])
			expect(text(model).cells).toBeUndefined();
	});

	test("happyhorse-1.1 binds its page, decision 2, the video acknowledgement, open-absent D4 and its prompt rule", () => {
		const row = text("happyhorse-1.1");
		const { contract, ...descriptor } = row;
		expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
		expect(row.page).toEqual({ accessed: "2026-12-09", sha256: pin("happyhorse-1.1") });
		expect(row.save).toMatchObject({ seconds: 15, basis: "provider" });
		expect(row.fixed).toEqual({ action: "text-to-video", disable_nsfw: false });
		expect(row.d4).toEqual({ d4: "open-absent" });
		expect(row.accountRegion).toBeUndefined();
		expect(row.recovery).toBe("uncorrelated");
		expect(row.submitObjects).toEqual(["video"]);
		expect(countNoteProblem(row)).toBeNull();
		expect(containerNoteProblem(row)).toBeNull();
		expect(row.prompt).toEqual({
			min: 1,
			max: 5000,
			maxBytes: 20_000,
			documented: true,
			refuses: ["<|", "|>"],
		});
		expect(row.fields.map(({ wire }) => wire)).toEqual([
			"duration",
			"resolution",
			"aspect_ratio",
			"seed",
			"watermark",
		]);
		expect(row.fields.find(({ wire }) => wire === "seed")).toMatchObject({
			min: 0,
			max: 2_147_483_647,
		});
		expect(row.recorded?.map(({ wire, line, reason }) => [wire, line, reason])).toEqual([
			["image_urls", 57, "another operation's media"],
			["reference_images", 69, "another operation's media"],
			["url", 77, "another operation's media"],
			["audio_setting", 85, "another operation's option"],
			["seconds", 95, "alias"],
			["size", 124, "alias"],
		]);
		const sent = [...row.fields.map(({ wire }) => wire), ...Object.keys(row.fixed ?? {})];
		for (const platform of ["callback_url", "trace_id", "client_business_id"])
			expect([...sent, ...(row.recorded ?? []).map(({ wire }) => wire)]).not.toContain(platform);
		// 16 of 18 cells: 1080P at 9:21 and 21:9 are over Gallery's limits by label.
		expect(row.cells?.offered).toHaveLength(16);
		expect(row.cells?.held.map(({ cell }) => cell)).toEqual([
			{ resolution: "1080P", aspect_ratio: "9:21" },
			{ resolution: "1080P", aspect_ratio: "21:9" },
		]);
		for (const cell of row.cells?.offered ?? []) {
			const frame = labelFrame(String(cell.resolution), String(cell.aspect_ratio));
			expect(frame && fitsLabelFrame(frame)).toBe(true);
		}
		// The ledger records the same D4 state.
		const ledgerRow = catalog.providers.toapis.rows.find((entry) =>
			entry.ids.includes("happyhorse-1.1"),
		);
		expect(ledgerRow && "d4" in ledgerRow ? ledgerRow.d4 : undefined).toBe("open-absent");
	});

	test.each([
		[
			"gemini-omni-flash-preview-official",
			{ resolution: "720p", disable_nsfw: false },
			[73, 77, 81],
		],
		["gemini-omni-1.1-flash-preview-official", { disable_nsfw: false }, [74, 78, 82]],
	] as const)(
		"%s binds its page, decision 2, the video acknowledgement, its stated count and open-absent D4",
		(model, fixed, lines) => {
			const row = text(model);
			const { contract, ...descriptor } = row;
			expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
			expect(row.page).toEqual({ accessed: "2026-12-09", sha256: pin(model) });
			expect(row.save).toMatchObject({ seconds: 10, basis: "provider" });
			expect(row.fixed).toEqual(fixed);
			expect(row.d4).toEqual({ d4: "open-absent" });
			expect(row.recovery).toBe("uncorrelated");
			expect(row.submitObjects).toEqual(["video"]);
			// "Only a single candidate video is generated": no one-output note binds the row.
			expect(row).not.toHaveProperty("countNote");
			expect(countNoteProblem(row)).toBeNull();
			expect(containerNoteProblem(row)).toBeNull();
			expect(row.count).toBeNull();
			expect(row.prompt).toMatchObject({ maxBytes: 4000, documented: false });
			expect(
				row.recorded?.map(({ wire, line, reason, maxItems }) => [wire, line, reason, maxItems]),
			).toEqual([
				["image_urls", lines[0], "another operation's media", 10],
				["video_list", lines[1], "another operation's media", 3],
				["metadata.delivery", lines[2], "held", undefined],
				["metadata.previous_interaction_id", lines[2], "held", undefined],
				["metadata.task", lines[2], "operation selector", undefined],
				...["candidateCount", "candidate_count"].map((name) => [
					`metadata.${name}`,
					lines[2],
					"held",
					undefined,
				]),
				["metadata.top_p", lines[2], "alias", undefined],
			]);
			const selectors = {
				text_to_video: "text-to-video",
				image_to_video: "first-frame-to-video",
				reference_to_video: "multimodal-reference-to-video",
				edit: "video-edit",
				extend: "video-extension",
			};
			const ledger = catalog.providers.toapis.rows.filter((entry) => entry.ids.includes(model));
			expect(ledger).toMatchObject([
				{ route: row.key.route, d4: "open-absent", operations: Object.values(selectors) },
			]);
			const task = row.recorded?.find((field) => field.wire === "metadata.task");
			expect(task?.operationByValue).toEqual(selectors);
			for (const [value, operation] of Object.entries(selectors)) {
				const candidate = toapisVideoQueueRowFor({ ...row.key, operation } as typeof row.key);
				expect(candidate !== undefined).toBe(
					value === "text_to_video" || value === "image_to_video",
				);
			}
			expect(
				row.recorded?.find((field) => field.wire === "metadata.previous_interaction_id"),
			).toMatchObject({
				type: "unknown",
				reason: "held",
				line: lines[2],
				quote: "cannot be combined with `previous_interaction_id`",
			});
		},
	);

	test("Gemini Omni 1.1 holds 4K, over Gallery's limits by label, and starts at 1080p 16:9, 6 s", () => {
		const row = text("gemini-omni-1.1-flash-preview-official");
		expect(row.cells?.offered).toHaveLength(6);
		expect(row.cells?.held.map(({ cell }) => cell)).toEqual([
			{ resolution: "4K", aspect_ratio: "16:9" },
			{ resolution: "4K", aspect_ratio: "9:16" },
		]);
		for (const cell of row.cells?.offered ?? []) {
			const frame = labelFrame(String(cell.resolution), String(cell.aspect_ratio));
			expect(frame && fitsLabelFrame(frame)).toBe(true);
		}
		expect(row.fields.map(({ wire, preselect }) => [wire, preselect])).toEqual([
			["duration", 6],
			["resolution", "1080p"],
			["aspect_ratio", "16:9"],
			["metadata.temperature", undefined],
			["metadata.topP", undefined],
		]);
		// Gemini Omni Flash's only tier is fixed, and both its ratios fit at 720p.
		const flash = text("gemini-omni-flash-preview-official");
		expect(flash.cells).toBeUndefined();
		expect(flash.fields.map(({ wire, preselect }) => [wire, preselect])).toEqual([
			["duration", 10],
			["aspect_ratio", "16:9"],
			["metadata.temperature", undefined],
			["metadata.topP", undefined],
		]);
	});
});

// Batch 2: each ID's own paid check settled MP4 on 2026-12-09 (rules 5 and 6), and its page was
// re-read on 2026-12-10 at the digest its record ran under.
describe("batch 2's text rows", () => {
	const text = (model: string) => {
		const row = toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (!row) throw new Error(`Missing ${model}.`);
		return row;
	};
	const pin = (model: string) =>
		String((inventory.text.find((entry) => entry.model === model) as { sha256: string }).sha256);

	test.each([
		["viduq3-pro", "uncorrelated", ["video", "generation.task"], 16],
		["viduq3-turbo", "uncorrelated", ["video", "generation.task"], 16],
		["kling-v3", undefined, ["video"], 15],
		["kling-v2-6", undefined, ["video"], 10],
		["kling-3.0-turbo", undefined, ["video"], 15],
		["kling-v3-omni", undefined, ["video", "generation.task"], 15],
	] as const)(
		"%s binds its page, its recovery, its submit rule, open-absent D4 and both notes",
		(model, recovery, submitObjects, seconds) => {
			const row = text(model);
			const { contract, ...descriptor } = row;
			expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
			expect(row.page).toEqual({ accessed: "2026-12-09", sha256: pin(model) });
			expect(row.save).toMatchObject({ seconds, basis: "provider" });
			expect(row.fixed).toEqual({ disable_nsfw: false });
			expect(row.d4).toEqual({ d4: "open-absent" });
			expect(row.accountRegion).toBeUndefined();
			expect(row.recovery).toBe(recovery);
			// Rule 6 records each legacy Kling ID's settled label; rule 5 accepts either on a hedged page.
			expect(row.submitObjects).toEqual(submitObjects);
			// Rule 6 rows also hold their recorded criteria: A7 (amended) and A8.
			expect(row.submitStatuses).toEqual(
				["kling-v3", "kling-v2-6", "kling-3.0-turbo"].includes(model)
					? ["queued", "in_progress", "completed", "failed", ""]
					: undefined,
			);
			expect(row.countNote).toEqual({ page: pin(model), statusGuide: videoStatusGuide.sha256 });
			expect(countNoteProblem(row)).toBeNull();
			expect(containerNoteProblem(row)).toBeNull();
			// A status guide re-pin leaves the row Review-only for both notes.
			expect(countNoteProblem(row, "f".repeat(64))).toBe(countNoteBlocker);
			expect(containerNoteProblem(row, "f".repeat(64))).toBe(containerNoteBlocker);
			// A business-ID row records the page's field, which the adapter fills at dispatch.
			expect(row.recorded?.some(({ wire }) => wire === "client_business_id")).toBe(!recovery);
		},
	);

	for (const model of ["kling-v2-6", "kling-v3", "kling-v3-omni"])
		test(`${model} text requires the negative prompt field even after rehashing`, () => {
			const row = text(model);
			const { contract, fields, ...rest } = row;
			const withdrawn = {
				...rest,
				fields: fields.filter(({ wire }) => wire !== "metadata.negative_prompt"),
			};
			for (const digest of [contract, contractDigest(withdrawn)])
				expect(videoNumberProblem({ ...withdrawn, contract: digest })).toBeTruthy();
		});

	test("Omni text requires its own current generation guide", () => {
		const { key } = text("kling-v3-omni");
		const guide = inventory.text.find(({ model }) => model === key.model);
		if (!guide) throw Error(key.model);
		const before = { ...guide };
		for (const edit of [
			{ disposition: "pending" },
			{ sha256: "a".repeat(64) },
			{ source: "other" },
		]) {
			try {
				Object.assign(guide, edit);
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			} finally {
				Object.assign(guide, before);
			}
		}
		expect(toapisVideoQueueRowFor(key)).toBeDefined();
	});

	test("Vidu Q3 and Kling v3 Omni offer every listed common ratio on each admitted text tier", () => {
		const vidu = ["16:9", "9:16", "4:3", "3:4", "1:1"];
		for (const [model, tier, tiers, ratios] of [
			["viduq3-pro", "resolution", ["540p", "720p", "1080p"], vidu],
			["viduq3-turbo", "resolution", ["540p", "720p", "1080p"], vidu],
			["kling-v3-omni", "mode", ["std", "pro"], ["16:9", "9:16", "1:1"]],
		] as const) {
			const { fields, cells } = text(model);
			expect(fields.find(({ wire }) => wire === "aspect_ratio")).toEqual({
				wire: "aspect_ratio",
				kind: "enum",
				values: ratios,
				preselect: "16:9",
			});
			expect(cells?.offered).toEqual(
				tiers.flatMap((value) => ratios.map((aspect_ratio) => ({ [tier]: value, aspect_ratio }))),
			);
			expect(cells?.held.map(({ cell }) => cell)).toEqual(
				tier === "mode" ? ratios.map((aspect_ratio) => ({ mode: "4k", aspect_ratio })) : [],
			);
		}
	});

	test("Kling's std and pro modes read as 720p and 1080p, and 4k is held over the caps", () => {
		for (const model of ["kling-v3", "kling-v3-omni"]) {
			const { cells } = text(model);
			for (const cell of cells?.offered ?? []) {
				const tier = cell.mode === "pro" ? "1080p" : "720p";
				const frame = labelFrame(tier, String(cell.aspect_ratio));
				expect(frame && fitsLabelFrame(frame)).toBe(true);
			}
			expect(
				cells?.held
					.filter(({ cell }) => cell.mode === "4k")
					.map(({ state, ...held }) => [state, "envelope" in held]),
			).toEqual([
				["pending", true],
				["pending", true],
				["pending", true],
			]);
		}
		expect(text("kling-v3").cells?.offered).toHaveLength(6);
		// v2.6 refuses audio in std mode, where ToAPIs would upgrade the clip to 1080P.
		expect(text("kling-v2-6").combinations).toEqual([
			{ when: { mode: "std" }, refuses: { audio: [true] } },
		]);
		// Turbo's page rejects audio, so its composer has no switch.
		expect(text("kling-3.0-turbo").fields.map(({ wire }) => wire)).toEqual([
			"duration",
			"resolution",
			"aspect_ratio",
			"watermark",
		]);
	});
});

describe("Kling negative prompts", () => {
	const negative = "metadata.negative_prompt";
	const links = [
		"https://example.com/start.jpg?start=%2F#start",
		"https://example.com/end.jpg?end=%20#end",
	];
	const cases = [
		["kling-v2-6", "text-to-video", 0],
		["kling-v2-6", "first-frame-to-video", 1],
		["kling-v3", "text-to-video", 0],
		["kling-v3", "first-frame-to-video", 1],
		["kling-v3", "first-and-last-frame-to-video", 2],
		["kling-v3-omni", "text-to-video", 0],
	] as const;
	for (const [model, operation, count] of cases) {
		const key = {
			provider: "toapis",
			route: "POST /v1/videos/generations",
			model,
			operation,
		} as const;
		const frames = links.slice(0, count);
		const prompt = "Sunlight on a lake";
		const fixedAudio = model === "kling-v2-6" && count === 1;
		const options = {
			duration: 5,
			mode: count ? "std" : "pro",
			...(!count && { aspect_ratio: "16:9" }),
			...(!fixedAudio && { audio: false }),
			watermark: false,
		};
		const draft = { model, operation, prompt, options, ...(count > 0 && { frames }) };

		test(`${model} ${operation} preserves request bytes on omission and nests only the chosen settings`, () => {
			const row = toapisVideoQueueRowFor(key);
			if (!row) throw Error(model);
			expect(createDerivedVideoDraft(row, prompt, frames)).toEqual(draft);
			const body = (edit: Record<string, unknown>) => {
				const result = validateDerivedVideoDraft(row, {
					...draft,
					options: { ...options, ...edit },
				});
				if (!result.ok) throw Error(JSON.stringify(result.errors));
				return buildToapisDerivedVideoBody(row, result.draft);
			};
			const base = {
				...options,
				disable_nsfw: false,
				...(fixedAudio && { audio: false }),
				model,
				prompt,
			};
			const image_with_roles = frames.map((url, i) => ({
				role: i ? "last_frame" : "first_frame",
				url,
			}));
			const negative_prompt = "mist, <<<image_2>>>\n[[video_3]]";
			for (const cfg_scale of model === "kling-v3-omni" ? [undefined] : [undefined, 0, 0.5, 1]) {
				const choice = cfg_scale === undefined ? {} : { "metadata.cfg_scale": cfg_scale };
				const prior = {
					...base,
					...(cfg_scale !== undefined && { metadata: { cfg_scale } }),
					...(count > 0 && { image_with_roles }),
				};
				for (const edit of [choice, { ...choice, [negative]: " \t\n " }])
					expect(JSON.stringify(body(edit))).toBe(JSON.stringify(prior));
				const merged = body({ ...choice, [negative]: `  ${negative_prompt}  ` });
				expect<unknown>(merged).toEqual({
					...prior,
					metadata: { ...prior.metadata, negative_prompt },
				});
				expect(estimateDerivedPrice({}, row, merged, 0)).toMatchObject({
					status: "unknown",
					reason: "unsupported-model",
				});
			}
		});

		test(`${model} ${operation} accepts only the named, independently bounded negative text`, () => {
			const row = toapisVideoQueueRowFor(key);
			if (!row) throw Error(model);
			expect(row.fields.find(({ wire }) => wire === negative)).toMatchObject({
				kind: "free-text",
				optional: true,
				maxLength: 2500,
				maxBytes: 10_000,
			});
			const limit = "🌊".repeat(2500);
			const main = model === "kling-v3-omni" ? "Literal <<<image_3>>>" : "🪷".repeat(2500);
			const check = (edit: Record<string, unknown>) =>
				validateDerivedVideoDraft(row, {
					...draft,
					prompt: ` ${main} `,
					options: { ...options, ...edit },
				});
			const valid = check({ [negative]: ` ${limit} ` });
			if (!valid.ok) throw Error(JSON.stringify(valid.errors));
			expect(buildToapisDerivedVideoBody(row, valid.draft)).toMatchObject({
				prompt: main,
				metadata: { negative_prompt: limit },
			});
			for (const value of ["a".repeat(2501), "\uD800", "\uDC00", null, false, 1, {}, ["x"]])
				expect(check({ [negative]: value }).ok).toBeFalse();
			for (const edit of [
				{ negative_prompt: "x" },
				{ "metadata.negativePrompt": "x" },
				{ metadata: { negative_prompt: "x" } },
				{ [negative]: "x", "metadata.camera_control": {} },
			])
				expect(check(edit).ok).toBeFalse();
			if (model === "kling-v3-omni")
				expect(check({ [negative]: "x", "metadata.cfg_scale": 0 }).ok).toBeFalse();
		});
	}
});

test("Omni sends the guide’s ordered image list with explicit settings and no text rate", () => {
	const row = toapisVideoQueueRowFor(klingOmniFrames[1].key);
	if (!row) throw Error("Missing Omni frame pair");
	const prompt = "Transition from <<<image_1>>> to <<<image_2>>>";
	const frames = ["https://example.com/start.jpg", "https://example.com/end.jpg"];
	const options = {
		duration: 5,
		mode: "pro",
		aspect_ratio: "16:9",
		watermark: false,
		audio: false,
	};
	const draft = {
		model: "kling-v3-omni",
		operation: "first-and-last-frame-to-video",
		prompt,
		frames,
		options,
	} as const;
	const body = buildToapisDerivedVideoBody(row, draft);
	const image_list = [
		{ image_url: frames[0], type: "first_frame" },
		{ image_url: frames[1], type: "end_frame" },
	];
	expect<unknown>(body).toEqual({
		model: draft.model,
		prompt,
		...options,
		disable_nsfw: false,
		metadata: { image_list },
	});
	expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({ reason: "unsupported-model" });
	const aliases = `{{image_1}} then [[image_2]] then \${image_1}`;
	const text = (prompt: string, negative: string) =>
		validateDerivedVideoDraft(row, {
			...draft,
			prompt,
			options: { ...options, "metadata.negative_prompt": negative },
		});
	const negative = `<<<video_3>>>${"🪷".repeat(2500 - "<<<video_3>>>".length)}`;
	expect(text(`${aliases} and bare image_3 in prose`, "").ok).toBe(true);
	expect(
		validateDerivedVideoDraft(klingOmniFrames[0], {
			...draft,
			operation: "first-frame-to-video",
			frames: [frames[0]],
		}),
	).toMatchObject({ ok: false, errors: { prompt: expect.stringContaining("ending marker") } });
	for (const prose of [
		"costs 5$<<<image_1>>> then [[image_2]]",
		`${prompt} with image_noise > 0`,
		"Start [with <<<image_1>>>] then cut to <<<image_2>>>",
		`${prompt} [hold on image_2]`,
		`[image_1 fades] ${prompt}`,
		"[<<<image_1>>> to {{image_2}}]",
		"[Start with [[image_1]]] and finish with [[image_2]]",
	])
		expect(text(prose, "").ok, prose).toBe(true);
	const valid = text(aliases, negative);
	if (!valid.ok) throw Error("Valid aliases and independent negative text refused");
	expect(buildToapisDerivedVideoBody(row, valid.draft)).toEqual({
		...body,
		prompt: aliases,
		metadata: { image_list, negative_prompt: negative },
	});
	expect(text(aliases, "a".repeat(2501)).ok).toBe(false);
	expect(text(`${prompt} [[image_3]]`, "")).toMatchObject({
		ok: false,
		errors: { prompt: expect.stringContaining("image_3") },
	});
	for (const invalid of [
		"[[image_2]] {{image_1}}",
		"{{image_1}}",
		...[
			" [[[image_1]]",
			" then image_3 >>>",
			" then image_3>>>",
			" and element_2}}",
			" <<< image_1 >>>",
			"<<video_1>>",
			"<<<image_1>>>>",
			"<<<<image_1>>>",
			"{{{image_1}}",
			"[[image_2]]}",
			"<<<Image_1>>>",
			"{{image_01}}",
			"{{image_1]]",
			"<<<video_1>>>",
			"<<<image_two>>>",
			"{{video_intro}}",
			`\${element_1}`,
		].map((value) => prompt + value),
	])
		expect(text(invalid, "").ok, invalid).toBe(false);
});

describe("Kling 4.0 text and media rows", () => {
	const text = (model: string) => {
		const row = toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (!row) throw new Error(`Missing ${model}.`);
		return row;
	};
	const pin = (model: string) =>
		String((inventory.text.find((entry) => entry.model === model) as { sha256: string }).sha256);

	test.each([
		["kling-4.0", 30, { dynamic_range: "sdr", disable_nsfw: false }],
		["kling-4.0-flash", 20, { resolution: "720p", dynamic_range: "sdr", disable_nsfw: false }],
	] as const)(
		"%s binds its page, request lookup, rule 7's submit rule, open-absent D4 and both notes",
		(model, seconds, fixed) => {
			const row = text(model);
			const { contract, ...descriptor } = row;
			expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
			expect(row.page).toEqual({ accessed: "2026-12-09", sha256: pin(model) });
			expect(row.save).toMatchObject({ seconds, basis: "provider" });
			// SDR alone: `hdr` is 10-bit output Gallery cannot save yet (D).
			expect(row.fixed).toEqual(fixed);
			expect(row.d4).toEqual({ d4: "open-absent" });
			expect(row.recovery).toBeUndefined();
			// Rule 7: the page states generation.task, and the bound record shows video.
			expect(row.submitObjects).toEqual(["video", "generation.task"]);
			expect(row.submitStatuses).toBeUndefined();
			expect(row.countNote).toEqual({ page: pin(model), statusGuide: videoStatusGuide.sha256 });
			expect(row.containerNote?.rule7).toBeDefined();
			expect(countNoteProblem(row)).toBeNull();
			expect(containerNoteProblem(row)).toBeNull();
			expect(countNoteProblem(row, "f".repeat(64))).toBe(countNoteBlocker);
			expect(containerNoteProblem(row, "f".repeat(64))).toBe(containerNoteBlocker);
			// The page documents client_business_id lookup (83); the adapter fills it at dispatch.
			expect(row.recorded?.some(({ wire }) => wire === "client_business_id")).toBe(true);
			// Legacy Kling's mode and audio are refused by this endpoint (4.0 92, Flash 91).
			expect(row.fields.map(({ wire }) => wire)).not.toContain("mode");
			expect(row.fields.map(({ wire }) => wire)).not.toContain("audio");
		},
	);

	test("Kling 4.0 references use the seven explicit SDR cells with a strict submission and unknown price", () => {
		const model = "kling-4.0";
		const row = toapisVideoQueueRowFor({
			...text(model).key,
			operation: "image-reference-to-video",
		});
		if (!row) throw Error("Missing Kling 4.0 references");
		const draft = createDerivedVideoDraft(row, "Use @image_1");
		expect(draft.references).toEqual([""]);
		expect(draft.options).toEqual({
			duration: 5,
			resolution: "1080p",
			aspect_ratio: "16:9",
			watermark: false,
		});
		expect(row.references).toMatchObject({ wire: "image_urls", min: 1, max: 10, localMax: 0 });
		expect(row.submitObjects).toEqual(["generation.task"]);
		expect(row.rateKey).toBeNull();
		expect(row.page).toEqual({ accessed: "2026-12-09", sha256: pin(model) });
		expect(row.save?.seconds).toBe(30);
		const url = "http://example.org/still.jpg?version=1#first";
		for (const resolution of ["720p", "1080p", "4k"])
			for (const aspect_ratio of ["16:9", "9:16", "1:1", "21:9", "auto", "adaptive"]) {
				const options = { duration: 3, resolution, aspect_ratio, watermark: false };
				const request = { ...draft, options, references: [url] };
				const offered =
					!["auto", "adaptive"].includes(aspect_ratio) &&
					resolution !== "4k" &&
					!(resolution === "1080p" && aspect_ratio === "21:9");
				expect(validateDerivedVideoDraft(row, request).ok).toBe(offered);
				if (!offered) continue;
				const body = buildToapisDerivedVideoBody(row, request);
				expect<unknown>(body).toEqual({
					model,
					prompt: "Use @image_1",
					...options,
					dynamic_range: "sdr",
					disable_nsfw: false,
					image_urls: [url],
				});
			}
	});

	test("Flash references use the explicit ratio and an array even for one image, without a text rate", () => {
		const row = toapisVideoQueueRowFor({
			...text("kling-4.0-flash").key,
			operation: "image-reference-to-video",
		});
		if (!row) throw Error("Missing Flash references");
		const draft = createDerivedVideoDraft(row, "Use @image_1");
		expect(draft.references).toEqual([""]);
		expect(draft.options).toEqual({ duration: 5, aspect_ratio: "16:9", watermark: false });
		expect(row.references).toMatchObject({ wire: "image_urls", min: 1, max: 10, localMax: 0 });
		expect(row.rateKey).toBeNull();
		const url = "http://example.org/still.jpg?version=1#first";
		const request = { ...draft, references: [url] };
		expect(validateDerivedVideoDraft(row, request).ok).toBe(true);
		const body = buildToapisDerivedVideoBody(row, request);
		expect<unknown>(body).toEqual({
			model: "kling-4.0-flash",
			prompt: "Use @image_1",
			duration: 5,
			aspect_ratio: "16:9",
			watermark: false,
			resolution: "720p",
			dynamic_range: "sdr",
			disable_nsfw: false,
			image_urls: [url],
		});
		expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({
			status: "unknown",
			reason: "unsupported-model",
		});
	});

	test("Flash accepts the guide’s first-frame request with an unknown price and a distinct submit rule", () => {
		const row = toapisVideoQueueRowFor(klingFlashFrame.key);
		if (!row) throw Error("Missing Flash starting frame");
		expect(row.submitObjects).toEqual(["generation.task"]);
		expect(row.recovery).toBeUndefined();
		expect(row.save?.seconds).toBe(20);
		const url = "https://example.com/first.png";
		const prompt = "Starting from the first frame, the character slowly turns toward the window";
		const body = buildToapisDerivedVideoBody(row, {
			model: row.key.model,
			operation: "first-frame-to-video",
			prompt,
			frames: [url],
			options: { duration: 5, watermark: false },
		});
		expect<unknown>(body).toEqual({
			model: "kling-4.0-flash",
			prompt,
			duration: 5,
			watermark: false,
			resolution: "720p",
			dynamic_range: "sdr",
			disable_nsfw: false,
			image_with_roles: [{ url, role: "first_frame" }],
		});
		expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({ reason: "unsupported-model" });
	});

	test("Kling 4.0 offers 720p and 1080p at four ratios, holding 1080p 21:9 and 4k over the caps", () => {
		const { cells, fields } = text("kling-4.0");
		expect(fields.map(({ wire }) => wire)).toEqual([
			"duration",
			"resolution",
			"aspect_ratio",
			"watermark",
		]);
		for (const cell of cells?.offered ?? []) {
			const frame = labelFrame(String(cell.resolution), String(cell.aspect_ratio));
			expect(frame && fitsLabelFrame(frame)).toBe(true);
		}
		expect(cells?.offered).toHaveLength(7);
		expect(
			cells?.held.map(({ cell, state }) => [cell.resolution, cell.aspect_ratio, state]),
		).toEqual([
			["1080p", "21:9", "pending"],
			["4k", "16:9", "pending"],
			["4k", "9:16", "pending"],
			["4k", "1:1", "pending"],
			["4k", "21:9", "pending"],
		]);
		expect(cells?.held.every((held) => "envelope" in held && held.envelope)).toBe(true);
		// Each check measured 1280 × 720 at 720p 16:9, the label reading.
		expect(labelFrame("720p", "16:9")).toEqual({ width: 1280, height: 720 });
	});

	test("Kling 4.0 Flash sends 720p alone, so its composer offers no tier", () => {
		const { cells, fields } = text("kling-4.0-flash");
		expect(fields.map(({ wire }) => wire)).toEqual(["duration", "aspect_ratio", "watermark"]);
		expect(cells).toBeUndefined();
		for (const ratio of ["16:9", "9:16", "1:1", "21:9"]) {
			const frame = labelFrame("720p", ratio);
			expect(frame && fitsLabelFrame(frame)).toBe(true);
		}
	});
});

test("Wan 2.6 sends one image with resolution and an unknown price", () => {
	const row = wan26FrameCandidate;
	const { model, operation } = row.key;
	const image = "http://example.org/cat.jpg?signature=test#crop";
	const options = {
		duration: 10,
		resolution: "1080p",
		audio: true,
		prompt_extend: true,
		watermark: false,
	};
	const valid = validateDerivedVideoDraft(row, {
		model,
		operation,
		frames: [image],
		options,
		prompt: "  ",
	});
	if (!valid.ok) throw new Error(JSON.stringify(valid.errors));
	const body = buildToapisDerivedVideoBody(row, valid.draft);
	expect<unknown>(body).toEqual({ model, ...options, image_urls: [image], disable_nsfw: false });
	expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({ reason: "unsupported-model" });
});

test("Wan 2.6 admits only its documented explicit text sizes within D6", () => {
	const key = {
		provider: "toapis",
		model: "wan2.6",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing Wan 2.6 explicit-size descriptor.");
	expect(countNoteProblem(row)).toBeNull();
	expect(containerNoteProblem(row)).toBeNull();
	expect(row).toMatchObject({
		d4: { d4: "open-absent" },
		recovery: "uncorrelated",
		submitObjects: ["video", "generation.task"],
		save: { seconds: 15, basis: "provider" },
	});
	for (const descriptor of [row, wan26FrameCandidate]) {
		expect(descriptor.recorded?.some(({ wire }) => wire === "metadata.audio_url")).toBe(false);
		expect(descriptor.wanAudio).toEqual({
			wire: "metadata.audio_url",
			line: 181,
			quote: "Custom reference audio URL (WAV or MP3, 3-30 seconds, up to 15 MB)",
		});
	}
	const sizes = [
		"1280*720",
		"720*1280",
		"960*960",
		"1088*832",
		"832*1088",
		"1920*1080",
		"1080*1920",
		"1440*1440",
		"1632*1248",
		"1248*1632",
	];
	expect(row.fields.find(({ wire }) => wire === "size")).toMatchObject({
		values: sizes,
		preselect: "1920*1080",
	});
	const scalars = { duration: 5, audio: true, watermark: false, prompt_extend: true };
	const draft = { model: key.model, operation: key.operation, prompt: " A quiet pier " };
	for (const size of sizes) {
		const [width, height] = size.split("*").map(Number);
		expect(fitsLabelFrame({ width, height })).toBe(true);
		for (const shot of [undefined, "single", "multi"])
			for (const negative of [undefined, "Fog"])
				for (const effect of [undefined, "Rain"]) {
					const options = {
						...scalars,
						size,
						...(shot && { "metadata.shot_type": shot }),
						...(negative && { "metadata.negative_prompt": " Fog " }),
						...(effect && { "metadata.template": " Rain " }),
					};
					const checked = validateDerivedVideoDraft(row, { ...draft, options });
					if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
					const metadata = {
						...(shot && { shot_type: shot }),
						...(negative && { negative_prompt: negative }),
						...(effect && { template: effect }),
					};
					expect(
						buildToapisDerivedVideoBody(row, checked.draft) as Record<string, unknown>,
					).toEqual({
						...scalars,
						size,
						model: key.model,
						prompt: "A quiet pier",
						disable_nsfw: false,
						...(Object.keys(metadata).length > 0 && { metadata }),
					});
				}
	}
	const exact = { ...scalars, duration: 15, size: "1280*720", seed: 0 };
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "\uD800", options: exact }).ok).toBe(
		false,
	);
	const limits = {
		"metadata.negative_prompt": "🌊".repeat(500),
		"metadata.template": "🎃".repeat(1000),
	};
	const seeded = validateDerivedVideoDraft(row, { ...draft, options: { ...exact, ...limits } });
	if (!seeded.ok) throw new Error(JSON.stringify(seeded.errors));
	expect(buildToapisDerivedVideoBody(row, seeded.draft) as Record<string, unknown>).toMatchObject({
		duration: 15,
		seed: 0,
		metadata: {
			negative_prompt: limits["metadata.negative_prompt"],
			template: limits["metadata.template"],
		},
	});
	const tierSelections = ["720p", "1080p"].flatMap((resolution) =>
		["16:9", "9:16", "1:1", "4:3", "3:4"].map((aspect_ratio) => ({
			...scalars,
			resolution,
			aspect_ratio,
		})),
	);
	for (const options of [
		scalars,
		{ ...exact, "metadata.negative_prompt": "\uD800" },
		{ ...exact, "metadata.template": "\uDC00" },
		{ ...exact, "metadata.negative_prompt": "x".repeat(501) },
		{ ...exact, "metadata.template": `${limits["metadata.template"]}x` },
		{ ...exact, "metadata.shot_type": "" },
		{ ...exact, "metadata.shot_type": "auto" },
		{ ...exact, shot_type: "multi" },
		{ ...exact, negative_prompt: "Fog" },
		{ ...exact, template: "Rain" },
		...tierSelections,
		{ ...scalars, size: "1280*720", duration: 16 },
		{ ...scalars, size: "1280*720", seed: 1.5 },
		{ ...scalars, size: "1280*720", resolution: "720p" },
		{ ...scalars, size: "1280*720", aspect_ratio: "16:9" },
		{ ...scalars, size: "1280x720" },
		{ ...scalars, size: "16:9" },
		{ ...scalars, size: "1280*721" },
		{ ...scalars, size: "1921*1080" },
		{ ...scalars, size: "1280*720", metadata: { shot_type: "multi" } },
		{ ...scalars, size: "1280*720", metadata: { audio_url: "https://cdn.example.net/audio.wav" } },
		{ ...scalars, size: "1280*720", "metadata.audio_url": "https://cdn.example.net/audio.wav" },
		{ ...scalars, size: "1280*720", audio_url: "https://cdn.example.net/audio.wav" },
		{ ...scalars, size: "1280*720", disable_nsfw: false },
	])
		expect(validateDerivedVideoDraft(row, { ...draft, options }).ok).toBe(false);
	expect(toapisVideoQueueRowFor({ ...key, operation: "video-reference-to-video" })).toBeUndefined();
});

const wanImage = "http://cdn.example.org/path/photo?token=1#crop";
const wanAudio = "https://cdn.example.org/path/photo?token=2#play";
const audioLimit = `${"https://cdn.example.org/".padEnd(2044, "a")}🎶`;

test("Wan compares upgraded fetch addresses without rewriting a signed link", () => {
	const url = new URL("http://sound.example.org:80/a?clip=%2B&clip=2#play");
	const original = url.href;
	expect(wanMediaAddress(url)).toBe("https://sound.example.org/a?clip=%2B&clip=2");
	expect(url.href).toBe(original);
});

for (const key of [wan26TextKey, wan26FrameCandidate.key]) {
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing Wan 2.6 descriptor.");
	const draft = createDerivedVideoDraft(row, "Rain", [wanImage]);
	const frame = key.operation === "first-frame-to-video";
	test(`Wan 2.6 ${key.operation} requires its reviewed audio evidence even after rehashing`, () => {
		const { wanAudio, contract, ...withdrawn } = row;
		if (!wanAudio) throw new Error("Missing audio evidence.");
		expect(wan26EvidenceProblem(row)).toBeNull();
		for (const descriptor of [withdrawn, { ...withdrawn, wanAudio: { ...wanAudio, line: 180 } }]) {
			for (const digest of [contract, contractDigest(descriptor)]) {
				expect(wan26EvidenceProblem({ ...descriptor, contract: digest })).toBeTruthy();
			}
		}
	});
	test(`Wan 2.6 ${key.operation} merges audio with settings and keeps the sound switch independent`, () => {
		for (const audio of [true, false]) {
			const options = {
				...draft.options,
				audio,
				"metadata.negative_prompt": "Fog",
				"metadata.template": "Sun",
				...(!frame && { "metadata.shot_type": "multi" }),
			};
			const base = buildToapisDerivedVideoBody(row, { ...draft, options });
			for (const link of [
				wanAudio,
				"http://sound.example.org/clip.wav?a=%2B#intro",
				"https://cdn.example.org/song.mp3",
				audioLimit,
			]) {
				const checked = validateDerivedVideoDraft(row, {
					...draft,
					options,
					referenceAudio: `  ${link}  `,
				});
				if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
				expect(checked.draft.referenceAudio).toBe(link);
				const body = buildToapisDerivedVideoBody(row, checked.draft);
				expect(body).toEqual({ ...base, metadata: { ...base.metadata, audio_url: link } });
				expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({
					reason: "unsupported-model",
				});
			}
		}
	});
	test(`Wan 2.6 ${key.operation} refuses invalid audio, aliases and duplicate media before pricing`, () => {
		for (const link of [
			"",
			" ",
			undefined,
			null,
			[wanAudio],
			{ url: wanAudio },
			`${wanAudio}\ud800`,
			`${audioLimit}!`,
			"file:///local.wav",
			"https://a:b@example.org/song",
			"https://localhost/test",
			"http://127.0.0.1/song",
			"data:audio/wav;base64,YQ==",
			...(frame ? [wanImage, "https://CDN.example.org:443/path/./photo?token=1#play"] : []),
		]) {
			expect(validateDerivedVideoDraft(row, { ...draft, referenceAudio: link }).ok).toBe(false);
		}
		for (const alias of [
			"audio_url",
			"metadata.audio_url",
			"referenceAudioUrls",
			"references",
			"referenceVideo",
			"audio_with_roles",
		]) {
			const edit = { [alias]: wanAudio };
			expect(validateDerivedVideoDraft(row, { ...draft, ...edit }).ok).toBe(false);
			expect(
				validateDerivedVideoDraft(row, { ...draft, options: { ...draft.options, ...edit } }).ok,
			).toBe(false);
		}
	});
}
