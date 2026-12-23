import { expect, test } from "bun:test";
import { klingReferenceKey } from "../../../shared/video-studio/kling-references";
import { contractSources, validFilePositions } from "../../db/file-positions";
import { historicalSeedanceIssuers } from "../../providers/poyo/text-frame-calibrations";
import {
	contractFrameAllowance,
	contractFrames,
	contractMediaCounts,
	contractReader,
	contractRecovery,
	contractReferenceMedia,
	contractReferences,
	contractSetSave,
	contractShared,
	imageJobContract,
	orderedSetFor,
	toapisVideoJobContract,
	videoJobContract,
} from "./contract";

const key = (operation: string) => ({
	provider: "poyo",
	model: "fixture-model",
	route: "POST /api/generate/submit",
	operation,
});

test("ToAPIs Muse Image 2 requires its own stored response model", () => {
	const job = { model: "muse-image-2", operation: "text-to-image" };
	const contract = imageJobContract(
		{ ...job, provider: "toapis", route: "POST /v1/images/generations" },
		"a".repeat(64),
		undefined,
	);
	const stored = JSON.parse(contract);
	expect(stored.result.responseModel).toBe(job.model);
	expect(contractReader(contract, "image", "toapis", job)).toBe("current");
	expect(contractReader(null, "image", "toapis", job)).toBe("held");
	expect(contractReader(contract, "image", "toapis", { ...job, model: "muse-image" })).toBe("held");
	stored.result.responseModel = "none";
	expect(contractReader(JSON.stringify(stored), "image", "toapis", job)).toBe("held");
});

test("Only a matching Muse Image 2 edit can claim or recover twenty ordinary positions", () => {
	const key = {
		provider: "toapis",
		model: "muse-image-2",
		route: "POST /v1/images/generations",
		operation: "reference-image-edit",
	} as const;
	const contract = imageJobContract(key, "a".repeat(64), undefined, undefined, 1, 20);
	const stored = JSON.parse(contract);
	const job = { ...key, contract, file_references: 20 };
	expect(validFilePositions(job, 20, 20)).toBe(true);
	expect(validFilePositions(job, 20, 1)).toBe(true);
	expect(validFilePositions({ ...job, provider: "poyo" }, 20, 1)).toBe(false);
	expect(validFilePositions({ ...job, model: "minimax-h3-image" }, 20, 1)).toBe(false);
	expect(validFilePositions(job, 19, 1)).toBe(false);
	expect(contractReader(contract, "image", "toapis", job)).toBe("current");
	for (const change of [
		{ operationKey: { ...key, route: "POST /other" } },
		{ references: 21 },
		{ references: 19 },
		{ references: undefined },
		{ sources: { references: 19, guides: 1 } },
	]) {
		const altered = JSON.stringify({ ...stored, ...change });
		expect(validFilePositions({ ...job, contract: altered }, 20, 1)).toBe(false);
		expect(contractReader(altered, "image", "toapis", job)).toBe("held");
	}
	const original = JSON.stringify({ ...stored, references: undefined });
	expect(contractReader(original, "image", "toapis", { ...job, file_references: 10 })).toBe(
		"current",
	);
});

test("contractReader reads image and video contracts separately and holds any other version", () => {
	const image = imageJobContract(key("text-to-image"), "a".repeat(64), "png");
	const video = videoJobContract(key("text-to-video"), "b".repeat(64));
	expect(JSON.parse(video)).toMatchObject({
		v: 1,
		adapter: "poyo-video-v1",
		rowDigest: "b".repeat(64),
		statusRoute: "GET /api/generate/status/{task_id}",
	});
	expect(contractReader(image, "image")).toBe("current");
	expect(contractReader(video, "video")).toBe("current");
	// An unregistered provider has no adapter, even for an old job without a contract.
	expect(contractReader(image, "image", "other")).toBe("held");
	expect(contractReader(video, "video", "other")).toBe("held");
	expect(contractReader(null, "image", "other")).toBe("held");
	// An adapter is read only by its own media.
	expect(contractReader(image, "video")).toBe("held");
	expect(contractReader(video, "image")).toBe("held");
	// NULL keeps the shipped paths, H3 Max's included.
	expect(contractReader(null, "image")).toBe("shipped");
	expect(contractReader(null, "video")).toBe("shipped");
	for (const unknown of [
		JSON.stringify({ v: 2, adapter: "poyo-video-v1" }),
		JSON.stringify({ v: 1, adapter: "poyo-video-v2" }),
		"not json",
	])
		expect(contractReader(unknown, "video")).toBe("held");
});

test("Kling references require a contract and retain count-only claims across re-pins", () => {
	const read = (contract: string | null) =>
		contractReader(contract, "video", "poyo", klingReferenceKey);
	const legacy = videoJobContract(klingReferenceKey, "b".repeat(64), { references: 10 });
	expect(read(legacy)).toBe("current");
	expect(read(JSON.stringify({ ...JSON.parse(legacy), revision: "f".repeat(40) }))).toBe("current");
	expect(
		contractReader(null, "video", "poyo", { ...klingReferenceKey, operation: "text-to-video" }),
	).toBe("shipped");
	expect(read(null)).toBe("held");
});

test("an edit with a second-role input stores its role counts last; contractSources reads them defensively", () => {
	const plain = imageJobContract(key("reference-image-edit"), "c".repeat(64), "png");
	const guided = imageJobContract(key("reference-image-edit"), "c".repeat(64), "png", {
		references: 1,
		guides: 0,
	});
	// Without sources the contract is byte-identical to today's; with them they come last.
	expect(guided).toBe(`${plain.slice(0, -1)},"sources":{"references":1,"guides":0}}`);
	expect(contractSources(guided, 1)).toEqual({ references: 1, guides: 0 });
	const four = imageJobContract(key("reference-image-edit"), "c".repeat(64), "png", {
		references: 1,
		guides: 4,
	});
	expect(contractSources(four, 5)).toEqual({ references: 1, guides: 4 });
	const withSources = (sources: unknown) => JSON.stringify({ ...JSON.parse(plain), sources });
	for (const [contract, total] of [
		[null, 1],
		["not json", 1],
		["null", 1],
		[plain, 1],
		[withSources("1,0"), 1],
		[withSources([1, 0]), 1],
		[withSources({ references: 1.5, guides: 0 }), 1],
		[withSources({ references: 1, guides: -1 }), 0],
		[withSources({ references: "1", guides: 0 }), 1],
		[withSources({ references: 0, guides: 1 }), 1],
		[withSources({ references: 1, guides: 5 }), 6],
		[four, 4],
		[four, 6],
	] as const)
		expect([contract, total, contractSources(contract, total)]).toEqual([
			contract,
			total,
			undefined,
		]);
});

test("a local-frame contract stores its share map last, and only when a file fills more than one frame (G8c)", () => {
	const key = {
		provider: "poyo",
		model: "h3-max",
		route: "POST /api/generate/submit",
		operation: "first-and-last-frame-to-video",
	};
	const shared = JSON.parse(
		videoJobContract(key, "d".repeat(64), { frames: ["start", "end"], shared: { "2": 1 } }),
	);
	expect(Object.keys(shared).at(-1)).toBe("shared");
	expect(shared.shared).toEqual({ "2": 1 });
	expect(
		JSON.parse(videoJobContract(key, "d".repeat(64), { frames: ["start", "end"], shared: {} })),
	).not.toHaveProperty("shared");
	expect(
		contractShared(
			videoJobContract(key, "d".repeat(64), { frames: ["start", "end"], shared: { "2": 1 } }),
		),
	).toEqual({ "2": 1 });
	for (const malformed of [
		null,
		"{",
		JSON.stringify({ shared: [] }),
		JSON.stringify({ shared: { 2: 0 } }),
	])
		expect(contractShared(malformed)).toBeUndefined();
});

test("a ToAPIs video contract reads only its exact stored operation and adapter", () => {
	const operationKey = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const digest = "f".repeat(64);
	const revision = "reviewed-video-revision";
	const contract = toapisVideoJobContract(operationKey, digest, revision);
	const stored = {
		v: 1,
		operationKey,
		revision,
		rowDigest: digest,
		adapter: "toapis-video-v1",
		statusRoute: "GET /v1/videos/generations/{task_id}",
		result: { envelope: "toapis-video-v1", responseModel: operationKey.model },
		formats: { sent: null, expected: "video/mp4" },
	};
	expect(JSON.parse(contract)).toEqual(stored);
	expect(contractReader(contract, "video", "toapis", operationKey)).toBe("current");
	expect(contractReader(contract, "video", "poyo", operationKey)).toBe("held");
	expect(contractReader(contract, "image", "toapis", operationKey)).toBe("held");
	expect(
		contractReader(contract, "video", "toapis", { ...operationKey, model: "seedance-2-5" }),
	).toBe("held");
	expect(
		contractReader(contract, "video", "toapis", { ...operationKey, operation: "video-edit" }),
	).toBe("held");
	for (const change of [
		{ v: 2 },
		{ adapter: "poyo-video-v1" },
		{ revision: "" },
		{ rowDigest: "bad-digest" },
		{ statusRoute: "GET /v1/images/generations/{task_id}" },
		{ operationKey: { ...operationKey, route: "POST /v1/images/generations" } },
		{ operationKey: { ...operationKey, provider: "poyo" } },
		{ result: { ...stored.result, responseModel: "seedance-2-5" } },
		{ result: { ...stored.result, envelope: "poyo-video-v1" } },
	]) {
		expect(
			contractReader(JSON.stringify({ ...stored, ...change }), "video", "toapis", operationKey),
		).toBe("held");
	}
});

test.each([
	["first-frame-to-video", ["start"]],
	["first-and-last-frame-to-video", ["start", "end"]],
] as const)("a ToAPIs %s contract retains only its ordered frame roles", (operation, roles) => {
	const key = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation,
	} as const;
	const contract = toapisVideoJobContract(key, "a".repeat(64), "reviewed-video-revision");
	expect(contractFrames(contract)).toEqual([...roles]);
	expect(contractReader(contract, "video", "toapis", key)).toBe("current");
	const stored = JSON.parse(contract);
	for (const frames of [
		undefined,
		[],
		["end", "start"],
		["start", "start"],
		["https://example.com"],
	])
		expect(contractReader(JSON.stringify({ ...stored, frames }), "video", "toapis", key)).toBe(
			"held",
		);
});

test("stores and validates ToAPIs reference slot count in video contracts", () => {
	const key = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "video-reference-to-video",
	} as const;
	const read = (contract: string) =>
		contractReader(contract, "video", "toapis", { model: key.model, operation: key.operation });
	for (const count of [1, 2, 3]) {
		const contract = toapisVideoJobContract(key, "a".repeat(64), "rev", undefined, {
			references: count,
		});
		expect(contractReferences(contract)).toBe(count);
		expect(read(contract)).toBe("current");
	}
	const contract = toapisVideoJobContract(key, "a".repeat(64), "rev", undefined, {
		references: 1,
	});
	for (const references of [undefined, 0, 4, 2.5, "2", ["https://private.example.com/a"]]) {
		const invalid = JSON.stringify({ ...JSON.parse(contract), references });
		expect(read(invalid)).toBe("held");
		expect(contractReferences(invalid)).toBeUndefined();
	}
	// Per-medium counts belong to the image-and-audio key alone.
	expect(
		read(JSON.stringify({ ...JSON.parse(contract), mediaCounts: { image: 1, audio: 1 } })),
	).toBe("held");
});

test("stores and validates Mini's image-and-audio counts in its video contract", () => {
	const key = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "multimodal-reference-to-video",
	} as const;
	const read = (contract: string) =>
		contractReader(contract, "video", "toapis", { model: key.model, operation: key.operation });
	const contract = toapisVideoJobContract(key, "a".repeat(64), "rev", undefined, {
		mediaCounts: { image: 1, audio: 1 },
	});
	expect(JSON.parse(contract)).toMatchObject({ v: 1, mediaCounts: { image: 1, audio: 1 } });
	expect(JSON.parse(contract)).not.toHaveProperty("references");
	expect(read(contract)).toBe("current");
	expect(contractMediaCounts(contract)).toEqual({ image: 1, audio: 1 });
	const full = toapisVideoJobContract(key, "a".repeat(64), "rev", undefined, {
		mediaCounts: { image: 9, audio: 3 },
	});
	expect(read(full)).toBe("current");
	expect(contractMediaCounts(full)).toEqual({ image: 9, audio: 3 });
	expect(contractReferences(contract)).toBeUndefined();
	for (const change of [
		{ mediaCounts: undefined },
		{ mediaCounts: { image: 1 } },
		{ mediaCounts: { image: 10, audio: 1 } },
		{ mediaCounts: { image: 0, audio: 1 } },
		{ mediaCounts: { image: 1.5, audio: 1 } },
		{ mediaCounts: { image: 1, audio: 0 } },
		{ mediaCounts: { image: 1, audio: 1.5 } },
		{ mediaCounts: { image: 1, audio: 4 } },
		{ v: 2 },
		{ frames: ["start"] },
		{ referenceAudio: true },
		{ mediaCounts: { image: 1, audio: 1, video: 1 } },
		{ mediaCounts: { image: 1, audio: 1 }, references: 2 },
	]) {
		const invalid = JSON.stringify({ ...JSON.parse(contract), ...change });
		expect(read(invalid)).toBe("held");
		expect(contractMediaCounts(invalid)).toBeUndefined();
	}
	// Counts on another key are not image-and-audio counts.
	const other = JSON.stringify({
		...JSON.parse(contract),
		operationKey: { ...key, operation: "image-reference-to-video" },
	});
	expect(contractMediaCounts(other)).toBeUndefined();
});

test("stores the H3 Max widescreen allowance only when requested", () => {
	const plain = videoJobContract(key("text-to-video"), "b".repeat(64));
	const wide = videoJobContract(key("text-to-video"), null, {
		frameAllowance: "h3-max-1080p-21x9-v1",
	});
	expect(JSON.parse(plain).frameAllowance).toBeUndefined();
	expect(JSON.parse(wide).frameAllowance).toBe("h3-max-1080p-21x9-v1");
});

test("Seedance Save uses historical issuance digests and keeps the orientations distinct", () => {
	const operationKey = { ...key("text-to-video"), model: "seedance-2" };
	const current = "a".repeat(64);
	const later = "b".repeat(64);
	const pending = "c".repeat(64);
	for (const frameAllowance of ["seedance-2-1080p-4x3-v1", "seedance-2-1080p-3x4-v1"] as const) {
		const job = {
			provider: "poyo",
			model: "seedance-2",
			operation: "text-to-video",
			save_seconds: 15,
			contract: videoJobContract(operationKey, current, { frameAllowance }),
		};
		expect(contractFrameAllowance(job, historicalSeedanceIssuers([current]))).toBe(frameAllowance);
		expect(contractFrameAllowance(job, historicalSeedanceIssuers([current, later]))).toBe(
			frameAllowance,
		);
		expect(contractFrameAllowance(job, historicalSeedanceIssuers([later]))).toBeUndefined();
		for (const change of [
			{ rowDigest: null },
			{ rowDigest: pending },
			{ v: 2 },
			{ adapter: "toapis-video-v1" },
			{ frameAllowance: "h3-max-1080p-21x9-v1" },
			{ operationKey: { ...operationKey, route: "POST /v1/videos/generations" } },
			{ operationKey: { ...operationKey, operation: "first-frame-to-video" } },
			{ operationKey: { ...operationKey, operation: "first-and-last-frame-to-video" } },
			{ operationKey: { ...operationKey, operation: "reference-to-video" } },
			{ operationKey: { ...operationKey, model: "seedance-2.5" } },
		]) {
			expect(
				contractFrameAllowance(
					{ ...job, contract: JSON.stringify({ ...JSON.parse(job.contract), ...change }) },
					historicalSeedanceIssuers([current, later]),
				),
			).toBeUndefined();
		}
		expect(
			contractFrameAllowance({ ...job, model: "h3-max" }, historicalSeedanceIssuers([current])),
		).toBeUndefined();
		expect(
			contractFrameAllowance({ ...job, save_seconds: 16 }, historicalSeedanceIssuers([current])),
		).toBeUndefined();
	}
});

test("an Images admission stores the single-image contract at N = 1 and a v2 set contract from N = 2", () => {
	const route = "POST /api/generate/submit";
	const ideogram = { provider: "poyo", model: "ideogram-v4.6", route, operation: "text-to-image" };
	const job = { model: ideogram.model, operation: ideogram.operation };
	const digest = "a".repeat(64);
	const one = imageJobContract(ideogram, digest, undefined, undefined, 1);
	expect(JSON.parse(one)).not.toHaveProperty("save");
	expect(contractReader(one, "image", "poyo", job)).toBe("current");
	expect(contractSetSave(one)).toBeNull();
	const save = {
		version: 2,
		kind: "ordered-image-set",
		count: 3,
		mimes: ["image/png", "image/jpeg", "image/webp"],
		profile: "standard",
	} as const;
	const three = imageJobContract(ideogram, digest, undefined, undefined, 3);
	expect(JSON.parse(three).save).toEqual(save);
	expect(contractSetSave(three)).toEqual(save);
	expect(contractReader(three, "image", "poyo", job)).toBe("current");
	const edit = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		route,
		operation: "reference-image-edit",
	};
	const eight = imageJobContract(edit, digest, undefined, { references: 1, guides: 2 }, 8);
	expect(JSON.parse(eight)).toMatchObject({
		sources: { references: 1, guides: 2 },
		save: { ...save, count: 8 },
	});
	expect(
		contractReader(eight, "image", "poyo", { model: edit.model, operation: edit.operation }),
	).toBe("current");
	// A stored count, type list or profile this operation does not save under is held.
	const parsed = JSON.parse(three);
	for (const changed of [
		{ ...save, count: 9 },
		{ ...save, count: 1 },
		{ ...save, mimes: ["image/png"] },
		{ ...save, profile: "8k" },
	])
		expect(contractReader(JSON.stringify({ ...parsed, save: changed }), "image", "poyo", job)).toBe(
			"held",
		);
	// So is a set contract on an operation without Images.
	const other = { ...job, model: "fixture-model" };
	expect(
		contractReader(
			JSON.stringify({ ...parsed, operationKey: { ...ideogram, model: "fixture-model" } }),
			"image",
			"poyo",
			other,
		),
	).toBe("held");
	// Queue never builds a count an operation does not offer.
	expect(() => imageJobContract(key("text-to-image"), digest, undefined, undefined, 2)).toThrow();
	expect(() => imageJobContract(ideogram, digest, undefined, undefined, 9)).toThrow();
	// Nor a fraction of an image.
	expect(orderedSetFor(ideogram, 2.5)).toBeNull();
	expect(() => imageJobContract(ideogram, digest, undefined, undefined, 2.5)).toThrow();
});

test("the Kling series stores N PNGs on the 8K profile from 2 to 10, and a pair claimed before S9 still saves", () => {
	const series = {
		provider: "poyo",
		model: "kling-4.0-image",
		route: "POST /api/generate/submit",
		operation: "sequential-image-set",
	};
	const job = { model: series.model, operation: series.operation };
	const digest = "b".repeat(64);
	const png8k = (count: number) => ({
		version: 2,
		kind: "ordered-image-set",
		count,
		mimes: ["image/png"],
		profile: "8k",
	});
	for (const count of [2, 10]) {
		const stored = imageJobContract(series, digest, undefined, undefined, count);
		expect(JSON.parse(stored).save).toEqual(png8k(count));
		expect(contractReader(stored, "image", "poyo", job)).toBe("current");
	}
	// The series always asks for a set: one image or eleven is never built.
	for (const count of [1, 11]) expect(orderedSetFor(series, count)).toBeNull();
	expect(() => imageJobContract(series, digest, undefined, undefined, 11)).toThrow();
	const parsed = JSON.parse(imageJobContract(series, digest, undefined, undefined, 2));
	const pair = { ...png8k(2), profile: "standard" };
	expect(contractReader(JSON.stringify({ ...parsed, save: pair }), "image", "poyo", job)).toBe(
		"current",
	);
	const sources = { references: 1, elementViews: [2, 3] };
	for (const count of [1, 11])
		expect(() => imageJobContract(series, digest, undefined, sources, count, 6)).toThrow();
	expect(() => imageJobContract(series, digest, "jpeg", sources, 2, 6)).toThrow();
	const grouped = JSON.parse(imageJobContract(series, digest, undefined, sources, 2, 6));
	const read = (patch: object, file_references: number | null = null) =>
		contractReader(JSON.stringify({ ...grouped, ...patch }), "image", "poyo", {
			...job,
			file_references,
		});
	expect(read({})).toBe("current");
	expect(read({}, 6)).toBe("current");
	expect(read({}, 5)).toBe("held");
	for (const save of [
		undefined,
		null,
		pair,
		{ ...png8k(2), version: 1 },
		png8k(11),
		{ ...png8k(2), mimes: ["image/jpeg"] },
	])
		expect(read({ save })).toBe("held");
	for (const patch of [
		{ sources: undefined },
		{ formats: { sent: "jpeg", expected: "image/jpeg" } },
		{ references: 7 },
		{ operationKey: { ...series, route: "other" } },
		{ operationKey: { ...series, operation: "reference-image-edit" } },
	])
		expect(read(patch)).toBe("held");
	// Any other standard-profile series, or another type, is held.
	for (const changed of [
		{ ...pair, count: 3 },
		{ ...png8k(2), mimes: ["image/png", "image/jpeg", "image/webp"] },
	])
		expect(contractReader(JSON.stringify({ ...parsed, save: changed }), "image", "poyo", job)).toBe(
			"held",
		);
});

test("an uncorrelated ToAPIs video contract stores its submit objects and checked container (G11a decision 2)", () => {
	const operationKey = {
		provider: "toapis",
		model: "wan3.0-video",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const contract = toapisVideoJobContract(operationKey, "f".repeat(64), "revision", undefined, {
		uncorrelated: true,
		submitObjects: ["video", "generation.task"],
		containerChecked: true,
	});
	expect(JSON.parse(contract)).toMatchObject({
		recovery: "uncorrelated",
		submitObjects: ["video", "generation.task"],
		container: "checked",
	});
	expect(contractReader(contract, "video", "toapis", operationKey)).toBe("current");
	expect(contractRecovery(contract)).toEqual({ mode: "uncorrelated", containerChecked: true });
	// A business-ID contract recovers by its business ID.
	const correlated = toapisVideoJobContract(operationKey, "f".repeat(64), "revision");
	expect(contractRecovery(correlated)).toEqual({ mode: "business-id", containerChecked: false });
	expect(contractRecovery(null)).toBeNull();
	expect(contractRecovery("{")).toBeNull();
	// An unknown recovery, object or container holds the job.
	const stored = JSON.parse(contract);
	for (const change of [
		{ recovery: "lookup" },
		{ submitObjects: [] },
		{ submitObjects: ["video", "video"] },
		{ submitObjects: ["task"] },
		{ submitObjects: undefined },
		{ container: "assumed" },
	]) {
		const edited = JSON.stringify({ ...stored, ...change });
		expect(contractReader(edited, "video", "toapis", operationKey)).toBe("held");
		expect(contractRecovery(edited)).toBeNull();
	}
});

test("each image contract stores the revision of its provider's rows regardless of file encoding", () => {
	// The revisions a stored image contract carries, as `main` (13e6343) wrote them before the
	// browser projections became column arrays. Poyo.ai's is the pinned catalog commit; ToAPIs'
	// hashes its rows in the object-row encoding of that commit, so a later encoding of the file
	// cannot move it. A change to the rows themselves does, on purpose: T3 adds the three Seedream
	// sequential set rows (4e95460a… on 13e6343 and 3ff13ec), and one output by default offers
	// Kling Image 4.0's Images. Nano Banana 3 adds four ordinary rows, including optional person
	// generation on both Official rows. Standard Nano Banana 3 and GPT-Image 2.6 Flare and
	// Sunburst edits now preselect Auto size. Both Nano page re-pins move their text and edit bindings.
	// Qwen text and edit both offer negative prompt. Poyo.ai's revision moves with each re-pin.
	// The December 12 Official re-pin holds its edit and rebinds its text row.
	// Seedream adds Standard optimization, two Pro Global rows and three Lite rows.
	// The API host switch holds Official text because its guide still lists the former origin.
	// Muse Image adds text and edit rows. Gemini Official adds optional sampling to six rows.
	// Nano Banana 3 Standard adds a format choice to text and ordinary edits.
	// Seedream 4.0, 4.5 and 5.0 Lite leave Queue and the three 5.0 rows bind the updated guide.
	// Muse Image 2 offers Auto and exact sizes on both rows and 20 references on edits.
	// Claimed jobs replay from their stored contracts regardless of the current revision.
	const revision = (provider: "poyo" | "toapis", route: string) =>
		JSON.parse(
			imageJobContract(
				{ provider, model: "fixture-model", route, operation: "text-to-image" },
				"a".repeat(64),
				"png",
			),
		).revision;
	expect(revision("poyo", "POST /api/generate/submit")).toBe(
		"51e1b3557cb54ff486c8781af96f687e151aa3b3",
	);
	expect(revision("toapis", "POST /v1/images/generations")).toBe(
		"3c36da29ea5096f8c4478648d028a14f38d7fe73a8050a3afe86d02d957bf4f8",
	);
	expect(JSON.parse(videoJobContract(key("text-to-video"), null)).revision).toBe(
		"51e1b3557cb54ff486c8781af96f687e151aa3b3",
	);
});

test("a business-ID ToAPIs video contract may rest its container on a paid check too (rule 3)", () => {
	const operationKey = {
		provider: "toapis",
		model: "MiniMax-H3-Lite",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const contract = toapisVideoJobContract(operationKey, "f".repeat(64), "revision", undefined, {
		containerChecked: true,
	});
	expect(JSON.parse(contract)).toMatchObject({ container: "checked" });
	expect(JSON.parse(contract)).not.toHaveProperty("recovery");
	expect(contractReader(contract, "video", "toapis", operationKey)).toBe("current");
	// It keeps business-ID recovery, and its reads still hold a non-MP4 format.
	expect(contractRecovery(contract)).toEqual({ mode: "business-id", containerChecked: true });
	const uncorrelated = toapisVideoJobContract(operationKey, "f".repeat(64), "revision", undefined, {
		uncorrelated: true,
		submitObjects: ["generation.task"],
		containerChecked: true,
	});
	expect(contractRecovery(uncorrelated)).toEqual({ mode: "uncorrelated", containerChecked: true });
	expect(
		contractRecovery(JSON.stringify({ ...JSON.parse(contract), container: "assumed" })),
	).toBeNull();
});

test("a business-ID ToAPIs video contract stores its accepted submit objects apart from its recovery", () => {
	const operationKey = {
		provider: "toapis",
		model: "kling-v3",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const contract = toapisVideoJobContract(operationKey, "f".repeat(64), "revision", undefined, {
		submitObjects: ["video"],
		containerChecked: true,
	});
	expect(JSON.parse(contract)).toMatchObject({ submitObjects: ["video"], container: "checked" });
	expect(JSON.parse(contract)).not.toHaveProperty("recovery");
	expect(contractReader(contract, "video", "toapis", operationKey)).toBe("current");
	expect(contractRecovery(contract)).toEqual({ mode: "business-id", containerChecked: true });
	// A business-ID contract without submit objects stays valid, as every earlier one is.
	const bare = toapisVideoJobContract(operationKey, "f".repeat(64), "revision");
	expect(JSON.parse(bare)).not.toHaveProperty("submitObjects");
	expect(contractRecovery(bare)).toEqual({ mode: "business-id", containerChecked: false });
	// Unknown submit objects hold the job whatever its recovery.
	const stored = JSON.parse(contract);
	for (const submitObjects of [[], ["video", "video"], ["task"], "video"]) {
		const edited = JSON.stringify({ ...stored, submitObjects });
		expect(contractReader(edited, "video", "toapis", operationKey)).toBe("held");
		expect(contractRecovery(edited)).toBeNull();
	}
});

test("HappyWan Standard references cannot fall back to a shipped contract", () => {
	const standard = { ...key("reference-to-video"), model: "happywan" };
	expect(contractReader(null, "video", "poyo", standard)).toBe("held");
	expect(contractReferenceMedia(null, standard)).toBeUndefined();
});

test("Only the pre-audio HappyWan Standard row can omit the role flag", () => {
	const standard = { ...key("reference-to-video"), model: "happywan" };
	const stored = JSON.parse(videoJobContract(standard, "a".repeat(64), { references: 10 }));
	const read = (contract: string) => contractReader(contract, "video", "poyo", standard);
	const legacy = "c602b4cf8aa58ab1257b406736c6687ebcd609edf3e7f9b9c992593b7b6abc31";
	for (const flags of [
		{ rowDigest: legacy, references: 1 },
		{ rowDigest: legacy },
		{ referenceAudio: false },
		{ referenceAudio: true, references: 50 },
	]) {
		const contract = JSON.stringify({ ...stored, ...flags });
		expect(read(contract)).toBe("current");
		expect(contractReferenceMedia(contract, standard)).toEqual({
			references: flags.references ?? 10,
			referenceAudio: flags.referenceAudio ?? false,
		});
	}
	for (const change of [
		{ references: 1, referenceAudio: undefined },
		{ references: 10, referenceAudio: undefined },
		{ rowDigest: legacy, references: 11, referenceAudio: undefined },
		{ rowDigest: legacy },
		{ statusRoute: null },
		{ result: null },
		{ result: { ...stored.result, envelope: "other" } },
		{ result: { ...stored.result, responseModel: "other" } },
		{ revision: "invalid" },
		{ frameAllowance: "other" },
		{ frameCell: {} },
		{ rowDigest: null },
		{ rowDigest: undefined },
		{ rowDigest: "invalid" },
		{ references: 51 },
		{ references: 0 },
		{ references: 2.5 },
		{ referenceAudio: "true" },
		{ referenceAudio: null },
		{ subjectViews: [2] },
		{ frames: ["start"] },
		{ referenceVideo: true },
		{ mediaCounts: { audio: 1 } },
		...[
			{ provider: "toapis" },
			{ model: "happywan-prime" },
			{ operation: "first-frame-to-video" },
			{ route: "POST /elsewhere" },
		].map((value) => ({ operationKey: { ...standard, ...value } })),
	]) {
		const contract = JSON.stringify({ ...stored, referenceAudio: true, ...change });
		expect(read(contract)).toBe("held");
		expect(contractReferenceMedia(contract, standard)).toBeUndefined();
		expect(contractReferences(contract)).toBeUndefined();
	}
	expect(
		contractFrames(JSON.stringify({ ...stored, frames: ["start"] }), standard),
	).toBeUndefined();
	const mixed = videoJobContract(standard, "b".repeat(64), {
		references: 50,
		referenceAudio: true,
	});
	expect(contractReader(mixed, "video", "poyo", { ...standard, model: "happywan-prime" })).toBe(
		"held",
	);
});

for (const model of ["happywan", "happywan-prime"])
	test(`ToAPIs ${model} requires exact, versioned reference counts`, () => {
		const key = {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "multimodal-reference-to-video",
		} as const;
		const read = (contract: string | null) => contractReader(contract, "video", "toapis", key);
		expect(read(null)).toBe("held");
		for (const image of [1, 11, 50])
			for (const audio of [0, 1] as const) {
				const mediaCounts = { v: 1, image, audio } as const;
				const contract = toapisVideoJobContract(key, "f".repeat(64), "page", "mp4", {
					mediaCounts,
					uncorrelated: true,
					submitObjects: ["generation.task"],
				});
				expect(read(contract)).toBe("current");
				expect(contractReferenceMedia(contract, key)).toEqual({
					references: image,
					referenceAudio: audio === 1,
				});
				expect(contractMediaCounts(contract)).toBeUndefined();
				// Exercise corruptions once per edition on a mixed claim.
				if (image !== 11 || audio !== 1) continue;
				const stored = JSON.parse(contract);
				for (const change of [
					{ mediaCounts: undefined },
					{ mediaCounts: null },
					{ mediaCounts: { image, audio } },
					{ references: image },
					{ frames: ["start"] },
					{ referenceVideo: true },
					{ referenceAudio: false },
					{ shared: {} },
					{ subjectViews: [2] },
					{ operationKey: { ...key, model: "seedance-2-mini" } },
					{ operationKey: { ...key, operation: "text-to-video" } },
					...[
						{ v: 2 },
						{ image: 0 },
						{ image: 51 },
						{ image: 1.5 },
						{ audio: 2 },
						{ audio: false },
						{ audio: -1 },
						{ url: "private" },
					].map((extra) => ({ mediaCounts: { ...mediaCounts, ...extra } })),
				]) {
					const forged = JSON.stringify({ ...stored, ...change });
					expect(read(forged)).toBe("held");
					expect(contractReferenceMedia(forged, key)).toBeUndefined();
				}
			}
	});

const localized = { ...key("localized-mask-image-edit"), model: "ideogram-v4.6-edit" };

test("localized claims keep only the ordered role counts and total across single and set saves", () => {
	for (const [guides, count] of [
		[0, 1],
		[3, 8],
	]) {
		const sources = { references: 1, masks: 1, guides } as const;
		const total = 2 + guides;
		const stored = imageJobContract(localized, "a".repeat(64), undefined, sources, count, total);
		expect(JSON.parse(stored)).toMatchObject({ references: total, sources });
		expect(contractSources(stored, null)).toEqual(sources);
		expect(contractSources(stored, total - 1)).toBeUndefined();
		expect(contractReader(stored, "image", "poyo", localized)).toBe("current");
		expect(
			validFilePositions({ ...localized, provider: "poyo", contract: stored }, total, 1),
		).toBeFalse();
		expect(contractSetSave(stored)?.count).toBe(count === 1 ? undefined : count);
	}
});

test("localized roles cannot be moved to another operation or replaced by another layout", () => {
	const sources = { references: 1, masks: 1, guides: 1 } as const;
	const digest = "a".repeat(64);
	const good = imageJobContract(localized, digest, undefined, sources, 1, 3);
	const read = (contract: string | null) => contractReader(contract, "image", "poyo", localized);
	const corrupt = (change: object) => {
		const contract = JSON.stringify({ ...JSON.parse(good), ...change });
		expect(contractSources(contract, null)).toBeUndefined();
		expect(read(contract)).toBe("held");
	};
	for (const bad of [
		undefined,
		{ references: 1, guides: 2 },
		{ references: 1, elementViews: [2] },
		{ ...sources, masks: 0 },
		{ ...sources, references: 2 },
		{ ...sources, guides: 4 },
		{ ...sources, guides: 0.5 },
		{ ...sources, mask_url: "https://example.org/secret" },
	]) {
		expect(() => imageJobContract(localized, digest, undefined, bad, 1, 3)).toThrow();
		corrupt({ sources: bad });
	}
	for (const change of [
		{ provider: "toapis" },
		{ route: "POST /wrong" },
		{ operation: "reference-image-edit" },
		{ model: "ideogram-v4.5-edit" },
	]) {
		const other = { ...localized, ...change };
		expect(() => imageJobContract(other, digest, undefined, sources, 1, 3)).toThrow();
		corrupt({ operationKey: other });
		if (!("route" in change))
			expect(contractReader(good, "image", other.provider, other)).toBe("held");
	}
	expect(() => imageJobContract(localized, digest, undefined, sources, 1, 2)).toThrow();
	expect(() => imageJobContract(localized, digest, "png", sources, 1, 3)).toThrow();
	corrupt({ references: 6, sources: { ...sources, guides: 4 } });
	corrupt({ references: 3, sources: { references: 2, masks: 0, guides: 1 } });
	corrupt({ references: 2 });
	corrupt({ references: undefined });
	expect(read(null)).toBe("held");
	expect(contractReader(good, "image", "poyo", { ...localized, file_references: 3 })).toBe("held");
	expect(
		contractReader(good, "image", "poyo", {
			...localized,
			file_phase: "waiting",
			file_references: null,
		}),
	).toBe("held");
});
