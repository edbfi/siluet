import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { videoQueueRowFor as poyoVideoQueueRowFor } from "../../../providers/poyo/video-queue";
import { toapisVideoQueueRowFor } from "../../../providers/toapis/video-rows";
import { derivedVideoWording } from "./review";
import { framingStatement, statedFrameDetails } from "./review/poyo/frames";
import { referenceStatements } from "./review/poyo/references";
import { videoSamePathSentence } from "./review/poyo/terms";

const key = {
	provider: "toapis",
	model: "seedance-2-mini",
	route: "POST /v1/videos/generations",
} as const;

test.each([
	["1920*1080", "1920 × 1080"],
	["720*1280", "720 × 1280"],
])("Wan 2.6 Review states the selected %s dimensions and Gallery check", (size, dimensions) => {
	const row = toapisVideoQueueRowFor({ ...key, model: "wan2.6", operation: "text-to-video" });
	assert.ok(row);
	expect(derivedVideoWording(row, { size }).framing).toBe(
		`ToAPIs specifies ${dimensions} output pixels for this size. Gallery checks the delivered clip against its Save limits.`,
	);
});

test.each([
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
	"image-reference-to-video",
	"video-reference-to-video",
] as const)("Mini %s Review omits provider privacy terms", (operation) => {
	const row = toapisVideoQueueRowFor({ ...key, operation });
	assert.ok(row);
	const wording = derivedVideoWording(row, { resolution: "720p", aspect_ratio: "16:9" });
	expect(JSON.stringify(wording)).not.toMatch(
		/retention|upstream processors|fetched copies|API call logs|sharing the complete/,
	);
	expect(wording.save).toContain("Gallery saves");
});

test.each(["480p", "720p"])(
	"Mini frame Review binds provider and Gallery limits at %s",
	(resolution) => {
		const frame = toapisVideoQueueRowFor({ ...key, operation: "first-frame-to-video" });
		assert.ok(frame);
		const wording = derivedVideoWording(
			frame,
			{ resolution, aspect_ratio: "16:9" },
			resolution === "720p" ? { width: 300, height: 750 } : undefined,
		);
		if (resolution === "720p") expect(wording.framing).toContain("300 × 750");
		expect(wording.framing).not.toMatch(/fits Gallery|1,280 × 720|expects a starting frame/);
		expect(wording.routing).toContain("20 minutes per round");
		expect(wording.routing).toContain("no video generation fee");
		expect(wording.routing).toContain("refund only when billing confirms it");
		expect(wording.routing).toContain("portrait acceptance without it is unknown");
		expect(wording.framing).toContain("JPEG, PNG or WebP");
		expect(wording.framing).toContain("30 MB");
		expect(wording.framing).toContain("300–6,000 px");
		expect(wording.framing).toContain("2:5 to 5:2");
		expect(wording.routing).toContain("optional verified likeness group");
		expect(wording.framing).toContain("whether the selected ratio or the starting frame");
		expect(wording.selection).toBe(`Selected output · ${resolution} · 16:9`);
		expect(wording.framing).toContain("1,920 px per edge and 2,073,600 total pixels");
		expect(wording.save).toContain("up to 15 seconds");
		expect(wording.save).toContain("plus 1 second for container rounding");
	},
);

test("Mini text Review keeps the text-only routing and Save disclosures", () => {
	const mini = toapisVideoQueueRowFor({ ...key, operation: "text-to-video" });
	assert.ok(mini);
	const wording = derivedVideoWording(mini);
	expect(wording.routing).toBe(
		"Fallback may be available on eligible accounts and regions. Its availability and price are unknown.",
	);
	expect(wording.framing).toBeNull();
	expect(wording.save).toContain("up to 15 seconds");
});

test("Review verification sentences require the provider to match", () => {
	const mini = toapisVideoQueueRowFor({ ...key, operation: "image-reference-to-video" });
	assert.ok(mini);
	const poyoRow = {
		...mini,
		key: {
			...mini.key,
			provider: "poyo" as const,
			route: "POST /api/generate/submit" as const,
		},
	};
	const wording = derivedVideoWording(poyoRow);
	expect(wording.samePath).not.toContain("verified ToAPIs representative");
});

test.each([
	["image-reference-to-video", "public image references", "JPEG, PNG or WebP"],
	["video-reference-to-video", "one to three public video references", "MP4 or MOV"],
] as const)("Mini %s Review binds generation terms", (operation, mode, formats) => {
	const row = toapisVideoQueueRowFor({ ...key, operation });
	assert.ok(row);
	const wording = derivedVideoWording(row, { resolution: "720p", aspect_ratio: "16:9" });
	expect(wording.samePath).toContain(`verified ToAPIs representative for ${mode}`);
	expect(wording.evidence).toEqual({
		url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation",
		date: "2026-12-09",
	});
	expect(wording.routing).toContain("refund only when billing confirms it");
	expect(wording.references?.join(" ")).toContain(formats);
	expect(wording.framing).toStartWith("720p · 16:9");
	expect(wording.framing).not.toMatch(/1,280 × 720|exact pixel sizes/);
	expect(wording.framing).toContain("1,920 px per edge and 2,073,600 total pixels");
	expect(wording.save).toContain("plus 1 second for container rounding");
});

test.each([1, 2, 3])("Mini Review binds video terms for %i submitted references", (total) => {
	const row = toapisVideoQueueRowFor({ ...key, operation: "video-reference-to-video" });
	assert.ok(row);
	const wording = derivedVideoWording(row, {
		resolution: "720p",
		aspect_ratio: "16:9",
		video_with_roles: Array.from({ length: total }, (_, index) => ({
			url: `https://clip-${index + 1}.example.com/private.mov?signature=secret#marker`,
			role: "reference_video",
		})),
	});
	const disclosures = wording.references?.join(" ");
	expect(wording.framing).toStartWith(
		`720p · 16:9 · ${total} reference video${total === 1 ? "" : "s"}`,
	);
	expect(disclosures).toContain("MP4 or MOV, 2–15 seconds and up to 50 MB per file");
	expect(disclosures).toContain("separate 100 MiB platform preparation limit");
	expect(disclosures).toContain("at most 15 seconds of combined reference duration");
	expect(disclosures).toContain("does not enforce this recommendation");
	expect(disclosures).toContain("Generate audio requests synced output audio.");
	expect(wording.price).toContain("reference contribution and total charge are unknown");
	const order =
		"Siluet sends the links in the displayed order. ToAPIs does not specify how the model numbers them.";
	if (total === 1) expect(disclosures).not.toContain(order);
	else {
		expect(disclosures).toContain(order);
		expect(disclosures).toContain("ToAPIs acceptance of repeated links is unknown.");
	}
	expect(JSON.stringify(wording)).not.toContain("clip-");
	expect(JSON.stringify(wording)).not.toContain("private.mov");
	expect(JSON.stringify(wording)).not.toContain("signature=secret");
	expect(JSON.stringify(wording)).not.toContain("#marker");
});

test("Mini text scalar Review binds exact representative evidence and conditional disclosures", () => {
	const mini = toapisVideoQueueRowFor({ ...key, operation: "text-to-video" });
	assert.ok(mini);
	const unset = derivedVideoWording(mini, {});
	expect(unset.samePath).toContain("optional seed and watermark on text-to-video");
	expect(unset.scalarOptions?.join(" ")).toContain("Seed unset");
	expect(unset.scalarOptions?.join(" ")).toContain("Watermark unset");
	const chosen = derivedVideoWording(mini, { seed: -1, watermark: false });
	expect(chosen.scalarOptions?.join(" ")).toContain("Seed -1 selected");
	expect(chosen.scalarOptions?.join(" ")).toContain("no special meaning");
	expect(chosen.scalarOptions?.join(" ")).not.toContain("watermark style");
});

test.each([
	["h3-max", "first-and-last-frame-to-video", "image_urls"],
	["h3-max", "reference-to-video", "reference_image_urls"],
	["wan3.0-reference-to-video", "reference-to-video", "reference_video_urls"],
] as const)(
	"Poyo Review covers %s %s and discloses full URLs only for public links",
	(model, operation, wire) => {
		const row = poyoVideoQueueRowFor({
			provider: "poyo",
			route: "POST /api/generate/submit",
			model,
			operation,
		});
		assert.ok(row);
		const link = "https://cdn.example.org/source?private#marker";
		const staged = [slotPlaceholder(1), slotPlaceholder(2)];
		const guidance = wire === "reference_video_urls";
		const sent = guidance ? [link] : [staged[0], link];
		const output = derivedVideoWording(row, { [wire]: sent }).output;
		expect(output).toContain("submitted media or upload address");
		expect(output).toContain("full URL to Poyo.ai, including its query and fragment");
		expect(output).not.toContain(link);
		if (!guidance) {
			const uploaded = derivedVideoWording(row, { [wire]: staged }).output;
			expect(uploaded).toContain("submitted media or upload address");
			expect(uploaded).not.toContain("query and fragment");
		}
	},
);

test("Wan 3.0's adaptive framing is the model maker's claim; a Poyo.ai-quoted auto stays plain", () => {
	const row = (model: string) => ({
		following: true as const,
		key: {
			provider: "poyo" as const,
			model,
			route: "POST /api/generate/submit" as const,
			operation: "first-frame-to-video" as const,
		},
	});
	expect(
		framingStatement(row("wan3.0-image-to-video"), {
			resolution: "720p",
			aspect_ratio: "adaptive",
		}),
	).toStartWith("Alibaba Cloud says adaptive follows the starting frame's aspect ratio.");
	expect(
		framingStatement(row("ltx-2.5-fast"), { resolution: "720p", aspect_ratio: "auto" }),
	).toStartWith("Poyo.ai says framing follows the starting frame.");
});

test("Wan 3.0's reference-mode ratio is the model maker's claim; H3 Max's own page needs no attribution", () => {
	const row = (model: string) => {
		const found = poyoVideoQueueRowFor({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "reference-to-video",
		});
		assert.ok(found, `no ${model} reference row`);
		return found;
	};
	for (const model of ["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"])
		expect(
			referenceStatements(row(model), { resolution: "720p", aspect_ratio: "16:9" })?.[1],
		).toContain(
			"Siluet infers the fixed ratios for image references from the model maker's documentation.",
		);
	expect(
		referenceStatements(row("h3-max"), { resolution: "768p", aspect_ratio: "16:9" })?.[1],
	).toStartWith("Gallery saves clips up to 1,920 px per edge");
});

test("Seedance's reference ratios are Runway's and BytePlus' claim, and its label tiers state no nominal size", () => {
	const row = (model: string) => {
		const found = poyoVideoQueueRowFor({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "reference-to-video",
		});
		assert.ok(found, `no ${model} reference row`);
		return found;
	};
	const attributed =
		"Siluet infers the fixed ratios for image references from Runway and BytePlus.";
	// BytePlus lists 640 × 640 at 480p and 1:1, not the label's 480 × 480: no size is promised.
	for (const model of ["seedance-2", "seedance-2-mini", "seedance-2.5"])
		for (const [resolution, aspect_ratio] of [
			["480p", "1:1"],
			["720p", "21:9"],
		]) {
			const details = referenceStatements(row(model), { resolution, aspect_ratio })?.[1];
			expect(details).toContain(attributed);
			expect(details).toContain("Runway lists a size within Gallery's limits.");
			expect(details).not.toContain(" × ");
		}
	// Seedance 2's 1080p cells read BytePlus' stated frames.
	expect(
		referenceStatements(row("seedance-2"), { resolution: "1080p", aspect_ratio: "16:9" })?.[1],
	).toContain(`${attributed} BytePlus lists 1920 × 1080 pixels for this setting.`);
});

test("text Review attributes published ceilings and omits sizes inferred from tier labels", () => {
	const row = (model: string) => {
		const found = poyoVideoQueueRowFor({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		});
		assert.ok(found, `no ${model} text row`);
		return found;
	};
	const tail =
		"Gallery saves clips up to 1,920 px per edge and 2,073,600 px. A clip outside Gallery's limits is still charged and stays with Poyo.ai.";
	for (const [model, input, host, ceiling] of [
		["kling-o3/standard", { aspect_ratio: "9:16" }, "Runway", "1,280 px per edge and 921,600 px"],
		["kling-o3/pro", { aspect_ratio: "1:1" }, "Runway", "1,920 px per edge and 2,073,600 px"],
		["hailuo-02", {}, "AI/ML API", "1,920 px per edge and 2,073,600 px"],
	] as const) {
		const wording = derivedVideoWording(row(model), { prompt: "a walk", ...input });
		expect([model, wording.framing]).toEqual([
			model,
			`${host}, which serves the same model under its name, documents its clips within ${ceiling}. ${tail}`,
		]);
		expect(wording.save).toContain("Gallery saves complete H.264/AAC MP4 files");
	}
	// A published list can bound all frames for the tier without predicting one output size.
	for (const [model, input, maker, ceiling] of [
		[
			"wan2.6-text-to-video",
			{ resolution: "1080p" },
			"Alibaba Cloud",
			"1,920 px per edge and 2,073,600 px",
		],
		["runway-gen-4.5", { aspect_ratio: "9:16" }, "Runway", "1,280 px per edge and 921,600 px"],
		["seedance-1.0-pro", { resolution: "720p" }, "BytePlus", "1,504 px per edge and 962,560 px"],
		["kling-3.0/pro", { aspect_ratio: "16:9" }, "Runway", "1,920 px per edge and 2,073,600 px"],
	] as const) {
		const wording = derivedVideoWording(row(model), input);
		expect(wording.framing).toStartWith(`${maker} lists frames up to ${ceiling}.`);
	}
	// Tier labels alone do not establish pixel dimensions.
	for (const [model, input] of [
		["kling-3.0-turbo/pro", { aspect_ratio: "16:9" }],
		["kling-2.6", { aspect_ratio: "16:9" }],
		["wan3.0-text-to-video", { resolution: "720p", ratio: "16:9" }],
	] as const)
		expect([model, derivedVideoWording(row(model), input).framing]).toEqual([model, null]);
});

test("a row whose WebM example hold lifted binds what its documentation and check show beside the one-video sentence", () => {
	const key = (model: string) => ({
		provider: "poyo" as const,
		model,
		route: "POST /api/generate/submit" as const,
		operation: "text-to-video" as const,
	});
	const wording = (model: string) => {
		const row = poyoVideoQueueRowFor(key(model));
		assert(row);
		return derivedVideoWording(row);
	};
	const output = (model: string) => wording(model).output;
	const head =
		"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file. Poyo.ai does not state this model's file format, and its example output is a WebM file.";
	const google =
		"Google documents MP4 for this model family, but Poyo.ai does not confirm that its route returns Google's file.";
	const tail =
		"If Poyo.ai returns another format, Gallery saves nothing, and Poyo.ai may still charge for it.";
	// Poyo.ai names Omni Flash as Google's Gemini Omni Flash, whose inline delivery Google states as
	// MP4; Review goes no further than those two sources.
	expect(output("omni-flash")).toBe(
		`${head} Poyo.ai's page says Omni Flash commonly refers to Google's Gemini Omni Flash, and Google documents MP4 for that model's inline delivery; Poyo.ai does not confirm which model ID or delivery its route uses, or that it returns Google's file. ${tail}`,
	);
	expect(output("veo3.1-lite-official")).toBe(
		`${head} Siluet's check of this model on 2026-12-09, one 4-second 720p 16:9 text-to-video request without sound, returned an MP4. ${google} ${tail}`,
	);
	// H3 Max stays the verified representative; Lite's own check is limited to the request it ran.
	const lead = "Same request path as verified H3 Max on Poyo.ai. Options from Poyo.ai's schema";
	expect(wording("veo3.1-lite-official").samePath).toStartWith(lead);
	expect(wording("veo3.1-lite-official").samePath).toEndWith(
		"This model's options were not tested individually. Siluet checked only its file format, on one 4-second 720p 16:9 text-to-video request without sound.",
	);
	expect(wording("veo3.1-lite-official").samePath).not.toContain(
		"This model was not tested individually.",
	);
	for (const model of ["omni-flash", "veo3.1-fast-official"])
		expect(wording(model).samePath).toBe(videoSamePathSentence);
	// A row whose example is an MP4 keeps the one sentence.
	expect(output("veo3.1-lite")).toBe(
		"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file.",
	);
});

test.each([
	["kling-v3", { mode: "pro", aspect_ratio: "9:16" }, "Mode pro · 9:16"],
	["seedance-2-ext", { size: "4:3", resolution: "720p" }, "720p · 4:3"],
	["wan3.0-video", { resolution: "480p", ratio: "4:3" }, "480p · 4:3"],
	["wan2.6", { size: "1280*720" }, "1280 × 720 px"],
] as const)(
	"Review binds the selected output on %s without using the request preview",
	(model, input, summary) => {
		const row = toapisVideoQueueRowFor({ ...key, model, operation: "text-to-video" });
		assert.ok(row);
		expect(derivedVideoWording(row, input).selection).toBe(`Selected output · ${summary}`);
	},
);

test.each([
	["wan2.5-text-to-video", { aspect_ratio: "1920*1080" }, "1920 × 1080 px", "Poyo.ai"],
	[
		"magi-2",
		{ resolution: "1080p", aspect_ratio: "9:16" },
		"1080p · 9:16",
		"Poyo.ai lists 1080 × 1920",
	],
	[
		"seedance-2",
		{ resolution: "1080p", aspect_ratio: "16:9" },
		"1080p · 16:9",
		"BytePlus lists 1920 × 1080",
	],
] as const)(
	"Review separates the selected output from published or measured evidence on %s",
	(model, input, summary, source) => {
		const row = poyoVideoQueueRowFor({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		});
		assert.ok(row);
		const wording = derivedVideoWording(row, input);
		expect(wording.selection).toBe(`Selected output · ${summary}`);
		expect(wording.framing).toContain(source);
	},
);

test("Review identifies a measured frame as one observation", () => {
	const source = { clip: "sample.mp4", measuredAt: "2026-12-10", moovSha256: "1".repeat(64) };
	expect(statedFrameDetails({ width: 1280, height: 704 }, [source])).toEqual([
		"Siluet measured 1280 × 704 pixels on one clip.",
	]);
});
