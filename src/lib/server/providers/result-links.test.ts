import { expect, test } from "bun:test";
import type { TaskObservation } from "./image-job";
import { type PoyoMedia, readPoyoStatus } from "./poyo/status";
import { observedResultLinks, type ResultLink, resultLinkUrl } from "./result-links";
import { createToapisImage, type ToapisSetResult } from "./toapis/image";
import { createToapisVideo } from "./toapis/video";

const auth = { key: "fixture", origin: "https://api.toapis.com" } as const;
const taskId = "result-task";
const signed = "HTTPS://CDN.Example.org:443/d/%2f+Ab?X=one&X=Two+%2B#Frag%2f";
const backup = "https://alternate.example.org/movie?key=other#signed";
const poyo = (media: PoyoMedia, files: unknown, model?: string, data = {}, body = {}) =>
	readPoyoStatus(
		async () =>
			Response.json({
				code: 200,
				data: { task_id: taskId, status: "finished", credits_amount: 5, files, ...data },
				...body,
			}),
		auth.key,
		taskId,
		media,
		model,
	);
const clip = { file_type: "video", file_url: signed };
const links = (observation: TaskObservation, provider: "poyo" | "toapis", model: string) =>
	observedResultLinks(observation, { provider, model, taskId }) ?? [];
const available = (
	position: number,
	url = signed,
	role: ResultLink["role"] = "primary",
): ResultLink => ({
	position,
	role,
	state: "available",
	url,
});
const unavailable = (
	position: number,
	state: "invalid" | "missing" | "failed" = "invalid",
	role: ResultLink["role"] = "primary",
): ResultLink => ({
	position,
	role,
	state,
});
const still = { file_type: "image", file_url: signed };
const original = { kind: "seedream-original", model: "seedream-5.5" } as const;
const set = { kind: "ordered-image-set", count: 4 } as const;
const layers = {
	kind: "positioned-layers",
	count: 5,
	ocr: false,
	limits: { statusBytes: 262144 },
} as const;
const layer = (z_index: number, file_url = signed) => ({ ...still, file_url, layer: { z_index } });
const toapisImage = (
	data: unknown[],
	set?: ToapisSetResult,
	result = {},
	body = {},
	muse?: "muse-image",
) =>
	createToapisImage(async () =>
		Response.json({
			id: taskId,
			status: "completed",
			object: "generation.task",
			result: { type: "image", data, ...result },
			...body,
		}),
	).status(auth, taskId, set, muse);
const item = { url: signed, fallback_url: backup };
const toapisVideo = (
	data: unknown[],
	body = {},
	mode?: "primary" | "strict-frame" | "allow-fallback" | "retry-missing-primary",
	recovered = false,
) =>
	createToapisVideo(async () =>
		Response.json({
			id: taskId,
			model: "seedance-2-5",
			object: "generation.task",
			status: "completed",
			client_business_id: "request",
			expires_at: 1800000000,
			result: { type: "video", data },
			...body,
		}),
	).status(auth, "request", recovered ? null : taskId, "seedance-2-5", { strictMp4: mode });

test("format refusal leaves the signed Poyo video available to Jobs", async () => {
	const observation = await poyo("video", [{ ...clip, format: "mov" }], "happywan");
	expect(observation).toMatchObject({
		state: "completed",
		unsupportedVideoResult: true,
		billing: { credits: "5" },
	});
	expect(observation).toMatchObject({ resultUrl: null });
	expect(links(observation, "poyo", "happywan")).toEqual([available(1)]);
	expect(JSON.stringify(observation)).not.toContain("Frag%2f");
	expect(Bun.inspect(observation)).not.toContain("Frag%2f");
});

test("Jobs keeps only exact signed values that pass the public destination checks", () => {
	const long = signed.padEnd(8192, "a");
	for (const url of [signed, long, "https://[2606:4700:4700::1111]:8443/file"])
		expect(resultLinkUrl(url)).toBe(url);
	for (const bad of [
		null,
		{},
		3,
		"",
		`${long}a`,
		` ${signed}`,
		`${signed}\t`,
		`${signed}\u0085`,
		`${signed}\u0000`,
		`${signed}\n`,
		`${signed}\uD800`,
		"https://cdn.example.org/\nfile",
		"https://cdn.example.org\\file",
		"https://@cdn.example.org",
		"https://u:p@cdn.example.org",
		"http://cdn.example.org",
		"https:cdn.example.org",
		"https://localhost",
		"https://0x7f000001/",
		"https://10.1.1.1",
		"https://[::1]",
		"https://[::ffff:192.168.0.1]",
		"https://host.local",
		"https://host.invalid",
	])
		expect(resultLinkUrl(bad)).toBeNull();
});

test("Poyo singles apply the operation's own count and media rules", async () => {
	for (const media of ["image", original] as const) {
		expect(links(await poyo(media, [still]), "poyo", original.model)).toEqual([available(1)]);
		expect(links(await poyo(media, [still, still]), "poyo", original.model)).toEqual([]);
	}
	expect(links(await poyo("image", [clip, still]), "poyo", original.model)).toEqual([available(1)]);
	expect(links(await poyo(original, [clip, still]), "poyo", original.model)).toEqual([]);
	for (const files of [
		[clip, null],
		[clip, { ...still, label: "last_frame" }],
		[still],
		[{ ...clip, label: " Last_Frame " }],
		[{ ...clip, role: "reference_video" }],
	]) {
		expect(
			links(await poyo("video", files, "happywan"), "poyo", "happywan").some(
				(v) => v.state === "available",
			),
		).toBe(false);
	}
	expect(links(await poyo("video", [clip]), "poyo", "h3-max")).toEqual([available(1)]);
	const h3 = { kind: "h3-original", model: "h3-max" } as const;
	expect(links(await poyo(h3, [clip]), "poyo", h3.model)).toEqual([available(1)]);
	expect(links(await poyo(h3, [clip, still]), "poyo", h3.model)).toEqual([]);
	expect(links(await poyo(h3, [{ ...clip, task_id: "other" }]), "poyo", h3.model)).toEqual([]);
});

test("an empty completion still identifies the task for expiry, a conflicting envelope does not", async () => {
	const expected = { provider: "toapis", taskId, model: "doubao-seedream-5-5" } as const;
	for (const result of [{ type: "image", data: [] }, null]) {
		const empty = await toapisImage([], undefined, {}, { result });
		expect(observedResultLinks(empty, expected)).toEqual([]);
		const wrong = await toapisImage([], undefined, {}, { result, model: "wrong" });
		expect(observedResultLinks(wrong, expected)).toBeNull();
	}
	const video = { ...expected, model: "seedance-2-5" };
	expect(observedResultLinks(await toapisVideo([]), video)).toEqual([]);
	expect(observedResultLinks(await toapisVideo([], { model_id: "wrong" }), video)).toBeNull();
	for (const conflict of [
		{ model_id: "other", role: "input" },
		{ task_id: "other", file_type: "image" },
		{ client_business_id: "other" },
	]) {
		const observation = await toapisVideo([{ ...item, ...conflict }]);
		expect(observation).toMatchObject({ kind: "paused", reason: "unknown-status" });
		expect(observedResultLinks(observation, video)).toBeNull();
	}
	const unsupported = await toapisImage([{ ...item, model: "wrong" }], undefined, {
		type: "video",
	});
	expect(observedResultLinks(unsupported, expected)).toBeNull();
});

test("model and task identities bind the envelope, file and original observation", async () => {
	const model = "z-image";
	const observation = await poyo("image", [{ ...still, model }]);
	expect(links(observation, "poyo", model)).toEqual([available(1)]);
	expect(links(observation, "toapis", model)).toEqual([]);
	expect(observedResultLinks(observation, { provider: "poyo", taskId: "stale", model })).toBeNull();
	expect(links({ ...observation }, "poyo", model)).toEqual([]);
	for (const mismatch of [{ task_id: "stale" }, { model: "wrong" }, { model_id: null }]) {
		for (const target of [
			await poyo("image", [still], undefined, mismatch),
			await poyo("image", [still], undefined, {}, mismatch),
			await poyo("image", [{ ...still, ...mismatch }]),
			await toapisImage([item], undefined, {}, mismatch),
			await toapisImage([{ ...item, ...mismatch }]),
			await toapisImage([item], undefined, mismatch),
		]) {
			for (const provider of ["poyo", "toapis"] as const)
				expect(links(target, provider, model).some((v) => v.state === "available")).toBe(false);
		}
	}
});

test("Poyo keeps good ordered image siblings independently of the whole-set Save hold", async () => {
	const observation = await poyo(set, [null, still, clip, { ...still, file_url: backup }]);
	expect(observation).toMatchObject({ unsupportedImageSet: true, resultUrl: null });
	expect(links(observation, "poyo", "kling-4.0-image")).toEqual([
		unavailable(1),
		available(2),
		unavailable(3),
		available(4, backup),
	]);
	expect(
		links(
			await poyo(set, [still, { ...still, file_url: "https://127.0.0.1" }]),
			"poyo",
			"kling-4.0-image",
		),
	).toEqual([available(1), unavailable(2), unavailable(3, "missing"), unavailable(4, "missing")]);
	expect(links(await poyo(set, Array(5).fill(still)), "poyo", "kling-4.0-image")).toEqual([]);
});

test("Poyo incomplete layers use z_index even without local geometry", async () => {
	const model = "seedream-5.5-layerize";
	const observation = await poyo(layers, [
		layer(0),
		layer(3, backup),
		layer(1, "http://cdn.example.org"),
		null,
	]);
	expect(observation).toMatchObject({ unsupportedLayers: true, resultUrl: null });
	expect(links(observation, "poyo", model)).toEqual([
		available(1),
		unavailable(2),
		unavailable(3, "missing"),
		available(4, backup),
	]);
	expect(
		links(await poyo(layers, [layer(2), layer(2, backup), layer(4), layer(9)]), "poyo", model),
	).toEqual([
		unavailable(1, "missing"),
		unavailable(2, "missing"),
		unavailable(3),
		unavailable(4, "missing"),
		available(5),
	]);
	expect(
		links(
			await poyo(
				layers,
				Array.from({ length: 6 }, (_, i) => layer(i)),
			),
			"poyo",
			model,
		),
	).toEqual([]);
});

test("ToAPIs only uses the identified image URL including on Muse", async () => {
	const model = "muse-image";
	const muse = (data: unknown[], result = {}, body = {}) =>
		toapisImage(data, undefined, result, { model, ...body }, model);
	expect(links(await muse([item]), "toapis", model)).toEqual([available(1)]);
	for (const bad of [
		await muse([item], { type: undefined }),
		await muse([item], {}, { object: "other" }),
		await toapisImage([item, null]),
		await toapisImage([item], undefined, { type: "video" }),
		await toapisImage([{ ...item, type: "video" }]),
		await toapisImage([{ ...item, role: "reference_image" }]),
		await toapisImage(
			[{ file_url: signed, fallback_url: backup }],
			undefined,
			{},
			{ message: signed, input: { url: signed } },
		),
	])
		expect(links(bad, "toapis", model).some((v) => v.state === "available")).toBe(false);
});

test("ToAPIs indexed sets retain failed and missing positions and exclude ambiguous duplicates", async () => {
	const model = "minimax-h3-image";
	const indexed = (data: unknown[], failed_images: unknown[] = []) =>
		toapisImage(data, { count: 5, indexed: true }, { failed_images });
	const image = (image_index: number, url = signed) => ({ image_index, url });
	expect(
		links(
			await indexed(
				[image(3), image(0, backup), image(2, "https://localhost")],
				[{ image_index: 1, url: signed }],
			),
			"toapis",
			model,
		),
	).toEqual([
		available(1, backup),
		unavailable(2, "failed"),
		unavailable(3),
		available(4),
		unavailable(5, "missing"),
	]);
	const partial = await indexed([image(0), image(3), image(8), null], [{ image_index: 0 }]);
	expect(partial).toMatchObject({ unsupportedImageSet: true });
	expect(links(partial, "toapis", model)).toEqual([
		unavailable(1),
		unavailable(2, "missing"),
		unavailable(3, "missing"),
		available(4),
		unavailable(5, "missing"),
	]);
	expect(links(await indexed([image(0), image(0, backup), image(1)]), "toapis", model)[0]).toEqual(
		unavailable(1),
	);
	expect(
		links(
			await indexed(
				[0, 1, 2, 3, 4].map((i) => image(i)),
				[{ image_index: 0 }],
			),
			"toapis",
			model,
		),
	).toEqual([]);
});

test("ToAPIs ordinary sets preserve delivery order through bad items", async () => {
	const observed = await toapisImage([null, item, { url: backup, task_id: "other" }], {
		count: 4,
		indexed: false,
	});
	expect(observed).toMatchObject({ unsupportedImageSet: true });
	expect(links(observed, "toapis", "doubao-seedream-5-5")).toEqual([
		unavailable(1),
		available(2),
		unavailable(3),
		unavailable(4, "missing"),
	]);
});

test("ToAPIs video links survive recovery and format holds without changing Save or its fallback rules", async () => {
	const observed = await toapisVideo([{ ...item, format: "mov" }], {}, "primary", true);
	expect(observed).toMatchObject({
		state: "completed",
		taskId,
		resultUrl: null,
		fallback: null,
		unsupportedVideoResult: true,
		expiresAt: 1800000000000,
	});
	expect(links(observed, "toapis", "seedance-2-5")).toEqual([
		available(1),
		available(1, backup, "alternate"),
	]);
	expect(JSON.stringify(observed)).not.toContain("signed");
	expect(Bun.inspect(observed)).not.toContain("Frag%2f");
	const primary = await toapisVideo(
		[{ ...item, last_frame_url: "https://cdn.example.net/frame.jpg" }],
		{},
		"primary",
	);
	expect(primary).toMatchObject({ resultUrl: signed, fallback: null });
	expect(links(primary, "toapis", "seedance-2-5")).toEqual([
		available(1),
		available(1, backup, "alternate"),
	]);
	const alt = await toapisVideo([{ fallback_url: backup }], {}, "strict-frame");
	expect(alt).toMatchObject({ resultUrl: null, fallback: null });
	expect(links(alt, "toapis", "seedance-2-5")).toEqual([
		unavailable(1, "missing"),
		available(1, backup, "alternate"),
	]);
	expect(
		links(
			await toapisVideo([{ ...item, fallback_url: "https://127.0.0.1" }]),
			"toapis",
			"seedance-2-5",
		),
	).toEqual([available(1), unavailable(1, "invalid", "alternate")]);
});

test("a conflicting or incomplete task cannot supply video links", async () => {
	for (const body of [
		{ model: "other" },
		{ task_id: "other" },
		{ client_business_id: "other" },
		{ status: "failed" },
		{ status: "queued" },
		{ result: { type: "image", data: [item] } },
	])
		expect(
			links(await toapisVideo([item], body, undefined, true), "toapis", "seedance-2-5"),
		).toEqual([]);
	for (const data of [
		[item, null],
		[{ ...item, model: "other" }],
		[{ ...item, task_id: "other" }],
		[{ ...item, role: "last_frame" }],
	])
		expect(
			links(await toapisVideo(data), "toapis", "seedance-2-5").some((v) => v.state === "available"),
		).toBe(false);
	for (const status of ["running", "failed"])
		expect(links(await poyo("video", [clip], undefined, { status }), "poyo", "h3-max")).toEqual([]);
});

test("ToAPIs cannot attach a conflicting task or charge on lookup", async () => {
	for (const body of [
		{ status: "queued", model_id: "other" },
		{ status: "in_progress", result: { task_id: "other" } },
		{ status: "failed", result: { data: [{ client_business_id: "other" }] } },
	]) {
		expect(await toapisVideo([], body, undefined, true)).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
	}
});

test("ToAPIs keeps the charge but withholds both downloads for unusable video results", async () => {
	const billing = { status: "settled", credits: "5" };
	for (const result of [
		{ data: [item], role: "reference" },
		{ data: [item], file_type: "image" },
		{ data: [{ ...item, role: "reference" }] },
		{ data: [{ ...item, file_type: "image" }] },
		{ data: [{ ...item, success: false }] },
		{ data: [item], error: "failed" },
		{ data: [], status: "failed" },
		{ data: [{ ...item, task_id: "other" }, item] },
	]) {
		const observation = await toapisVideo([], { billing, result: { type: "video", ...result } });
		expect(observation).toMatchObject({
			state: "completed",
			billing,
			unsupportedVideoResult: true,
			resultUrl: null,
			fallback: null,
		});
		expect(
			links(observation, "toapis", "seedance-2-5").some((link) => link.state === "available"),
		).toBe(false);
	}
});

test("mixed model evidence marks only the conflicting position invalid", async () => {
	const result = await poyo(set, [
		still,
		{ ...still, model: "other" },
		{ ...still, model_id: "expected" },
	]);
	expect(links(result, "poyo", "expected")).toEqual([
		available(1),
		unavailable(2),
		available(3),
		unavailable(4, "missing"),
	]);
});

test("Jobs ignores input and non-result roles and contradictory single image positions", async () => {
	const model = "minimax-h3-image";
	for (const bad of [
		await toapisImage([{ ...item, image_index: 1 }]),
		await toapisImage([{ ...item, image_index: 0 }], undefined, {
			failed_images: [{ image_index: 0 }],
		}),
		await toapisImage([item], undefined, {}, { success: false }),
		await toapisImage([item], undefined, {}, { status: "queued" }),
	])
		expect(links(bad, "toapis", model).some((link) => link.state === "available")).toBe(false);
	for (const entry of [
		{ ...clip, label: "reference_video" },
		{ ...clip, type: "image" },
		{ ...clip, label: "input" },
	])
		expect(
			links(await poyo("video", [entry]), "poyo", "happywan").some(
				(link) => link.state === "available",
			),
		).toBe(false);
});

test("ToAPIs without a business ID keeps delivery roles on the historical origin", async () => {
	const observation = await createToapisVideo(async () =>
		Response.json({
			id: taskId,
			model: "happywan",
			object: "generation.task",
			status: "completed",
			result: { type: "video", data: [item] },
		}),
	).status({ ...auth, origin: "https://toapis.com" }, null, taskId, "happywan");
	expect(links(observation, "toapis", "happywan")).toEqual([
		available(1),
		available(1, backup, "alternate"),
	]);
});

test("Flash edits keep the alternate and reported usage even when format stops Save", async () => {
	const model = "seedance-2-5-flash";
	const observation = await createToapisVideo(async () =>
		Response.json({
			id: taskId,
			model,
			object: "generation.task",
			status: "completed",
			client_business_id: "request",
			result: { type: "video", data: [{ ...item, format: "webm" }] },
			usage: { total_tokens: 123 },
		}),
	).status(auth, "request", null, model, { flashEdit: true });
	expect(observation).toMatchObject({
		unsupportedVideoResult: true,
		billing: { totalTokens: 123 },
		resultUrl: null,
		fallback: null,
	});
	expect(links(observation, "toapis", model)).toEqual([
		available(1),
		available(1, backup, "alternate"),
	]);
});

test("contradictory status and per-item failures do not identify usable output URLs", async () => {
	for (const result of [
		await poyo("video", [clip], undefined, {}, { success: false }),
		await poyo("video", [clip], undefined, { success: false }),
	])
		expect(links(result, "poyo", "happywan")).toEqual([]);
	const poyoSet = await poyo(set, [
		{ ...still, status: "failed" },
		still,
		{ ...still, error: { message: signed } },
	]);
	expect(links(poyoSet, "poyo", "kling-4.0-image")).toEqual([
		unavailable(1),
		available(2),
		unavailable(3),
		unavailable(4, "missing"),
	]);
	const toapisSet = await toapisImage(
		[{ ...item, success: false }, item, { ...item, error: "failed" }],
		{ count: 3, indexed: false },
	);
	expect(links(toapisSet, "toapis", "doubao-seedream-5-5")).toEqual([
		unavailable(1),
		available(2),
		unavailable(3),
	]);
});

test("repeated result fields block private links and pause ToAPIs video tracking", async () => {
	const h3 = { kind: "h3-original", model: "h3-max" } as const;
	const task = JSON.stringify({
		code: 200,
		data: { task_id: taskId, status: "finished", credits_amount: 5, files: [clip] },
	});
	for (const wire of [
		task.replace('"file_url":', '"file_url":"https://other.example.org/a","file_url":'),
		task.replace('"task_id":', '"task_id":"other","task\\u005fid":'),
	]) {
		const actual = await readPoyoStatus(async () => new Response(wire), auth.key, taskId, h3);
		expect(actual).toEqual(await poyo(h3, [clip]));
		expect(links(actual, "poyo", h3.model)).toEqual([]);
	}
	for (const type of ["image", "video"] as const) {
		const model = "seedance-2-5";
		const wire = JSON.stringify({
			id: taskId,
			model,
			object: "generation.task",
			status: "completed",
			result: { type, data: [item] },
		});
		const read = async () => new Response(wire.replace('"result":', '"result":{},"result":'));
		const actual =
			type === "image"
				? await createToapisImage(read).status(auth, taskId)
				: await createToapisVideo(read).status(auth, null, taskId, model);
		if (type === "video")
			expect(actual).toMatchObject({ kind: "paused", reason: "unknown-status" });
		else expect(actual).toMatchObject({ state: "completed", resultUrl: signed });
		expect(links(actual, "toapis", model)).toEqual([]);
	}
});
