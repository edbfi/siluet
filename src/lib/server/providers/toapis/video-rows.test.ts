import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import catalog from "../../../../../docs/media-catalog.v1.json";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { toapisVideoRows } from "../../../shared/media-catalog/toapis-video-rows";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { fitsLabelFrame } from "../../../shared/video-studio/frame-limits";
import { labelFrame } from "../../../shared/video-studio/frames";
import { countNoteProblem } from "./count-notes";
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
				location: "/docs/en/api-reference/videos/seedance-2-ext/generation.md",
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
		correlation: 25,
		"output-count": 14,
		redirected: 1,
		unsupported: 1,
		"exact-global-contract": 4,
		covered: 4,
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

test("offers optional seed and watermark on the exact standard Mini text row", () => {
	for (const { key } of toapisVideoRows.filter(({ key }) => key.model === "seedance-2-mini")) {
		const scalars = toapisVideoQueueRowFor(key)?.fields.filter(
			({ wire }) => wire === "seed" || wire === "watermark",
		);
		expect(scalars).toEqual(
			key.operation === "text-to-video"
				? [
						{ wire: "seed", kind: "integer", optional: true, min: -1, max: 4_294_967_295 },
						{ wire: "watermark", kind: "boolean", optional: true },
					]
				: [],
		);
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
	const page = (model: string) =>
		inventory.text.find((entry) => entry.model === model) as { sha256: string };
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
			expect(row.page).toEqual({ accessed: "2026-12-08", sha256: page(model).sha256 });
			expect(row.basis).toBe(page(model).sha256);
			expect(row.save).toMatchObject({ seconds, basis: "provider" });
			expect(row.fixed).toEqual(fixed);
			expect(row.d4).toEqual({ d4 });
			expect(row.accountRegion).toBe(model === "seedance-2-5-flash" ? true : undefined);
			expect(row.count).toBeNull();
			expect(row.formats).toEqual(["mp4"]);
			expect(row.rateKey).toBe(model);
			expect(row.countNote).toEqual({
				page: page(model).sha256,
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
							"tools",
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

	test("every offered cell's label frame fits Gallery's D6 caps, at the spec's largest frames", () => {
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
				values(model === "seedance-2-5-flash" ? "aspect_ratio" : "size").map((ratio) =>
					labelFrame(tier, ratio),
				),
			);
			expect(frames.every((frame) => frame !== null && fitsLabelFrame(frame))).toBe(true);
			const area = (frame: { width: number; height: number } | null) =>
				frame ? frame.width * frame.height : 0;
			expect(frames.toSorted((a, b) => area(b) - area(a))[0]).toEqual(largest);
		}
	});
});
