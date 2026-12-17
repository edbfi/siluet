import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { operationRoles } from "../../../../shared/media-catalog/frame-roles";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import { containerRecordDigest, containerRecords } from "../container-notes";
import { errorGuide } from "../error-guide";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import {
	klingFrameBodyProblem,
	klingFrameCandidates,
	klingFrameEvidenceProblem,
} from "./kling-frames";

const first = "https://first.example.org/image?private=1%2B#crop";
const last = "https://last.example.org/file";
const start = "first-frame-to-video";
const pair = "first-and-last-frame-to-video";
const route = "POST /v1/videos/generations";
const turboModel = "kling-3.0-turbo";
const operations = [
	["kling-v2-6", start],
	["kling-v3", start],
	["kling-v3", pair],
	[turboModel, start],
] as const;
for (const [model, operation] of operations) {
	test(`${model} ${operation} only offers documented 720p frame controls`, () => {
		const key = { provider: "toapis", model, route, operation } as const;
		const row = toapisVideoQueueRowFor(key);
		expect(row).toBeDefined();
		if (!row) throw Error(model);
		const turbo = model === turboModel;
		const v3 = model === "kling-v3";
		const v26 = model === "kling-v2-6";
		const roles = operationRoles[operation];
		const frames = roles.map((role) => (role === "start" ? first : last));
		const options = {
			duration: 5,
			...(turbo ? { resolution: "720p" } : { mode: "std" }),
			...(v3 && { audio: false }),
			watermark: false,
		};
		expect(row.d4).toEqual({ d4: "open-absent" });
		expect(row.accountRegion).toBeUndefined();
		expect(row.rateKey).toBeNull();
		expect(row.save?.seconds).toBe(v26 ? 10 : 15);
		expect(row.submitObjects).toEqual(["video"]);
		expect(row.submitStatuses).toEqual(["queued", "in_progress", "completed", "failed", ""]);
		expect(row.recovery).toBeUndefined();
		expect(row.frames?.map((slot) => slot.role)).toEqual([...roles]);
		expect(row.following).toBe(true);
		const prompt = "🌊".repeat(turbo ? 3072 : 2500);
		const draft = createDerivedVideoDraft(row, prompt, frames);
		expect(draft.options).toEqual(options);
		const accepted = (edit: Record<string, unknown>) =>
			validateDerivedVideoDraft(row, { ...draft, ...edit });
		const withNegative = (text: string) => ({
			...draft,
			options: { ...draft.options, "metadata.negative_prompt": text },
		});
		const input = withNegative("fog");
		if (turbo) expect(validateDerivedVideoDraft(row, input).ok).toBeFalse();
		const plain = buildToapisDerivedVideoBody(row, draft);
		const wire = { ...plain, metadata: { negative_prompt: "fog" } };
		expect(klingFrameBodyProblem(row, wire, input)).toBe(turbo);
		const combined = { ...wire, metadata: { ...wire.metadata, cfg_scale: 0 } };
		const both = { ...input, options: { ...input.options, "metadata.cfg_scale": 0 } };
		expect(klingFrameBodyProblem(row, combined, both)).toBe(turbo);
		expect(klingFrameBodyProblem(row, wire, both)).toBeTrue();
		if (turbo)
			expect(estimateDerivedPrice({}, row, wire, 0)).toMatchObject({ reason: "unsupported-input" });
		expect(klingFrameBodyProblem(row, plain, input)).toBeTrue();
		expect(klingFrameBodyProblem(row, wire, withNegative("mist"))).toBeTrue();
		for (const text of ["", " fog ", "\uD800", "x".repeat(2501)]) {
			const invalid = { ...plain, metadata: { negative_prompt: text } };
			expect(klingFrameBodyProblem(row, invalid, withNegative(text))).toBeTrue();
			expect(estimateDerivedPrice({}, row, invalid, 0)).toMatchObject({
				reason: "unsupported-input",
			});
		}
		const maxUrl = first + "a".repeat(2048 - first.length);
		expect(accepted({ frames: [` ${maxUrl} `, ...frames.slice(1)] }).ok).toBe(true);
		expect(accepted({ frames: [`${maxUrl.slice(0, -1)}é`, ...frames.slice(1)] }).ok).toBeFalse();
		for (const duration of v26 ? [5, 10] : [3, 15]) {
			const values = {
				...options,
				duration,
				...(v3 && { audio: duration === 15 }),
				watermark: true,
			};
			const valid = accepted({
				prompt: ` ${prompt} `,
				options: values,
				frames: frames.map((f) => ` ${f} `),
			});
			expect(valid.ok).toBe(true);
			if (!valid.ok) throw Error(model);
			const body: Record<string, unknown> = buildToapisDerivedVideoBody(row, valid.draft);
			expect(klingFrameBodyProblem(row, body, valid.draft)).toBeFalse();
			for (const metadata of [
				{},
				{ cfg_scale: "0.5" },
				{ cfg_scale: 1.1 },
				{ cfg_scale: 0, negative_prompt: "x", camera_control: {} },
				{ cfg_scale: 0.5 },
			]) {
				const validNumber = !turbo && metadata.cfg_scale === 0.5;
				expect(estimateDerivedPrice({}, row, { ...body, metadata }, Date.now())).toMatchObject({
					status: "unknown",
					reason: validNumber ? "unsupported-model" : "unsupported-input",
				});
			}
			for (const patch of [
				{ disable_nsfw: true },
				{ client_business_id: "set" },
				{ image_with_roles: [{ role: "last_frame", url: first }] },
				{ metadata: {} },
				{ aspect_ratio: "16:9" },
				{ duration: 1 },
				{ audio: turbo ? false : !body.audio },
			])
				expect(klingFrameBodyProblem(row, { ...body, ...patch }, valid.draft)).toBeTrue();
			expect(estimateDerivedPrice({}, row, body, Date.now())).toMatchObject({
				status: "unknown",
				reason: "unsupported-model",
			});
			expect(
				estimateDerivedPrice({}, row, { ...body, aspect_ratio: "16:9" }, Date.now()),
			).toMatchObject({ status: "unknown", reason: "unsupported-input" });
			expect(body).toEqual({
				model,
				prompt,
				...values,
				...(v26 && { audio: false }),
				disable_nsfw: false,
				image_with_roles: frames.map((url, i) => ({
					url,
					role: i === 0 ? "first_frame" : "last_frame",
				})),
			});
		}
		for (const edit of [
			{ prompt: "  " },
			{ prompt: `${prompt}x` },
			{ frames: [] },
			{ frames: [first, `${first} `] },
			{ frames: [`${maxUrl}x`, ...frames.slice(1)] },
			{ frames: [first.replace("https:", "http:"), ...frames.slice(1)] },
			{ frames: [...frames, last] },
			{ references: [first] },
		])
			expect(accepted(edit).ok).toBe(false);
		for (const edit of [
			{ duration: v26 ? 6 : 2 },
			{ duration: v26 ? 11 : 16 },
			{ duration: 5.5 },
			{ resolution: "1080p" },
			{ mode: "pro" },
			{ mode: "4k" },
			{ aspect_ratio: "16:9" },
			{ audio: turbo ? false : v26 ? true : "false" },
			{ sound: false },
			{ metadata: {} },
			{ disable_nsfw: true },
			{ callback_url: first },
			{ client_business_id: "other" },
			{ reference_images: [first] },
			{ image_with_roles: [] },
			{ image_urls: [first] },
			{ multi_shot: true },
			{ video_list: [first] },
			{ watermark: "true" },
		])
			expect(accepted({ options: { ...options, ...edit } }).ok).toBe(false);
	});
}

test("Kling automatic framing requires coverage of the entire input range", () => {
	expect(statedShape("720p")?.ratio).toBeGreaterThanOrEqual(2.5);
	for (const held of ["1080p", "4k"]) expect(statedShape(held)).toBeNull();
	for (const model of ["kling-v2-6", turboModel])
		expect(
			toapisVideoQueueRowFor({ provider: "toapis", route, model, operation: pair }),
		).toBeUndefined();
	const omni = toapisVideoQueueRowFor({
		provider: "toapis",
		route,
		model: "kling-v3-omni",
		operation: pair,
	});
	expect(omni?.fields.find(({ wire }) => wire === "aspect_ratio")).toMatchObject({
		kind: "enum",
		values: ["16:9", "9:16", "1:1"],
		preselect: "16:9",
	});
});

test("Kling frames bind their own rule 6 criteria, count and input-following notes and checked MP4", () => {
	expect(klingFrameCandidates).toHaveLength(4);
	for (const row of klingFrameCandidates) {
		const { key } = row;
		const guide = inventory.text.find((entry) => entry.model === key.model);
		const record = containerRecords.find((entry) => entry.model === key.model);
		const other = klingFrameCandidates.find((entry) => entry.key.model !== key.model);
		const opposite =
			klingFrameCandidates.find(
				(entry) => entry.key.model === key.model && entry.key.operation !== key.operation,
			) ?? other;
		const criteria = record?.notes?.[0]?.note;
		if (!guide?.sha256 || !record || !criteria || !other || !opposite) throw Error(key.model);
		expect(row.page).toEqual({ sha256: record.page.sha256, accessed: "2026-12-14" });
		expect({
			key,
			reviewed: "2026-12-14",
			page: guide.sha256,
			statusGuide: record.statusGuide.sha256,
		}).toEqual(row.countNote);
		expect(row.followingNote).toMatchObject({ key, page: guide.sha256 });
		expect(row.containerNote?.record).toBe(containerRecordDigest(record));
		expect(
			createHash("sha256")
				.update(`${criteria.slice(criteria.indexOf("\n") + 1)}\n`)
				.digest("hex"),
		).toBe(row.criteria);
		expect(criteria).toContain(row.criteria);
		for (const edit of [
			...(key.model === turboModel
				? []
				: [{ fields: row.fields.filter(({ wire }) => wire !== "metadata.negative_prompt") }]),
			{ countNote: undefined },
			{ countNote: null },
			{ countNote: opposite.countNote },
			{ followingNote: undefined },
			{ followingNote: opposite.followingNote },
			{ containerNote: undefined },
			{ containerNote: other.containerNote },
			{ criteria: undefined },
			{ criteria: other.criteria },
			{ submitObjects: ["generation.task"] as const },
			{ submitStatuses: undefined },
			{ prompt: { ...row.prompt, optional: true as const } },
		]) {
			const { contract, ...changed } = { ...row, ...edit };
			expect(klingFrameEvidenceProblem({ ...changed, contract })).not.toBeNull();
			const rehashed = createHash("sha256").update(canonicalJson(changed)).digest("hex");
			expect(klingFrameEvidenceProblem({ ...changed, contract: rehashed })).not.toBeNull();
		}
		const original = { ...guide };
		for (const edit of [{ model: "other" }, { source: other.source }, { disposition: "pending" }]) {
			try {
				Object.assign(guide, edit);
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			} finally {
				Object.assign(guide, original);
			}
		}
		try {
			inventory.text.push({ ...guide });
			expect(toapisVideoQueueRowFor(key)).toBeUndefined();
		} finally {
			inventory.text.pop();
		}

		const pins: { sha256: string }[] = [
			guide,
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
	}
});
