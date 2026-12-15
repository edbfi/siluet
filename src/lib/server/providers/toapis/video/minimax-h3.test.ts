import { expect, test } from "bun:test";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { frameOperations, operationRoles } from "../../../../shared/media-catalog/frame-roles";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import {
	areaFrame,
	fitsShape,
	frameAt,
	statedShape,
} from "../../../../shared/video-studio/frame-shape";
import { derivedVideoWording } from "../../../services/queue/derived-video/review";
import { containerNoteProblem, containerNotes, containerRecords } from "../container-notes";
import { countNoteProblem, countNotes } from "../count-notes";
import { errorGuide } from "../error-guide";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { contractDigest } from "./frame-evidence";
import {
	h3BodyProblem,
	h3EvidenceProblem,
	h3FrameCandidates,
	h3FrameEvidenceProblem,
} from "./minimax-h3";

const first = "https://first.example.org/a.jpg?sig=x%2B+Y#crop";
const last = "https://second.example.org/b.jpg?sig=z";
const page = "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3";

for (const [model, tiers, min] of [
	["MiniMax-H3", ["768p"], 4],
	["MiniMax-H3-Highspeed", ["480P", "768P"], 4],
	["MiniMax-H3-Lite", ["480P", "768P"], 4],
	["MiniMax-H3-Max", ["480P", "768P"], 5],
] as const)
	for (const operation of frameOperations) {
		const key = {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation,
		} as const;
		const roles = operationRoles[operation];
		test(`${model} ${operation} binds its own MP4 check and automatic framing`, () => {
			const row = toapisVideoQueueRowFor(key);
			expect(row).toBeDefined();
			if (!row) throw Error(model);
			expect(row.page).toEqual({ sha256: page, accessed: "2026-12-14" });
			expect(row.containerNote?.record).toEqual(
				containerNotes.find((note) => note.model === model)?.record,
			);
			expect(row.countNote).toMatchObject({ key, page });
			expect(countNoteProblem(row)).toBeNull();
			expect(containerNoteProblem(row)).toBeNull();
			expect(row.frames?.map(({ role }) => role)).toEqual([...roles]);
			expect(row.following).toBe(true);
			expect(row.combinations).toEqual(
				model === "MiniMax-H3-Max"
					? [{ when: { resolution: "1080P" }, refuses: { watermark: [true] } }]
					: [],
			);
			expect(row.cells?.offered).toEqual(tiers.map((resolution) => ({ resolution })));
			expect(row.cells?.held.map(({ cell }) => cell.resolution)).toEqual(
				model === "MiniMax-H3" ? ["2K"] : model === "MiniMax-H3-Max" ? ["1080P"] : [],
			);
			expect(row.rateKey).toBe(`${model}:${operation}`);
			const draft = createDerivedVideoDraft(row);
			expect(draft.options).toEqual({
				duration: 5,
				resolution: tiers[tiers.length - 1],
				watermark: false,
			});
			const frames = roles.map((role) => (role === "start" ? first : last));
			const minimum = validateDerivedVideoDraft(row, { ...draft, prompt: " x ", frames });
			if (!minimum.ok) throw Error(model);
			const defaultBody = buildToapisDerivedVideoBody(row, minimum.draft);
			expect(defaultBody as Record<string, unknown>).toEqual({
				...draft.options,
				model,
				prompt: "x",
				disable_nsfw: false,
				image_with_roles: frames.map((url, i) => ({
					url,
					role: i === 0 ? "first_frame" : "last_frame",
				})),
			});
			expect(h3BodyProblem(row, defaultBody, minimum.draft)).toBeFalse();
			expect(
				h3BodyProblem(
					row,
					{
						...defaultBody,
						image_with_roles: frames.map((url, i) => ({
							url,
							role: i === 0 ? "last_frame" : "first_frame",
						})),
					},
					minimum.draft,
				),
			).toBeTrue();
			const prompt = "🌊".repeat(7000);
			const maxURL = `${first}é${"a".repeat(2046 - first.length)}`;
			expect(
				validateDerivedVideoDraft(row, {
					...draft,
					prompt,
					frames: [` ${maxURL} `, ...frames.slice(1)],
				}).ok,
			).toBe(true);
			expect(
				validateDerivedVideoDraft(row, {
					...draft,
					prompt,
					frames: [`${maxURL}x`, ...frames.slice(1)],
				}).ok,
			).toBe(false);
			for (const resolution of tiers) {
				const { framing, selection } = derivedVideoWording(row, { resolution });
				expect(selection).toBe(`Selected output · ${resolution}`);
				expect(framing).toContain("automatically follows the input shape");
				expect(framing).not.toMatch(/×|margin|dimensions|expects up to/);
				for (const duration of [min, 15]) {
					const options = {
						duration,
						resolution,
						watermark: true,
						...(min === 4 && { seed: duration === min ? 0 : -1 }),
					};
					const result = validateDerivedVideoDraft(row, { ...draft, options, frames, prompt });
					expect(result.ok).toBe(true);
					if (!result.ok) throw Error(model);
					const body = buildToapisDerivedVideoBody(row, result.draft);
					expect(estimateDerivedPrice({}, row, body, Date.now())).toMatchObject({
						status: "unknown",
						reason: "unsupported-model",
					});
					expect(body as Record<string, unknown>).toEqual({
						...options,
						model,
						prompt,
						disable_nsfw: false,
						image_with_roles: frames.map((url, i) => ({
							url,
							role: i === 0 ? "first_frame" : "last_frame",
						})),
					});
				}
			}
			for (const options of [
				{ duration: min - 1 },
				{ duration: 16 },
				{ aspect_ratio: "adaptive" },
				{ aspect_ratio: "16:9" },
				{ resolution: "1080P" },
				{ resolution: "2K" },
				{ seconds: 4 },
				{ image_with_roles: [{ url: first, role: "last_frame" }] },
				{ video_with_roles: [] },
				{ audio_with_roles: [] },
				{ seed: Number.MAX_SAFE_INTEGER + 1 },
				{ metadata: {} },
				{ "metadata.extra.prompt_expansion_mode": min === 5 ? "Quality" : "quality" },
				{ "metadata.seed": 0 },
				{ callback_url: first },
				{ client_business_id: "other" },
				{ image_urls: [first] },
				{ seed: min === 5 ? 0 : 1.5 },
			]) {
				expect(
					validateDerivedVideoDraft(row, {
						...draft,
						frames,
						prompt,
						options: { ...draft.options, ...options },
					}).ok,
				).toBe(false);
			}
			for (const edit of [
				{ prompt: " " },
				{ prompt: `${prompt}a` },
				{ frames: [] },
				{ frames: ["https://127.0.0.1/a", ...frames.slice(1)] },
				{ frames: ["https://user:pass@first.example.org/a", ...frames.slice(1)] },
				{ frames: [{ role: "last_frame", url: first }, ...frames.slice(1)] },
				{ references: [last] },
				{ frames: [first, `${first} `] },
				{ frames: ["http://first.example.org/a.jpg", ...frames.slice(1)] },
				{ frames: [...frames, first] },
			]) {
				expect(validateDerivedVideoDraft(row, { ...draft, frames, prompt, ...edit }).ok).toBe(
					false,
				);
			}
		});
	}

test("H3 pricing rejects other media, explicit ratios and invalid roles or links", () => {
	const row = h3FrameCandidates.find(({ key }) => key.operation === "first-frame-to-video");
	if (!row) throw Error("Missing frame contract");
	const draft = createDerivedVideoDraft(row);
	const body = buildToapisDerivedVideoBody(row, { ...draft, prompt: "Drift", frames: [first] });
	for (const edit of [
		{ aspect_ratio: "16:9" },
		{ image_urls: [first] },
		{ last_frame_url: last },
		{ reference_images: [last] },
		{ video_with_roles: [] },
		{ image_with_roles: [{ role: "first_frame", url: "http://first.example.org/a.jpg" }] },
		{ image_with_roles: [{ role: "last_frame", url: last }] },
	]) {
		expect(estimateDerivedPrice({}, row, { ...body, ...edit }, Date.now())).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	}
});

test("H3 automatic framing fits the entire documented range under both readings", () => {
	for (const [tier, width, height] of [
		["480P", 1200, 480],
		["768P", 1920, 768],
		["768p", 1920, 768],
	] as const) {
		expect(statedShape(tier)?.ratio).toBeGreaterThanOrEqual(2.5);
		expect(frameAt(tier, 2.5)).toEqual({ width, height });
		expect(frameAt(tier, 0.4)).toEqual({ width: height, height: width });
		const long = areaFrame(tier, 2.5).width;
		const short = areaFrame(tier, 1).height;
		expect(long).toBeLessThanOrEqual(1920);
		expect(long * short).toBeLessThanOrEqual(2073600);
		for (const ratio of [0.4, 1, 2.5]) expect(fitsShape(tier, ratio)).toBe(true);
	}
	for (const held of ["2K", "1080P"]) {
		expect(statedShape(held)).toBeNull();
		for (const ratio of [0.4, 2.5]) expect(fitsShape(held, ratio)).toBe(false);
	}
});

test("H3 frame evidence cannot cross modes, models or drift independently of the text row", () => {
	expect(h3FrameCandidates).toHaveLength(8);
	for (const candidate of h3FrameCandidates) {
		const { key } = candidate;
		const sibling = h3FrameCandidates.find(
			(other) => other.key.model === key.model && other.key.operation !== key.operation,
		);
		const other = h3FrameCandidates.find((other) => other.key.model !== key.model);
		const generation = inventory.text.find((entry) => entry.model === key.model);
		const record = containerRecords.find((entry) => entry.model === key.model);
		if (!generation?.sha256 || !record || !sibling || !other) throw Error(key.model);
		for (const edit of [
			{ contract: sibling.contract },
			{ followingNote: sibling.followingNote },
			{ followingNote: undefined },
			{ countNote: sibling.countNote },
			{ countNote: null },
			{ containerNote: other.containerNote },
			{ containerNote: undefined },
		]) {
			expect(h3FrameEvidenceProblem({ ...candidate, ...edit })).not.toBeNull();
		}
		const pins: { sha256: string }[] = [
			generation,
			sources.pages.catalog,
			errorGuide,
			videoStatusGuide,
			record.page,
			record.statusGuide,
		];
		for (const source of pins) {
			const previous = source.sha256;
			try {
				source.sha256 = "a".repeat(64);
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			} finally {
				source.sha256 = previous;
			}
		}
		expect(toapisVideoQueueRowFor(key)).toBeDefined();
		for (const operation of ["multimodal-reference-to-video", "image-reference-to-video"] as const)
			expect(toapisVideoQueueRowFor({ ...key, operation })).toBeUndefined();
		expect(toapisVideoQueueRowFor({ ...key, model: "MiniMax-H3-Max-Turbo" })).toBeUndefined();
	}
});

const expansion = "metadata.extra.prompt_expansion_mode";
const max = "MiniMax-H3-Max";
for (const operation of [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
] as const) {
	const key = {
		provider: "toapis",
		model: max,
		route: "POST /v1/videos/generations",
		operation,
	} as const;
	test(`Max ${operation} rejects changed evidence even with a recomputed descriptor digest`, () => {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error(operation);
		const { contract, ...descriptor } = row;
		expect(h3EvidenceProblem(row)).toBeNull();
		expect(h3EvidenceProblem(row, "0".repeat(64))).not.toBeNull();
		const field = row.fields.at(-1);
		if (!field) throw Error(operation);
		const rest = row.fields.slice(0, -1);
		for (const changed of [
			{ fixed: undefined },
			{ fixed: { disable_nsfw: true } },
			{ countNote: undefined },
			{ containerNote: undefined },
			{ key: { ...key, operation: "multimodal-reference-to-video" as const } },
			{ key: { ...key, model: `${max}-Turbo` } },
			{ key: { ...key, provider: "poyo" as const, route: "POST /api/generate/submit" as const } },
			{ combinations: [] },
			{
				recorded: row.recorded?.map((item) =>
					item.wire === "seed" ? { ...item, line: 157, quote: "changed" } : item,
				),
			},
			{ fields: rest },
			{ fields: [...row.fields, field] },
			{ fields: [field, ...rest] },
			...[
				{ values: ["disabled", "balanced"] },
				{ values: ["balanced", "disabled", "quality"] },
				{ wire: "metadata.prompt_expansion_mode" },
				{ optional: undefined },
				{ omitted: "provider default quality" },
				{ preselect: "balanced" },
				{ kind: "free-text" as const },
			].map((edit) => ({ fields: [...rest, { ...field, ...edit }] })),
		]) {
			const edited = { ...descriptor, ...changed };
			expect(contractDigest(edited)).not.toBe(contract);
			expect(h3EvidenceProblem({ ...edited, contract: contractDigest(edited) })).not.toBeNull();
		}
	});
	test(`Max ${operation} checks materialized nesting and D4 independently of draft validation`, () => {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error(operation);
		const base = createDerivedVideoDraft(row);
		const draft = {
			...base,
			prompt: "Sunrise",
			options: { ...base.options, [expansion]: "quality" },
			...(row.frames && {
				frames: row.frames.map(({ role }) => (role === "start" ? first : last)),
			}),
		};
		const body = buildToapisDerivedVideoBody(row, draft);
		if (row.frames)
			expect(estimateDerivedPrice({}, row, body, Date.now())).toMatchObject({
				status: "unknown",
				reason: "unsupported-model",
			});
		for (const change of [
			{ [expansion]: "quality" },
			{ metadata: { "extra.prompt_expansion_mode": "quality" } },
			{ metadata: {} },
			{ metadata: { extra: { prompt_expansion_mode: "quality", seed: 1 } } },
			{ metadata: { extra: { prompt_expansion_mode: "Quality" } } },
		]) {
			const altered = { ...body, ...change };
			expect(h3BodyProblem(row, altered, draft)).toBeTrue();
			if (row.frames)
				expect(estimateDerivedPrice({}, row, altered, Date.now())).toMatchObject({
					reason: "unsupported-input",
				});
		}
		for (const change of [
			{ metadata: { extra: { prompt_expansion_mode: "balanced" } } },
			{ disable_nsfw: true },
			{ disable_nsfw: undefined },
		]) {
			expect(h3BodyProblem(row, { ...body, ...change }, draft)).toBeTrue();
		}
	});
	test(`Max ${operation} sends exactly one optional nested enum on every eligible cell`, () => {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error(operation);
		expect(row.fields.at(-1)).toEqual({
			wire: expansion,
			kind: "enum",
			optional: true,
			values: ["disabled", "balanced", "quality"],
			omitted: "provider default balanced",
		});
		const base = createDerivedVideoDraft(row);
		const frames =
			operation === "text-to-video"
				? []
				: operation === "first-frame-to-video"
					? [first]
					: [first, last];
		expect(base.options).not.toHaveProperty(expansion);
		const prompt = "Sunrise";
		for (const cell of row.cells?.offered ?? [])
			for (const duration of [5, 15])
				for (const watermark of [false, true])
					for (const mode of [undefined, "disabled", "balanced", "quality"]) {
						const plain = { duration, ...cell, watermark };
						const draft = {
							...base,
							...(frames.length && { frames }),
							prompt,
							options: { ...plain, ...(mode && { [expansion]: mode }) },
						};
						const result = validateDerivedVideoDraft(row, draft);
						if (watermark && cell.resolution === "1080P") {
							expect(result.ok).toBeFalse();
							continue;
						}
						if (!result.ok) throw Error(JSON.stringify(result));
						const body = buildToapisDerivedVideoBody(row, result.draft);
						expect(h3BodyProblem(row, body, result.draft)).toBeFalse();
						expect(JSON.parse(JSON.stringify(body))).toEqual({
							...plain,
							model: max,
							prompt,
							disable_nsfw: false,
							...(frames.length && {
								image_with_roles: frames.map((url, i) => ({
									url,
									role: i === 0 ? "first_frame" : "last_frame",
								})),
							}),
							...(mode && { metadata: { extra: { prompt_expansion_mode: mode } } }),
						});
					}
	});
}

test("Max requires unique guide, count and MP4 evidence for all three keys", () => {
	const guide = inventory.text.find((entry) => entry.model === max);
	if (!guide) throw Error(max);
	const keys = (["text-to-video", ...frameOperations] as const).map(
		(operation) =>
			({
				provider: "toapis",
				model: max,
				route: "POST /v1/videos/generations",
				operation,
			}) as const,
	);
	const blocked = () => {
		for (const key of keys) expect(toapisVideoQueueRowFor(key)).toBeUndefined();
	};
	const source = guide.source;
	try {
		guide.source = `${source}-turbo`;
		blocked();
	} finally {
		guide.source = source;
	}
	function duplicate<Entry extends { model: string }>(entries: readonly Entry[]) {
		const copy = entries.find((entry) => entry.model === max);
		if (!copy) throw Error(max);
		const list = entries as Entry[];
		list.push(copy);
		try {
			blocked();
		} finally {
			list.pop();
		}
	}
	duplicate(inventory.text);
	duplicate(countNotes);
	duplicate(containerNotes);
	duplicate(containerRecords);
	for (const key of keys) expect(toapisVideoQueueRowFor(key)).toBeDefined();
});
