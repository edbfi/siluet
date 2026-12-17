import { expect, test } from "bun:test";
import { videoQueueRowFor } from "../../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { errorGuide } from "../error-guide";
import { toapisVideoQueueRowFor } from "../video-rows";
import { videoStatusGuide } from "../video-status-guide";

const key = {
	provider: "toapis",
	model: "happyhorse-1.1",
	route: "POST /v1/videos/generations",
	operation: "image-reference-to-video",
} as const;
const first = "https://one.example.org/a?sig=%2b+T#crop";
const last = "https://two.example.org/b?Sig=%2F";
const links = [first, last, first];
const start = { duration: 5, resolution: "1080P", aspect_ratio: "16:9", watermark: false };
const draft = {
	model: key.model,
	operation: key.operation,
	prompt: "Wind",
	options: start,
	references: links,
};

test("HappyHorse image references use the exact action and preserve order and complete signed links", () => {
	const row = toapisVideoQueueRowFor(key);
	const composer = videoQueueRowFor(key);
	if (!row || !composer) throw new Error("Missing HappyHorse reference row");
	expect(createDerivedVideoDraft(composer).options).toEqual(start);
	expect(row.references).toMatchObject({
		wire: "reference_images",
		min: 1,
		max: 9,
		documentedMax: 9,
		localMax: 0,
		httpsOnly: true,
	});
	expect(row.page?.accessed).toBe("2026-12-14");
	expect(row.recovery).toBe("uncorrelated");
	expect(row.submitObjects).toEqual(["video"]);
	expect(row.containerNote?.record).toEqual(
		"a0ee85c6dd0441bd1d06a4f7996aa8ff24bf4fff2731d70ee61d792016320ba6",
	);
	expect(row).toMatchObject({
		countNote: { key, statusGuide: videoStatusGuide.sha256 },
		recoveryNote: { key, statusGuide: videoStatusGuide.sha256 },
		errorGuide: errorGuide.sha256,
	});
	expect(row.recorded?.some((item) => item.wire === "reference_images")).toBeFalse();
	for (const n of [1, 3, 9]) {
		const references = Array.from({ length: n }, (_, i) => links[i % links.length]);
		const checked = validateDerivedVideoDraft(row, {
			...draft,
			references: references.map((url) => ` ${url} `),
		});
		if (!checked.ok) throw new Error("Missing valid draft");
		const body = buildToapisDerivedVideoBody(row, checked.draft);
		expect(estimateDerivedPrice({}, row, body, Date.now())).toMatchObject({
			status: "unknown",
			reason: "unsupported-model",
		});
		expect<Record<string, unknown>>(body).toEqual({
			...start,
			model: key.model,
			prompt: "Wind",
			disable_nsfw: false,
			action: "reference-to-video",
			reference_images: references,
		});
	}
});

for (const operation of ["text-to-video", "image-reference-to-video"] as const) {
	test(`HappyHorse ${operation} pricing accepts zero only on its documented wire`, () => {
		const row = toapisVideoQueueRowFor({ ...key, operation });
		if (!row) throw Error(operation);
		const body = buildToapisDerivedVideoBody(row, {
			...draft,
			operation,
			options: { ...draft.options, seed: 0 },
		});
		const estimate = (change: Record<string, unknown>) =>
			estimateDerivedPrice({}, row, { ...body, ...change }, Date.now());
		expect(estimate({})).toMatchObject({ status: "unknown", reason: "unsupported-model" });
		for (const change of [
			{ seed: 7 },
			{ metadata: { seed: 1 } },
			{ metadata: { seed: 0, extra: true } },
			{ metadata: undefined, seed: 0 },
		])
			expect(estimate(change)).toMatchObject({ reason: "unsupported-input" });
	});
}

test("HappyHorse pricing rejects malformed image references before checking for rates", () => {
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing HappyHorse reference row");
	const body = buildToapisDerivedVideoBody(row, draft);
	for (const change of [
		{ reference_images: [] },
		{ reference_images: Array(10).fill(first) },
		{ image_urls: links },
		{ image_with_roles: links },
		{ reference_images: ["http://example.org/a"] },
		{ metadata: { reference_images: links } },
		{ url: first },
		{ image: first },
		{ video_urls: links },
		{ action: "text-to-video" },
	])
		expect(estimateDerivedPrice({}, row, { ...body, ...change }, Date.now())).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
});

test("HappyHorse reference validation enforces all 18 cells and rejects unrelated wires", () => {
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing HappyHorse reference row");
	for (const resolution of ["720P", "1080P"])
		for (const aspect_ratio of [
			"16:9",
			"9:16",
			"1:1",
			"4:3",
			"3:4",
			"4:5",
			"5:4",
			"9:21",
			"21:9",
		]) {
			const options = { ...start, resolution, aspect_ratio };
			const checked = validateDerivedVideoDraft(row, { ...draft, options });
			expect(checked.ok).toBe(resolution === "720P" || !aspect_ratio.includes("21"));
			if (checked.ok)
				expect<Record<string, unknown>>(buildToapisDerivedVideoBody(row, checked.draft)).toEqual({
					...options,
					model: key.model,
					prompt: draft.prompt,
					action: "reference-to-video",
					reference_images: links,
					disable_nsfw: false,
				});
		}
	expect(row.cells?.offered).toHaveLength(16);
	expect(row.cells?.held).toHaveLength(2);
	for (const { reason } of row.cells?.held ?? []) {
		expect(reason).toContain("edge limit");
		expect(reason).not.toContain("2,520");
	}
	for (const [duration, seed] of [
		[3, 1],
		[15, 2_147_483_647],
	]) {
		const options = { ...start, duration, seed, watermark: true };
		const checked = validateDerivedVideoDraft(row, { ...draft, prompt: " 🍂 ", options });
		if (!checked.ok) throw new Error("Missing boundary draft");
		expect(buildToapisDerivedVideoBody(row, checked.draft)).toMatchObject({
			...options,
			prompt: "🍂",
		});
	}
	const fits =
		first + "é".repeat(Math.floor((2048 - first.length) / 2)) + "a".repeat(first.length % 2);
	expect(validateDerivedVideoDraft(row, { ...draft, references: [fits] }).ok).toBeTrue();
	for (const references of [
		[],
		Array(10).fill(first),
		[`${fits}a`],
		["http://example.org/a"],
		["https://127.0.0.1/a"],
		["https://name@example.org/a"],
		[{ file: "name" }],
	])
		expect(validateDerivedVideoDraft(row, { ...draft, references }).ok).toBeFalse();
	for (const extra of [
		{ duration: 2 },
		{ duration: 16 },
		{ duration: 4.5 },
		{ seconds: 5 },
		{ watermark: 1 },
		{ seed: 2_147_483_648 },
		{ seed: 1.5 },
		{ seed: -1 },
		{ "metadata.seed": 0 },
		{ metadata: { seed: 0 } },
		{ size: "16:9" },
		{ action: "video-edit" },
		{ url: first },
		{ audio_setting: "auto" },
		{ image_urls: links },
		{ reference_images: links },
		{ image_with_roles: links },
		{ metadata: { reference_images: links } },
		{ image: first },
		{ images: links },
		{ input_reference: first },
		{ video_with_roles: links },
		{ audio_with_roles: links },
		{ disable_nsfw: true },
	])
		expect(
			validateDerivedVideoDraft(row, { ...draft, options: { ...start, ...extra } }).ok,
		).toBeFalse();
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "🥕".repeat(5000) }).ok).toBeTrue();
	for (const prompt of ["", "<|x", "|>", "🥕".repeat(5001)])
		expect(validateDerivedVideoDraft(row, { ...draft, prompt }).ok).toBeFalse();
});

test("HappyHorse animates one still with an optional prompt and a separate wire for zero seed", () => {
	const frameKey = { ...key, operation: "first-frame-to-video" } as const;
	const row = toapisVideoQueueRowFor(frameKey);
	if (!row) throw Error("Missing HappyHorse starting frame");
	const initial = createDerivedVideoDraft(row, "   ");
	const base = { duration: 5, resolution: "1080P", watermark: false };
	expect(videoQueueRowFor(frameKey)?.key).toEqual(frameKey);
	expect(initial.options).toEqual(base);
	const resolve = (options: Record<string, unknown>, prompt = "   ", frames = [` ${first} `]) => {
		const result = validateDerivedVideoDraft(row, {
			...initial,
			prompt,
			frames,
			options: { ...base, ...options },
		});
		return result.ok ? buildToapisDerivedVideoBody(row, result.draft) : null;
	};
	const body = {
		...base,
		model: key.model,
		action: "image-to-video",
		image_urls: [first],
		disable_nsfw: false,
	};
	expect(resolve({})).toStrictEqual(body);
	const estimate = (change: Record<string, unknown>) =>
		estimateDerivedPrice({}, row, { ...body, ...change }, Date.now());
	expect(estimate({ metadata: { seed: 0 } })).toMatchObject({
		status: "unknown",
		reason: "unsupported-model",
	});
	for (const change of [
		{ action: "text-to-video" },
		{ image_urls: [first, last] },
		{ seed: 0 },
		{ seed: 7, metadata: { seed: 0 } },
		{ metadata: { seed: 1 } },
		{ aspect_ratio: "16:9" },
	])
		expect(estimate(change)).toMatchObject({ reason: "unsupported-input" });
	expect(resolve({ seed: 0 })).toStrictEqual({ ...body, metadata: { seed: 0 } });
	expect<Record<string, unknown> | null>(resolve({ seed: 2147483647 }, "  Wind  ")).toStrictEqual({
		...body,
		seed: 2147483647,
		prompt: "Wind",
	});
	for (const edit of [
		{ seed: -1 },
		{ seed: 2147483648 },
		{ seed: 0.1 },
		{ "metadata.seed": 0 },
		{ aspect_ratio: "16:9" },
		{ image_urls: [first] },
	])
		expect(resolve(edit)).toBeNull();
	for (const frames of [[], [first, last], [first.replace("https:", "http:")]])
		expect(resolve({}, "", frames)).toBeNull();
});
