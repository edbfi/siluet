import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { videoComposerRows } from "../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { containerNotes, containerRecords } from "../../providers/toapis/container-notes";
import { contractDigest } from "../../providers/toapis/video/frame-evidence";
import { geminiFrameBodyProblem } from "../../providers/toapis/video/gemini-omni";
import { klingFrameBodyProblem } from "../../providers/toapis/video/kling-frames";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import { fieldSnapshot } from "../prompts/snapshot";
import { videoPrefill } from "../prompts/video-prefill";
import { type DerivedVideoRequest, parseDerivedVideoRequest } from "./derived-video";
import { derivedVideoRows, resolveQueueVideo } from "./derived-video/rows";
import { videoAction } from "./video-http";

const text = "text-to-video";
const start = "first-frame-to-video";
const pair = "first-and-last-frame-to-video";
const flash = "gemini-omni-flash-preview-official";
const flash11 = "gemini-omni-1.1-flash-preview-official";
const keys = [
	[flash, text],
	[flash11, text],
	[flash, start],
	[flash11, start],
	["kling-v2-6", text],
	["kling-v3", text],
	["kling-v2-6", start],
	["kling-v3", start],
	["kling-v3", pair],
] as const;
const temperature = "metadata.temperature";
const topP = "metadata.topP";
const cfg = "metadata.cfg_scale";
const links = ["https://first.example.org/a", "https://last.example.org/b"];
test("only the approved operations offer numbers", () => {
	expect(
		videoComposerRows
			.filter((row) => row.fields.some((field) => field.kind === "number"))
			.map(({ key }) => [key.model, key.operation])
			.sort(),
	).toEqual(keys.map((key) => [...key]).sort());
});

for (const [model, operation] of keys) {
	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation,
	} as const;
	const row = derivedVideoRows.row(key);
	if (!row) throw Error(model);
	const draft = createDerivedVideoDraft(row, "Clouds", links);
	const gemini = model === flash || model === flash11;
	const wires = gemini ? [temperature, topP] : [cfg];
	for (const action of ["review", "submit"] as const) {
		const path = action === "review" ? "/video/review" : "/video/queue";
		async function post(wire: string, literal: string) {
			const body = JSON.stringify({
				operationKey: key,
				draft: { ...draft, options: { ...draft.options, [wire]: "literal" } },
				count: 1,
				retryLimit: 0,
				acceptUnknown: action === "submit",
				...(action === "submit" && { token: "reviewed" }),
			}).replace('"literal"', literal);
			const derivedVideoQueue = {
				[action]: async (_owner: string, live: DerivedVideoRequest) =>
					resolveQueueVideo(live, derivedVideoRows, action)?.body ?? { error: "invalid" },
			};
			return videoAction(
				{
					request: new Request(`https://studio.test${path}`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body,
					}),
					locals: { owner: "owner", studio: { derivedVideoQueue } },
				} as unknown as RequestEvent,
				action,
			);
		}
		if (gemini && operation === start)
			test(`${model} ${path} requires a lossless image duration`, async () => {
				expect((await post("duration", "6.0")).status).toBe(200);
				expect((await post("duration", "6.0000000000000001")).status).toBe(400);
			});
		if (model === flash || (model === "kling-v3" && operation === start)) {
			test.each(["1e-400", "0.10000000000000001"])(
				`${model} ${operation} ${path} refuses lossy JSON %s`,
				async (literal) => {
					for (const wire of wires) expect((await post(wire, literal)).status).toBe(400);
				},
			);
		}
		test(`${model} ${operation} ${path} preserves equivalent JSON numbers`, async () => {
			for (const wire of wires) {
				for (const literal of ["-0", "1.00e-1"]) {
					const response = await post(wire, literal);
					expect(response.status).toBe(200);
					expect(await response.json()).toMatchObject({
						metadata: { [wire.slice("metadata.".length)]: literal === "-0" ? 0 : 0.1 },
					});
				}
			}
		});
	}
	function request(extra: Record<string, unknown>) {
		return parseDerivedVideoRequest({
			operationKey: key,
			draft: { ...draft, options: { ...draft.options, ...extra } },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
	}
	test(`${model} ${operation} preserves exact JSON numbers, omission and Run again`, () => {
		const base = {
			...draft.options,
			...(model === flash && { resolution: "720p" }),
			disable_nsfw: false,
			...(model === "kling-v2-6" && operation === start && { audio: false }),
			model,
			prompt: "Clouds",
		};
		const roles =
			!gemini && draft.frames?.map((url, i) => ({ role: i ? "last_frame" : "first_frame", url }));
		const cases: Record<string, number>[] = gemini
			? [
					{},
					{ temperature: 0 },
					{ topP: 0 },
					{ temperature: 2 },
					{ topP: 1 },
					{ temperature: 1.2345 },
					{ topP: 0.6789 },
					{ temperature: 0, topP: 0 },
					{ temperature: 2, topP: 1 },
					{ temperature: 1.2345, topP: 0.6789 },
				]
			: [{}, { cfg_scale: 0 }, { cfg_scale: 0.5 }, { cfg_scale: 1 }, { cfg_scale: 0.6789 }];
		for (const metadata of cases) {
			const options = Object.fromEntries(
				Object.entries(metadata).map(([field, value]) => [`metadata.${field}`, value]),
			);
			const live = request(options);
			if (!live) throw Error("missing request");
			const resolved = resolveQueueVideo(live, derivedVideoRows);
			if (resolved?.provider !== "toapis") throw Error(JSON.stringify(options));
			const expected = {
				...base,
				...(gemini && operation === start
					? { metadata: { task: "image_to_video", ...metadata }, image_urls: [links[0]] }
					: Object.keys(metadata).length > 0 && { metadata }),
				...(roles && { image_with_roles: roles }),
			};
			expect(JSON.stringify(resolved.body)).toBe(JSON.stringify(expected));
			const saved = fieldSnapshot(
				"video",
				key,
				resolved.body,
				resolved.options,
				resolved.row.fields,
			);
			expect(saved.draft).toEqual({
				v: 1,
				provider: "toapis",
				model,
				operation,
				options: { ...draft.options, ...options },
				text: {},
			});
			const restored = videoPrefill(saved.draft, "Clouds");
			expect(restored.options).toEqual(saved.draft.options);
			expect(JSON.stringify(restored)).not.toMatch(/\.example|acceptUnknown/);
			if (roles) {
				for (const forged of [
					{},
					{ cfg_scale: "0.5" },
					{ cfg_scale: 0.2 },
					{ ...metadata, negative_prompt: "x" },
				])
					expect(
						klingFrameBodyProblem(resolved.row, { ...resolved.body, metadata: forged }, live.draft),
					).toBe(true);
			}
		}
	});
	if (operation === text || gemini)
		test(`${model} ${operation} closes on crossed page evidence`, () => {
			const guide = inventory.text.find((entry) => entry.model === model);
			const other = inventory.text.find(
				(entry) => entry.model === (model === flash ? flash11 : flash),
			);
			if (!guide || !other) throw Error(model);
			const before = { ...guide };
			for (const edit of [
				{ accessed: "2020-01-01" },
				{ sha256: other.sha256 },
				{ source: other.source },
				{ disposition: "pending" },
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
	if (gemini) {
		test(`${model} ${operation} requires exactly one generation guide, container note and check`, () => {
			for (const source of [inventory.text, containerNotes, containerRecords]) {
				const entries = source as { model: string }[];
				const index = entries.findIndex((entry) => entry.model === model);
				expect(index).toBeGreaterThanOrEqual(0);
				const original = [...entries];
				try {
					const [entry] = entries.splice(index, 1);
					expect(toapisVideoQueueRowFor(key)).toBeUndefined();
					entries.splice(index, 0, entry, entry);
					expect(toapisVideoQueueRowFor(key)).toBeUndefined();
				} finally {
					entries.splice(0, entries.length, ...original);
				}
			}
			expect(toapisVideoQueueRowFor(key)).toBeDefined();
		});
		if (operation === start)
			test(`${model} keeps a fixed image task even with no sampling values`, () => {
				const live = request({});
				if (!live) throw Error(model);
				const resolved = resolveQueueVideo(live, derivedVideoRows);
				if (resolved?.provider !== "toapis") throw Error(model);
				const { body, row } = resolved;
				expect(estimateDerivedPrice({}, row, body, Date.now())).toMatchObject({
					status: "unknown",
					reason: "unsupported-model",
				});
				for (const mutation of [
					{ metadata: {} },
					{ metadata: { task: "reference_to_video" } },
					{ metadata: { task: "image_to_video", top_p: 0 } },
					{ resolution: "4K" },
					{ image_urls: ["http://first.example.org/a"] },
				]) {
					const changed = { ...body, ...mutation };
					expect(geminiFrameBodyProblem(row, changed, live.draft)).toBeTrue();
				}
			});
		if (operation === text)
			test(`${model} rejects a rehashed selector swap or changed interaction evidence`, () => {
				const live = request({});
				if (!live || !row?.recorded) throw Error(model);
				const { contract, ...descriptor } = row;
				const recorded = row.recorded;
				for (const fields of [
					recorded.filter((field) => field.wire !== "metadata.previous_interaction_id"),
					[...recorded, ...recorded.filter((field) => field.wire === "metadata.task")],
					recorded.map((field) =>
						field.wire === "metadata.task"
							? {
									...field,
									operationByValue: {
										...field.operationByValue,
										text_to_video: "first-frame-to-video",
										image_to_video: "text-to-video",
									},
								}
							: field,
					),
					recorded.map((field) =>
						field.wire === "metadata.previous_interaction_id"
							? { ...field, line: field.line + 1 }
							: field,
					),
				]) {
					const changed = { ...descriptor, recorded: fields };
					for (const digest of [contract, contractDigest(changed)])
						expect(
							resolveQueueVideo(live, {
								...derivedVideoRows,
								row: () => ({ ...changed, contract: digest }),
							}),
						).toBeNull();
				}
			});
	}
	test(`${model} ${operation} rejects malformed, crossed and stale options`, () => {
		const bad: Record<string, unknown>[] = [
			{ metadata: { cfg_scale: 0.5 } },
			{ duration: 3.1 },
			{ temperature: 1 },
			{ "metadata.top_p": 0 },
			{ cfg_scale: 0.5 },
			{ "metadata.task": "extend" },
			{ "metadata.camera_control": 1 },
			...(gemini ? [{ "metadata.negative_prompt": "x" }] : []),
			{ [gemini ? cfg : temperature]: 0 },
		];
		for (const wire of wires)
			for (const value of [
				"",
				"0.5",
				false,
				{},
				null,
				Infinity,
				NaN,
				-0.01,
				wire === temperature ? 2.01 : 1.01,
			])
				bad.push({ [wire]: value });
		for (const options of bad) {
			const live = request(options);
			expect(live && resolveQueueVideo(live, derivedVideoRows)).toBeNull();
		}
		const live = request({ [wires[0]]: 0.5 });
		if (!live || !row) throw Error(model);
		for (const edit of [
			{ kind: "integer" as const },
			{ min: -1 },
			{ max: 3 },
			{ wire: "metadata.other" },
		]) {
			const fields = row.fields.map((f) => (f.wire === wires[0] ? { ...f, ...edit } : f));
			const { contract, ...changed } = { ...row, fields };
			for (const digest of [contract, contractDigest(changed)])
				expect(
					resolveQueueVideo(live, {
						...derivedVideoRows,
						row: () => ({ ...changed, contract: digest }),
					}),
				).toBeNull();
		}
	});
}
