import { describe, expect, test } from "bun:test";
import catalog from "../../../../scripts/media-catalog/sources/poyo-0460d4a.json";
import manuals from "../../server/providers/poyo/review-manuals.json";
import { fileByteLimit } from "../image-studio/file-edit";
import { canonicalJson } from "../media-catalog/canonical";
import { videoQueueRows } from "../media-catalog/video-queue";
import { maxLocalImageBytes } from "../media-staging/limits";
import {
	frameCaps,
	frameUploadGuidance,
	frameLimitMessage as message,
	poyoFrameNote,
} from "./poyo-frames";

const ratio = [{ wire: "aspect_ratio" }];

test("the composer's framing note follows whether the row follows its starting frame", () => {
	expect(poyoFrameNote({ following: true, fields: [] })).toBe(
		"Framing follows the starting frame.",
	);
	expect(poyoFrameNote({ following: true, fields: ratio })).toBe(
		"Review states what sets this clip's framing.",
	);
	// An explicit ratio sets the shape even when Review also names the expected dimensions.
	expect(poyoFrameNote({ fields: ratio })).toBe("The chosen ratio sets this clip's shape.");
	const row = (model: string, operation: string) =>
		videoQueueRows.find((entry) => entry.key.model === model && entry.key.operation === operation);
	for (const [model, operation, note] of [
		["seedance-2", "first-and-last-frame-to-video", "The chosen ratio sets this clip's shape."],
		["seedance-2", "first-frame-to-video", "Review states what sets this clip's framing."],
		["gemini-omni-1.1-flash", "first-frame-to-video", "The chosen ratio sets this clip's shape."],
		["h3-max", "first-frame-to-video", "Framing follows the starting frame."],
	] as const)
		expect([model, operation, poyoFrameNote(row(model, operation) ?? { fields: [] })]).toEqual([
			model,
			operation,
			note,
		]);
});

// Each catalog quote a frame cap rests on, with the digest of the input schema it was read from
// (scripts/media-catalog/sources/poyo-0460d4a.json). H3 Max's 30 MB is its rendered docs page,
// read 2026-11-30 and not hash-bound. Veo 3.1 Fast's and Quality's 10 MB ("Maximum file size:
// 10MB.", `e3883fad…`) left with their catalog entries at c7d4ccd, after their retirement.
const capQuotes = [
	[
		"flux-3.1/image-to-video",
		20,
		"96c7b6fef051e05779bb1ff35746d8766cb476256515c459551571aef87f5256",
		"PNG, JPEG, or WebP, up to 20 MB",
	],
	[
		"seedance-2.5-flash",
		30,
		"d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
		"each up to 30 MB",
	],
	[
		"seedance-2",
		30,
		"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
		"each image should be up to 30 MB",
	],
	[
		"seedance-2-fast",
		30,
		"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
		"each image should be up to 30 MB",
	],
] as const;

/** Why a cap's quote no longer holds in the pinned catalog: its schema changed, or the words. */
function capProblem(model: string, sha256: string, quote: string) {
	const entry = catalog.entries.find((candidate) => candidate.model_id === model);
	const schema = entry?.input_schema as { properties?: { image_urls?: { description?: string } } };
	const digest = new Bun.CryptoHasher("sha256").update(canonicalJson(schema)).digest("hex");
	if (digest !== sha256) return `${model}: stale schema`;
	return schema.properties?.image_urls?.description?.includes(quote) ? null : `${model}: quote`;
}

describe("local frame limits (G8c)", () => {
	test("each catalog-quoted cap matches the pinned catalog, and is stale on another digest", () => {
		expect(Object.keys(frameCaps).sort()).toEqual(
			[...capQuotes.map(([model]) => model), "h3-max", "kling-4.5-preview"].sort(),
		);
		for (const [model, cap, sha256, quote] of capQuotes) {
			expect(frameCaps[model]).toBe(cap);
			expect(capProblem(model, sha256, quote)).toBeNull();
			expect(capProblem(model, "0".repeat(64), quote)).toBe(`${model}: stale schema`);
			expect(capProblem(model, sha256, `${quote} (changed)`)).toBe(`${model}: quote`);
		}
		expect(frameCaps["h3-max"]).toBe(30);
	});

	// Poyo.ai manual, image_urls (line 58). The catalog describes order only.
	test("Kling 4.5 distinguishes its 30 MB frame cap from both local limits", () => {
		const model = "kling-4.5-preview";
		expect(manuals[model]).toBe("17a42801d44acb584526605b52dd48cbce9850cab07628479c34647e3a9acab2");
		expect(frameCaps[model]).toBe(30);
		const { note } = frameUploadGuidance(model);
		for (const text of ["16 MiB", "10 MB", "30 MB"]) expect(note).toContain(text);
		const response = frameLimitMessage({ position: 2, size: 10_000_001 }, model);
		for (const text of [
			"ending frame",
			"10,000,001 bytes",
			"16 MiB",
			"10 MB",
			"30 MB",
			"public link",
		])
			expect(response).toContain(text);
		expect(frameLimitMessage({ position: 1 }, model, { links: false })).not.toContain(
			"public link",
		);
	});

	test("Muse distinguishes local files from the guide’s larger public link limit", () => {
		const model = "muse-video-2";
		const { note } = frameUploadGuidance(model);
		for (const text of [
			"16 MiB",
			"10 MB",
			"JPEG, PNG or WebP up to 20 MB for a linked starting frame",
		])
			expect(note).toContain(text);
		const response = frameLimitMessage({ position: 1, size: 10_000_001 }, model);
		expect(response).toContain("10,000,000 bytes (10 MB)");
		expect(response).toContain("20 MB for a linked starting frame");
	});

	test("PixVerse quotes the API's binary cap and pixel limit while keeping the local upload limit", () => {
		const model = "pixverse-v7";
		expect(
			capProblem(
				model,
				"c941754e96372b4907694e4a06960a372617fce91fc0ec87e825696648307a10",
				"up to 20 MiB, up to 10,000 px per side",
			),
		).toBeNull();
		const advice = "20 MiB and 10,000 px per side. Its guide lists 20 MB.";
		expect(frameUploadGuidance(model).note).toContain(advice);
		const response = frameLimitMessage({ position: 1, size: 10_000_001 }, model);
		expect(response).toContain("10,000,000 bytes (10 MB)");
		expect(response).toContain(advice);
	});

	test("every frame slot states Siluet's upload limit, the preparation limit and a larger quoted cap", () => {
		const base =
			"Frames upload to Poyo.ai's file service, up to 10,000,000 bytes (10 MB) each. This is Siluet's upload limit; the service states none for images. Siluet first prepares files up to 16 MiB.";
		expect(frameUploadGuidance("h3-max-turbo").note).toBe(base);
		expect(frameUploadGuidance("veo3.1-lite-official").note).toBe(base);
		expect(frameUploadGuidance("h3-max").note).toBe(
			`${base} H3 Max's page accepts frames up to 30 MB (read 2026-11-30).`,
		);
		for (const [model, cap] of capQuotes)
			expect(frameUploadGuidance(model).note).toBe(
				`${base} Poyo.ai documents frames up to ${cap} MB for this model.`,
			);
	});

	test("the 413 rounds the size up and suggests a link only where the quoted cap exceeds 10 MB", () => {
		const over = {
			error: "limit",
			provider: "poyo",
			limit: 10_000_000,
			size: 10_000_001,
			position: 1,
		};
		const lead =
			"Siluet uploads frames up to 10,000,000 bytes (10 MB) to Poyo.ai's file service; the starting frame is 10,000,001 bytes (10.1 MB).";
		expect(frameLimitMessage(over, "h3-max")).toBe(
			`${lead} Export a smaller image or use a public link. H3 Max's page accepts frames up to 30 MB (read 2026-11-30).`,
		);
		expect(frameLimitMessage({ ...over, position: 2 }, "veo3.1-lite-official")).toBe(
			"Siluet uploads frames up to 10,000,000 bytes (10 MB) to Poyo.ai's file service; the ending frame is 10,000,001 bytes (10.1 MB). Export a smaller image. Poyo.ai states no frame size for this model.",
		);
		expect(frameLimitMessage(over, "h3-max-turbo")).toBe(
			`${lead} Export a smaller image. Poyo.ai states no frame size for this model.`,
		);
		expect(frameLimitMessage(over, "flux-3.1/image-to-video")).toContain(
			"or use a public link. Poyo.ai documents frames up to 20 MB",
		);
		expect(frameLimitMessage(over, "seedance-2")).toContain("or use a public link");
		for (const model of [
			"veo3.1-lite-official",
			"veo3.1-fast-official",
			"veo3.1-quality-official",
			"h3-max-turbo",
		])
			expect(frameLimitMessage(over, model)).not.toContain("link");
		// Under the owner's reversal, H3 Max queues no frame links: its cap stays, the link goes.
		expect(frameLimitMessage(over, "h3-max", { links: false })).toBe(
			`${lead} Export a smaller image. H3 Max's page accepts frames up to 30 MB (read 2026-11-30).`,
		);
		expect(frameLimitMessage({ ...over, size: 10_100_000 }, "h3-max")).toContain("(10.1 MB)");
		expect(frameLimitMessage({ ...over, size: 10_100_001 }, "h3-max")).toContain("(10.2 MB)");
	});
});

test("the stated frame limits are the enforced ones", () => {
	const upload = `${fileByteLimit.poyo.toLocaleString("en-US")} bytes (${fileByteLimit.poyo / 1_000_000} MB)`;
	const preparation = `${maxLocalImageBytes / 1024 ** 2} MiB`;
	expect(frameUploadGuidance("h3-max").note).toContain(`up to ${upload} each`);
	expect(frameUploadGuidance("h3-max").note).toContain(`prepares files up to ${preparation}.`);
	expect(frameLimitMessage({ size: 12_000_000, position: 1 }, "h3-max")).toStartWith(
		`Siluet uploads frames up to ${upload} to Poyo.ai's file service;`,
	);
});

function frameLimitMessage(answer: unknown, model: string, options?: { links: boolean }) {
	return message(answer, frameUploadGuidance(model, options));
}
