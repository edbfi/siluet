import { describe, expect, test } from "bun:test";
import {
	grokFrameCandidates,
	grokReferenceCandidate,
} from "#lib/server/providers/toapis/video/grok.ts";
import { hailuoFrameCandidates } from "#lib/server/providers/toapis/video/hailuo.ts";
import { klingFrameCandidates } from "#lib/server/providers/toapis/video/kling-frames.ts";
import { klingOmniFrameCandidates } from "#lib/server/providers/toapis/video/kling-omni-frames.ts";
import {
	kling4ReferenceCandidates,
	klingFlashFrameCandidate,
} from "#lib/server/providers/toapis/video/kling4-media.ts";
import { magiCandidates } from "#lib/server/providers/toapis/video/magi.ts";
import { h3FrameCandidates } from "#lib/server/providers/toapis/video/minimax-h3.ts";
import { seedance2FrameCandidates } from "#lib/server/providers/toapis/video/seedance-2-frames.ts";
import { seedance2TextCandidates } from "#lib/server/providers/toapis/video/seedance-2-text.ts";
import { viduFrameCandidates } from "#lib/server/providers/toapis/video/vidu-frames.ts";
import { wan26FrameCandidate } from "#lib/server/providers/toapis/video/wan26-frame.ts";
import { toapisVideoQueueRowFor } from "#lib/server/providers/toapis/video-rows.ts";
import inventory from "#lib/server/providers/toapis/video-rows-inventory.json";
import { fieldSnapshot } from "#lib/server/services/prompts/snapshot.ts";
import { videoPrefill } from "#lib/server/services/prompts/video-prefill.ts";
import type { prepareVideoComposer } from "#lib/server/services/video-studio/composer.ts";
import { queuedVideoChoices, reviewOnlyVideoRows } from "#lib/shared/media-catalog/picker.ts";
import { releasedVideoOperations } from "#lib/shared/media-catalog/registry.ts";
import {
	expandToapisVideoComposerRows,
	expandVideoComposerRows,
	type TabulatedVideoComposer,
} from "#lib/shared/media-catalog/video-cells-projection.ts";
import { videoComposerRows } from "#lib/shared/media-catalog/video-queue.ts";
import { videoDefaults } from "#lib/shared/video-studio/seedance.ts";
import { unknownVideoPriceAcceptance } from "#lib/shared/video-studio/seedance-review.ts";
import {
	editAcceptance,
	flashSourceHint,
	sourceClipHint,
} from "#lib/shared/video-studio/source-edit.ts";
import sources from "../../../scripts/media-catalog/sources/toapis-pages.json";
import { load } from "./+page.server";

test("Video Studio sends the picker in catalog order and both compact composers in catalog order", async () => {
	const locals = { studio: { cleaning: { read: async () => ({ enabled: true, revision: 0 }) } } };
	const url = new URL("http://localhost/video");
	const data = (await load({ locals, url } as never)) as Record<string, unknown>;
	const shippedPoyo: readonly string[] = releasedVideoOperations
		.filter(({ key }) => key.provider === "poyo")
		.map(({ key }) => key.model);
	const models = queuedVideoChoices
		.filter(({ provider, model }) => provider !== "poyo" || !shippedPoyo.includes(model))
		.map(({ provider, model }) => ({ provider, model }));

	expect(data.localMp4Qualified).toBe(true);
	expect(data.localMp4AudioQualified).toBe(true);
	expect(data.localMiniMp4Qualified).toBe(true);
	expect(data.localFlashMp4Qualified).toBe(true);
	expect(data.flashEditAvailable).toBe(false);
	expect(data.offlinePair).toBe(false);
	expect(data.mp4Hints).toEqual({
		extension: "",
		source: expect.stringContaining("H.264 video with optional AAC-LC audio, 4–15 seconds"),
		mini: expect.stringContaining(
			"1 to 3 H.264 MP4 files with optional AAC-LC audio, 2–15 seconds",
		),
		flash: expect.stringContaining("H.264 MP4 without audio, 4–15 seconds"),
	});
	expect(data.queueVideoModels).toStrictEqual(models);
	expect(data.referenceHints).toMatchObject({
		pair: [expect.stringContaining("JPEG"), expect.stringContaining("WAV")],
	});
	expect(data).not.toHaveProperty("queuedVideoChoices");
	expect(data.poyoVideoHint).toBe(
		"Poyo.ai Seedance 2.5 can queue Text to video, Animate a still, First and last frame, and Guide with reference images.",
	);
	expect(data).not.toHaveProperty("poyoSeedance");
	const rows = [
		...expandVideoComposerRows(data.poyoVideoComposer as TabulatedVideoComposer),
		...expandToapisVideoComposerRows(data.toapisVideoComposer as TabulatedVideoComposer),
	];
	const frames = rows.filter((row) => row.frames);
	const frameHints = data.frameHints as ReturnType<typeof prepareVideoComposer>["frameHints"];
	expect(Object.keys(frameHints.byRow)).toHaveLength(frames.length);
	for (const {
		key: { provider, model, operation },
	} of frames) {
		const { link, note } = frameHints.byRow[`${provider}/${model}/${operation}`];
		expect(link).toBeTruthy();
		if (provider === "toapis" && model.startsWith("MiniMax-H3"))
			expect(note).toBe("ToAPIs automatically follows the input shape.");
	}
	const automatic = rows.filter(
		({ key, frames }) =>
			key.provider === "toapis" &&
			(key.model.startsWith("MiniMax-H3") ||
				["kling-v2-6", "kling-v3", "kling-3.0-turbo"].includes(key.model)) &&
			frames,
	);
	expect(automatic).toHaveLength(12);
	for (const row of automatic) {
		expect(row.following).toBeTrue();
		expect(row.fields.some(({ wire }) => wire === "aspect_ratio")).toBeFalse();
	}
	expect(
		rows
			.filter(({ key }) => key.provider === "toapis" && key.model === "magi-2")
			.map(({ key }) => key.operation),
	).toEqual(["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"]);
	expect(
		rows.filter(({ key }) => key.model === "happyhorse-1.1").map(({ key }) => key.operation),
	).toEqual(["text-to-video", "image-reference-to-video", "first-frame-to-video"]);
	expect(JSON.stringify(rows)).toBe(JSON.stringify(videoComposerRows));
	expect(data.sourceEditCopy).toEqual({
		extension: "ToAPIs chooses the framing. Describe how to extend the source clip in your prompt.",
		flashEdit: "Edit length follows the source clip. ToAPIs chooses the framing.",
		regularEdit: "Edit length and framing follow the source clip.",
		still: "BytePlus says the video keeps the starting frame’s aspect ratio.",
		regularHint: sourceClipHint,
		flashHint: flashSourceHint,
		regularAcceptance: editAcceptance,
		unknownPrice: unknownVideoPriceAcceptance,
	});
	const reviewRows = data.reviewOnlyVideoRows;
	if (!Array.isArray(reviewRows)) throw new Error("Missing Video Studio review-only rows.");
	expect(reviewRows.slice(0, reviewOnlyVideoRows.length)).toEqual([...reviewOnlyVideoRows]);
	const extensionRows = reviewRows.slice(reviewOnlyVideoRows.length);
	for (const row of extensionRows) expect(row).toMatchObject({ operations: ["video-extension"] });
	// HappyWan now offers Extend video beside its live modes. Never duplicate the picker entry.
	for (const model of ["happywan", "happywan-prime"]) {
		expect(models.filter((row) => row.model === model && row.provider === "toapis")).toHaveLength(
			1,
		);
		expect(extensionRows).not.toContainEqual(
			expect.objectContaining({ provider: "toapis", model }),
		);
	}
	expect(data.extensionHolds).toEqual(
		expect.arrayContaining(
			["happywan", "happywan-prime"].map((model) =>
				expect.objectContaining({ provider: "toapis", model, operations: ["video-extension"] }),
			),
		),
	);
});

test.each(["muse-video", "muse-video-2"])(
	"ToAPIs %s cannot be restored by direct selection or prefill",
	async (model) => {
		const locals = { studio: { cleaning: { read: async () => null } } };
		const url = new URL(`http://localhost/video?model=toapis:${model}`);
		const data = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(data.queueVideoModels).not.toContainEqual(
			expect.objectContaining({ provider: "toapis", model }),
		);
		expect(data.initialDerived).toBeUndefined();
		for (const operation of [
			"text-to-video",
			"image-reference-to-video",
			"video-edit",
			"multimodal-reference-to-video",
		]) {
			const saved = { v: 1, provider: "toapis", model, operation, options: {}, text: {} } as const;
			expect(videoPrefill(saved, "Pier")).not.toHaveProperty("derived");
		}
	},
);
for (const [id, operations] of [
	["magi-2", ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"]],
	["MiniMax-Hailuo-02", ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"]],
	["MiniMax-Hailuo-2.3", ["text-to-video", "first-frame-to-video"]],
] as const)
	test(`stale evidence moves ${id} to Review only, including direct selection and prefill`, async () => {
		const hailuo = id.startsWith("MiniMax-Hailuo-");
		const pin = hailuo ? inventory.text.find(({ model }) => model === id) : sources.pages.catalog;
		if (!pin) throw Error(`Missing ${id} evidence`);
		const original = pin.sha256;
		const model = { provider: "toapis", model: id } as const;
		const locals = { studio: { cleaning: { read: async () => null } } };
		const url = new URL(`http://localhost/video?model=toapis:${id}`);
		try {
			pin.sha256 = "0".repeat(64);
			const data = (await load({ locals, url } as never)) as Record<string, unknown>;
			expect(data.queueVideoModels).not.toContainEqual(model);
			expect(data.initialDerived).toBeUndefined();
			expect(data.initialReviewOnly).toMatchObject({
				...model,
				operations,
				reason: expect.stringMatching(hailuo ? /current evidence/ : /model catalog$/),
			});
			expect(data.reviewOnlyVideoRows).toContainEqual(data.initialReviewOnly);
			for (const operation of operations) {
				const saved = { v: 1, ...model, operation, options: {}, text: {} } as const;
				expect(videoPrefill(saved, "Pier")).not.toHaveProperty("derived");
			}
		} finally {
			pin.sha256 = original;
		}
	});

test("a stale MAGI-2 starting-frame note holds only that operation", async () => {
	const note = magiCandidates.find(
		({ key }) => key.operation === "first-frame-to-video",
	)?.ratioNote;
	if (!note) throw new Error("Missing MAGI-2 starting-frame evidence");
	const model = { provider: "toapis", model: "magi-2" } as const;
	const locals = { studio: { cleaning: { read: async () => null } } };
	const url = new URL("http://localhost/video?model=toapis:magi-2");
	const previous = note.page;
	try {
		Object.assign(note, { page: "0".repeat(64) });
		const data = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(data.queueVideoModels).toContainEqual(model);
		expect(data.initialDerived).toMatchObject({ ...model, operation: "text-to-video" });
		expect(data.initialReviewOnly).toBeUndefined();
		expect(data.operationHolds).toEqual([
			expect.objectContaining({
				...model,
				operations: ["first-frame-to-video"],
				reason: expect.stringContaining("current evidence"),
			}),
		]);
		for (const { key } of magiCandidates) {
			const saved = { v: 1, ...model, operation: key.operation, options: {}, text: {} } as const;
			const result = videoPrefill(saved, "Pier");
			if (key.operation === "first-frame-to-video") expect(result).not.toHaveProperty("derived");
			else expect(result).toHaveProperty("derived", key);
		}
	} finally {
		Object.assign(note, { page: previous });
	}
});

test("stale HappyHorse catalog evidence holds both image modes and keeps text available", async () => {
	const model = { provider: "toapis", model: "happyhorse-1.1" } as const;
	const locals = { studio: { cleaning: { read: async () => null } } };
	const url = new URL("http://localhost/video?model=toapis:happyhorse-1.1");
	const pin = sources.pages.catalog;
	const original = pin.sha256;
	try {
		pin.sha256 = "0".repeat(64);
		const data = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(data.queueVideoModels).toContainEqual(model);
		expect(data.initialDerived).toMatchObject({ ...model, operation: "text-to-video" });
		const saved = { v: 1, ...model, options: {}, text: {} } as const;
		for (const [operation, subject] of [
			["image-reference-to-video", "image references"],
			["first-frame-to-video", "starting frames"],
		]) {
			expect(data.operationHolds).toContainEqual(
				expect.objectContaining({
					...model,
					operations: [operation],
					reason: expect.stringContaining("ToAPIs catalog"),
				}),
			);
			const held = videoPrefill({ ...saved, operation }, "Pier");
			expect(held).not.toHaveProperty("derived");
			expect(held.draft.prompt).toBe("Pier");
			expect(held.message).toBe(`HappyHorse 1.1 ${subject} are on hold. Your prompt is filled in.`);
		}
		expect(videoPrefill({ ...saved, operation: "text-to-video" }, "Pier")).toMatchObject({
			derived: { ...model, operation: "text-to-video" },
		});
	} finally {
		pin.sha256 = original;
	}
});

test("H3 holds only the operations bound to withdrawn evidence", async () => {
	const locals = { studio: { cleaning: { read: async () => null } } };
	const selected = h3FrameCandidates[0];
	const { key, followingNote } = selected;
	const url = new URL(`http://localhost/video?model=toapis:${key.model}`);
	const page = followingNote.page;
	const catalog = sources.pages.catalog.sha256;
	try {
		Object.assign(followingNote, { page: "0".repeat(64) });
		const data = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(data.operationHolds).toEqual([
			expect.objectContaining({ model: key.model, operations: [key.operation] }),
		]);
		expect(data.initialDerived).toMatchObject({ model: key.model, operation: "text-to-video" });
		for (const candidate of h3FrameCandidates) {
			const { provider, model, operation } = candidate.key;
			const result = videoPrefill(
				{ v: 1, provider, model, operation, options: {}, text: {} },
				"Pier",
			);
			if (candidate === selected) {
				expect(result).not.toHaveProperty("derived");
				expect(result.message).toContain("on hold");
			} else expect(result).toHaveProperty("derived", candidate.key);
		}
		sources.pages.catalog.sha256 = "0".repeat(64);
		const max = { provider: "toapis", model: "MiniMax-H3-Max" } as const;
		url.searchParams.set("model", "toapis:MiniMax-H3-Max");
		const shared = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(shared.queueVideoModels).not.toContainEqual(max);
		expect(shared.initialDerived).toBeUndefined();
		expect(shared.initialReviewOnly).toMatchObject({
			...max,
			operations: ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"],
		});
		const saved = {
			v: 1,
			...max,
			operation: "text-to-video",
			text: {},
			options: { "metadata.extra.prompt_expansion_mode": "quality" },
		} as const;
		const restored = videoPrefill(saved, "Pier");
		expect(restored).not.toHaveProperty("derived");
		expect(restored).not.toHaveProperty("options");
		expect(restored.message).toContain("on hold");
		for (const model of new Set(h3FrameCandidates.map(({ key }) => key.model))) {
			if (model === max.model) continue;
			expect(shared.operationHolds).toContainEqual(
				expect.objectContaining({
					model,
					operations: ["first-frame-to-video", "first-and-last-frame-to-video"],
				}),
			);
			expect(shared.queueVideoModels).toContainEqual({ provider: "toapis", model });
		}
	} finally {
		Object.assign(followingNote, { page });
		sources.pages.catalog.sha256 = catalog;
	}
});

for (const candidates of [klingFrameCandidates, viduFrameCandidates]) {
	const selected = candidates.find((row) => row.key.operation === "first-and-last-frame-to-video");
	if (!selected) throw Error("Missing frame pair");
	test(`A stale ${selected.key.model} pair leaves text and the starting frame available and Run again restores no links`, async () => {
		const { key } = selected;
		const followingNote = "framingNote" in selected ? selected.framingNote : selected.followingNote;
		const locals = { studio: { cleaning: { read: async () => null } } };
		const url = new URL(`http://localhost/video?model=toapis:${key.model}`);
		const page = followingNote.page;
		const saved = {
			v: 1,
			provider: key.provider,
			model: key.model,
			operation: key.operation,
			options: { duration: 6, audio: true },
			text: {},
		} as const;
		const prefill = videoPrefill(saved, "Wave");
		expect(prefill).toMatchObject({ derived: key, options: { audio: true, duration: 6 } });
		expect(prefill).not.toHaveProperty("frames");
		try {
			Object.assign(followingNote, { page: "0".repeat(64) });
			const data = (await load({ locals, url } as never)) as Record<string, unknown>;
			expect(data.operationHolds).toEqual([
				expect.objectContaining({ model: key.model, operations: [key.operation] }),
			]);
			expect(data.initialDerived).toMatchObject({ model: key.model, operation: "text-to-video" });
			expect(videoPrefill(saved, "Wave")).not.toHaveProperty("derived");
			expect(videoPrefill({ ...saved, operation: "first-frame-to-video" }, "Wave")).toHaveProperty(
				"derived.operation",
				"first-frame-to-video",
			);
		} finally {
			Object.assign(followingNote, { page });
		}
	});
}

const omniModels = ["gemini-omni-flash-preview-official", "gemini-omni-1.1-flash-preview-official"];
for (const stale of [...omniModels, "catalog"])
	test(`Gemini Omni picker and Run again follow Queue when ${stale} evidence changes`, async () => {
		const pin =
			stale === "catalog"
				? sources.pages.catalog
				: inventory.text.find(({ model }) => model === stale);
		if (!pin) throw Error("Missing Gemini Omni evidence");
		const original = pin.sha256;
		const locals = { studio: { cleaning: { read: async () => null } } };
		try {
			pin.sha256 = "0".repeat(64);
			for (const model of omniModels) {
				const choice = { provider: "toapis", model } as const;
				const key = {
					...choice,
					operation: "text-to-video",
					route: "POST /v1/videos/generations",
				} as const;
				const url = new URL(`http://localhost/video?model=toapis:${model}`);
				const data = (await load({ locals, url } as never)) as Record<string, unknown>;
				const options = {
					duration: 7,
					aspect_ratio: "9:16",
					...(model === omniModels[1] && { resolution: "720p" }),
					"metadata.temperature": 0,
					"metadata.topP": 0.6789,
				};
				const restored = videoPrefill(
					{ v: 1, ...choice, operation: key.operation, options, text: {} },
					"Clouds",
				);
				const frame = { ...key, operation: "first-frame-to-video" } as const;
				const restoredFrame = videoPrefill(
					{ v: 1, ...choice, operation: frame.operation, options, text: {} },
					"Clouds",
				);
				if (stale === "catalog" || stale === model) {
					expect(toapisVideoQueueRowFor(frame)).toBeUndefined();
					expect(restoredFrame).not.toHaveProperty("derived");
					expect(restoredFrame.message).toMatch(/Gemini Omni image requests are on hold/);
					expect(toapisVideoQueueRowFor(key)).toBeUndefined();
					expect(restored).not.toHaveProperty("derived");
					expect(restored).not.toHaveProperty("model");
					expect(restored).not.toHaveProperty("options");
					expect(restored.draft.prompt).toBe("Clouds");
					expect(restored.message).toMatch(/Gemini Omni.*on hold.*prompt is filled in/);
					expect(data.initialDerived).toBeUndefined();
					expect(data.queueVideoModels).not.toContainEqual(choice);
					expect(data.initialReviewOnly).toMatchObject({
						...choice,
						operations: [key.operation, "first-frame-to-video"],
						reason: expect.stringMatching(/Gemini Omni.*current evidence/),
					});
					expect(data.reviewOnlyVideoRows).toContainEqual(data.initialReviewOnly);
				} else {
					expect(toapisVideoQueueRowFor(key)).toBeDefined();
					expect(data.queueVideoModels).toContainEqual(choice);
					expect(data.initialDerived).toEqual(key);
					expect(restoredFrame).toMatchObject({ derived: frame, options });
					expect(data.initialReviewOnly).toBeUndefined();
					expect(restored).toMatchObject({ derived: key, options });
				}
			}
		} finally {
			pin.sha256 = original;
		}
	});

for (const model of ["seedance-2", "seedance-2-fast"])
	test(`${model} keeps text and frame holds separate until all three are held`, async () => {
		const choice = { provider: "toapis", model };
		const locals = { studio: { cleaning: { read: async () => null } } };
		const url = new URL(`http://localhost/video?model=toapis:${model}`);
		const page = async () => (await load({ locals, url } as never)) as Record<string, unknown>;
		const rows = [...seedance2TextCandidates, ...seedance2FrameCandidates].filter(
			({ key }) => key.model === model,
		);
		const [text, start, pair] = rows;
		const saved = {
			v: 1,
			...choice,
			operation: "text-to-video",
			text: {},
			options: {
				duration: 5,
				aspect_ratio: "16:9",
				resolution: "720p",
				generate_audio: true,
				seed: 0,
				watermark: false,
			},
		} as const;
		expect(videoPrefill(saved, "Wave")).toMatchObject({
			derived: text.key,
			options: saved.options,
		});
		const originals = rows.map(({ countNote }) => countNote.statusGuide);
		try {
			Object.assign(start.countNote, { statusGuide: "0".repeat(64) });
			expect((await page()).initialDerived).toEqual(text.key);
			Object.assign(text.countNote, { statusGuide: "0".repeat(64) });
			expect(videoPrefill(saved, "Wave")).not.toHaveProperty("derived");
			const partial = await page();
			expect(partial.initialDerived).toEqual(pair.key);
			expect(partial.queueVideoModels).toContainEqual(choice);
			expect(partial.operationHolds).toContainEqual(
				expect.objectContaining({
					...choice,
					operations: [text.key.operation, start.key.operation],
				}),
			);

			Object.assign(pair.countNote, { statusGuide: "0".repeat(64) });
			const held = await page();
			expect(held.initialReviewOnly).toMatchObject({
				...choice,
				operations: [text.key.operation, start.key.operation, pair.key.operation],
				reason: expect.stringContaining("current evidence"),
			});
			expect(held.queueVideoModels).not.toContainEqual(choice);
			expect(held.reviewOnlyVideoRows).toContainEqual(held.initialReviewOnly);
		} finally {
			for (const [i, row] of rows.entries())
				Object.assign(row.countNote, { statusGuide: originals[i] });
		}
	});

const viduOperations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
] as const;

async function expectViduAvailability(model: string, held: readonly string[]) {
	const choice = { provider: "toapis", model } as const;
	const locals = { studio: { cleaning: { read: async () => null } } };
	const url = new URL(`http://localhost/video?model=toapis:${model}`);
	const data = (await load({ locals, url } as never)) as Record<string, unknown>;
	const options = {
		audio: true,
		"metadata.movement_amplitude": "large",
		"metadata.audio_type": "speech_only",
	};
	for (const operation of viduOperations) {
		const key = { ...choice, operation, route: "POST /v1/videos/generations" } as const;
		const restored = videoPrefill({ v: 1, ...choice, operation, options, text: {} }, "Wave");
		if (held.includes(operation)) {
			expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			expect(restored).not.toHaveProperty("derived");
			expect(restored).not.toHaveProperty("options");
			expect(restored.draft.prompt).toBe("Wave");
			expect(restored.message).toContain("on hold");
		} else {
			expect(restored).toMatchObject({ derived: key, options });
		}
	}
	const first = viduOperations.find((op) => !held.includes(op));
	if (first) {
		expect(data.queueVideoModels).toContainEqual(choice);
		expect(data.initialDerived).toMatchObject({ ...choice, operation: first });
		expect(data.operationHolds).toEqual(
			held.length ? [expect.objectContaining({ ...choice, operations: held })] : [],
		);
	} else {
		expect(data.initialDerived).toBeUndefined();
		expect(data.queueVideoModels).not.toContainEqual(choice);
		expect(data.initialReviewOnly).toMatchObject({
			...choice,
			operations: held,
			reason: expect.stringContaining("current evidence"),
		});
		expect(data.reviewOnlyVideoRows).toContainEqual(data.initialReviewOnly);
	}
}

for (const shared of [false, true])
	test(`Vidu ${shared ? "catalog" : "Pro inventory"} withdrawal moves affected editions to Review only and restores only the prompt`, async () => {
		const pin = shared
			? sources.pages.catalog
			: inventory.text.find(({ model }) => model === "viduq3-pro");
		if (!pin) throw Error("Missing Vidu inventory");
		const original = pin.sha256;
		try {
			pin.sha256 = "0".repeat(64);
			await expectViduAvailability("viduq3-pro", viduOperations);
			await expectViduAvailability("viduq3-turbo", shared ? viduOperations : []);
		} finally {
			pin.sha256 = original;
		}
	});

test("Vidu text withdrawal keeps both frame modes available for selection and Run again", async () => {
	const row = toapisVideoQueueRowFor({
		provider: "toapis",
		model: "viduq3-pro",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	});
	if (!row) throw Error("Missing Vidu text descriptor");
	const { contract } = row;
	try {
		Object.assign(row, { contract: "0".repeat(64) });
		await expectViduAvailability("viduq3-pro", ["text-to-video"]);
	} finally {
		Object.assign(row, { contract });
	}
});

test("stale HappyWan media evidence holds only the affected reference key in the picker and Run again", async () => {
	const { happyWanCandidates } = await import("#lib/server/providers/toapis/video/happywan.ts");
	const note = happyWanCandidates.find(
		(row) => row.references && row.key.model === "happywan-prime",
	)?.mediaNote;
	if (!note) throw Error("Missing reference note");
	const locals = { studio: { cleaning: { read: async () => null } } };
	const url = new URL("http://localhost/video?model=toapis:happywan-prime");
	const previous = note.page;
	try {
		note.page = "a".repeat(64);
		const data = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(data.operationHolds).toEqual([
			expect.objectContaining({
				model: "happywan-prime",
				operations: ["multimodal-reference-to-video"],
			}),
		]);
		for (const { key } of happyWanCandidates) {
			const saved = { v: 1, ...key, options: {}, text: {} } as const;
			const result = videoPrefill(saved, "Lake");
			if (key.model === "happywan-prime" && key.operation === "multimodal-reference-to-video")
				expect(result).not.toHaveProperty("derived");
			else expect(result).toHaveProperty("derived", key);
		}
	} finally {
		note.page = previous;
	}
});

describe("Seedance 2.5 Ext images, videos and audio", () => {
	const model = "seedance-2.5-ext";
	const operation = "multimodal-reference-to-video";
	const list = `${model} ${operation}`;
	const saved = (operation: string, seconds = 21) =>
		({
			v: 1,
			provider: "toapis",
			model,
			operation,
			options: { seconds, size: "9:16" },
			text: {},
		}) as const;
	const open = async () => {
		const locals = { studio: { cleaning: { read: async () => null } } };
		const url = new URL(`http://localhost/video?model=toapis:${model}`);
		return (await load({ locals, url } as never)) as ReturnType<typeof prepareVideoComposer>;
	};

	test("the page serves the operation with its limits and messages", async () => {
		const data = await open();
		expect(data.operationHolds).toEqual([]);
		expect(data.modeNames[list]).toBe("Guide with images, videos and audio");
		expect(data.referenceHints.lists[list]).toMatchObject({
			images: 30,
			max: 10,
			legend: "Reference images, videos and audio",
			mixed: { sounds: 10, media: "Add a reference video or audio." },
		});
		// The image operation keeps its own list and name.
		expect(data.referenceHints.lists[`${model} image-reference-to-video`]).toBeUndefined();
		expect(data.modeNames[`${model} image-reference-to-video`]).toBeUndefined();
	});

	test("Run again restores the settings with empty lists", () => {
		const restored = videoPrefill(saved(operation), "Reeds");
		expect(restored).toMatchObject({
			derived: { model, operation },
			draft: { prompt: "Reeds" },
			options: { seconds: 21, size: "9:16" },
			message: "Attach the files or links again. Siluet doesn't keep them.",
		});
	});

	test("Run again resets a saved 15 seconds to the default", () => {
		expect(videoPrefill(saved(operation, 15), "Reeds")).toMatchObject({
			derived: { model, operation },
			options: { seconds: 4, size: "9:16" },
			message:
				"Some options changed back to their defaults. Attach the files or links again. Siluet doesn't keep them.",
		});
		// The image operation still takes 15 seconds with up to ten images.
		expect(videoPrefill(saved("image-reference-to-video", 15), "Reeds")).toMatchObject({
			options: { seconds: 15 },
		});
	});

	test("lapsed HappyWan evidence holds this operation alone, also in Run again", async () => {
		const { happyWanCandidates } = await import("#lib/server/providers/toapis/video/happywan.ts");
		const note = happyWanCandidates.find(
			(row) => row.references && row.key.model === "happywan",
		)?.mediaNote;
		if (!note) throw Error("Missing reference note");
		const previous = note.page;
		try {
			note.page = "a".repeat(64);
			expect((await open()).operationHolds).toContainEqual({
				provider: "toapis",
				model,
				media: "video",
				operations: [operation],
				reason: "Seedance 2.5 Ext requests with videos or audio are on hold",
			});
			expect(videoPrefill(saved(operation), "Reeds")).toEqual({
				draft: { ...videoDefaults, prompt: "Reeds" },
				message:
					"Seedance 2.5 Ext requests with videos or audio are on hold. Your prompt is filled in.",
			});
			// Images alone keep their ten-link offer.
			expect(videoPrefill(saved("image-reference-to-video"), "Reeds")).toHaveProperty("derived");
		} finally {
			note.page = previous;
		}
		expect((await open()).operationHolds).toEqual([]);
	});
});

test("Run again restores Flash duration and watermark with a fresh starting frame slot", () => {
	const { key } = klingFlashFrameCandidate;
	const options = { duration: 19, watermark: true };
	const prefill = videoPrefill(
		{ v: 1, provider: "toapis", model: key.model, operation: key.operation, options, text: {} },
		"Clouds",
	);
	expect(prefill).toMatchObject({ derived: key, options });
	expect(prefill).not.toHaveProperty("frames");
});

test("Run again restores Wan 2.6 text settings and leaves omitted fields unset", () => {
	const key = { ...wan26FrameCandidate.key, operation: "text-to-video" } as const;
	const options = {
		duration: 11,
		size: "1280*720",
		prompt_extend: false,
		audio: false,
		watermark: true,
		seed: 0,
	};
	const text = { "metadata.negative_prompt": "Fog", "metadata.template": "Rain" };
	const saved = {
		v: 1,
		provider: "toapis",
		model: key.model,
		operation: key.operation,
		options,
	} as const;
	const withShot = { ...options, "metadata.shot_type": "multi" };
	const restored = videoPrefill({ ...saved, options: withShot, text }, "Daybreak");
	expect(restored).toMatchObject({
		derived: key,
		draft: { prompt: "Daybreak" },
		options: { ...withShot, ...text },
	});
	expect(videoPrefill({ ...saved, text: {} }, "Daybreak").options).toEqual(options);
});

test("Run again restores Wan 2.6 image settings and saved texts without an image link", () => {
	const { key } = wan26FrameCandidate;
	const options = {
		duration: 11,
		resolution: "720p",
		aspect_ratio: "4:3",
		seed: -7,
		prompt_extend: false,
		audio: false,
		watermark: true,
	};
	const text = { "metadata.negative_prompt": "Fog", "metadata.template": "Rain" };
	const prefill = videoPrefill(
		{ v: 1, provider: "toapis", model: key.model, operation: key.operation, options, text },
		"Daybreak",
	);
	expect(prefill).toMatchObject({
		derived: key,
		draft: { prompt: "Daybreak" },
		options: { ...options, ...text },
	});
	expect(prefill).not.toHaveProperty("frames");
});

test("Run again restores both Omni texts and settings with blank frame slots", () => {
	const { key } = klingOmniFrameCandidates[1];
	const options = { duration: 11, aspect_ratio: "1:1", mode: "std", watermark: true, audio: true };
	const text = { "metadata.negative_prompt": "No <<<element_3>>> or glare" };
	const prompt = "{{image_1}} to [[image_2]]";
	const prefill = videoPrefill(
		{ v: 1, provider: "toapis", model: key.model, operation: key.operation, options, text },
		prompt,
	);
	expect(prefill).toMatchObject({
		derived: key,
		draft: { prompt },
		options: { ...options, ...text },
	});
	expect(prefill).not.toHaveProperty("frames");
});

const grokMediaCandidates = [...grokFrameCandidates, grokReferenceCandidate];
test.each([
	["Wan 2.6", [wan26FrameCandidate], "first-frame-to-video"],
	["Hailuo", hailuoFrameCandidates, "first-and-last-frame-to-video"],
	["Kling v3 Omni", klingOmniFrameCandidates, "first-and-last-frame-to-video"],
	["Kling 4.0 Flash", [klingFlashFrameCandidate], "first-frame-to-video"],
	["Kling 4.0 references", kling4ReferenceCandidates, "image-reference-to-video"],
	["Grok frames", grokMediaCandidates, "first-and-last-frame-to-video"],
	["Grok references", grokMediaCandidates, "image-reference-to-video"],
] as const)(
	"withdrawn %s evidence holds only the affected operation in Studio and Run again",
	async (_, candidates, operation) => {
		const affected = candidates.find(({ key }) => key.operation === operation);
		if (!affected) throw Error("Missing operation");
		const note = "framingNote" in affected ? affected.framingNote : affected.countNote;
		const previous = note.page;
		try {
			Object.assign(note, { page: "0".repeat(64) });
			const locals = { studio: { cleaning: { read: async () => null } } };
			const url = new URL(`http://localhost/video?model=toapis:${affected.key.model}`);
			const data = await load({ locals, url } as never);
			expect(data).toMatchObject({
				operationHolds: [
					expect.objectContaining({
						model: affected.key.model,
						operations: [affected.key.operation],
					}),
				],
			});
			for (const { key } of candidates) {
				const restored = videoPrefill(
					{
						v: 1,
						provider: "toapis",
						model: key.model,
						operation: key.operation,
						options: {},
						text: {},
					},
					"Pier",
				);
				if (key === affected.key) expect(restored).not.toHaveProperty("derived");
				else expect(restored).toHaveProperty("derived", key);
			}
		} finally {
			Object.assign(note, { page: previous });
		}
	},
);
test.each(["kling-v2-6", "kling-v3", "kling-v3-omni"])(
	"withdrawn %s text evidence keeps the starting frame available",
	async (model) => {
		const choice = { provider: "toapis", model } as const;
		const row = toapisVideoQueueRowFor({
			...choice,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (!row) throw Error("Missing Kling text descriptor");
		const { contract } = row;
		try {
			Object.assign(row, { contract: "0".repeat(64) });
			const locals = { studio: { cleaning: { read: async () => null } } };
			const url = new URL(`http://localhost/video?model=toapis:${model}`);
			expect(await load({ locals, url } as never)).toMatchObject({
				initialDerived: { ...choice, operation: "first-frame-to-video" },
				operationHolds: [expect.objectContaining({ ...choice, operations: ["text-to-video"] })],
			});
		} finally {
			Object.assign(row, { contract });
		}
	},
);

test("Run again restores only the scalar search choice on its original eligible text key", () => {
	const key = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw Error("Missing Mini text row");
	const options = {
		resolution: "720p",
		aspect_ratio: "1:1",
		duration: 5,
		generate_audio: true,
		tools: "web_search",
	};
	const { draft } = fieldSnapshot(
		"video",
		key,
		{ prompt: "Wave", tools: [{ type: "web_search" }] },
		options,
		row.fields,
	);
	expect(draft.options).toEqual(options);
	expect(videoPrefill(draft, "Wave")).toMatchObject({ derived: key, options, message: "" });
	const { tools, ...ordinary } = options;
	const omitted = videoPrefill({ ...draft, options: ordinary }, "Wave");
	expect(omitted).not.toHaveProperty("options.tools");
	for (const invalid of [
		{ ...draft, operation: "first-frame-to-video" },
		{ ...draft, options: { ...options, tools: "other" } },
	]) {
		const restored = videoPrefill(invalid, "Wave");
		expect(restored).not.toHaveProperty("options.tools");
		expect(restored.message).toContain("Some options changed back to their defaults.");
	}
});
