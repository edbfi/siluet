import { expect, test } from "bun:test";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { errorGuide } from "../error-guide";
import { createToapisVideo } from "../video";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { contractDigest } from "./frame-evidence";
import { viduEvidenceProblem, viduFrameBodyProblem, viduFrameCandidates } from "./vidu-frames";

const start = "first-frame-to-video";
const pair = "first-and-last-frame-to-video";
const first = "https://start.example.org/x?sig=private%2B#crop";
const last = "https://end.example.org/y?sig=hidden";
for (const model of ["viduq3-pro", "viduq3-turbo"] as const) {
	for (const operation of [start, pair] as const) {
		test(`${model} ${operation} defaults to 720p and rejects unsupported framing`, () => {
			const key = {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation,
			} as const;
			const row = toapisVideoQueueRowFor(key);
			expect(row).toBeDefined();
			if (!row) throw Error(model);
			const frames = operation === start ? [first] : [first, last];
			const draft = createDerivedVideoDraft(row, "boat", frames);
			expect(draft.options).toEqual({
				duration: 5,
				resolution: "720p",
				aspect_ratio: "16:9",
				audio: true,
			});
			for (const change of [
				{ resolution: "480p" },
				{ aspect_ratio: "auto" },
				{ aspect_ratio: "adaptive" },
			]) {
				const options = { ...draft.options, ...change };
				expect(validateDerivedVideoDraft(row, { ...draft, options }).ok).toBeFalse();
			}
		});
	}
}

test("links, scalars and aliases are checked before accepting a Vidu frame submission", async () => {
	const adapter = createToapisVideo(async () =>
		Response.json({ error: { code: "invalid_private_assets" } }, { status: 400 }),
	);
	for (const row of viduFrameCandidates) {
		const pair = row.frames.length === 2;
		const frames = pair ? [first, last] : [first];
		const prompt = "🌊".repeat(5000);
		const draft = createDerivedVideoDraft(row, prompt, frames);
		const valid = (change: Record<string, unknown>) =>
			validateDerivedVideoDraft(row, { ...draft, ...change });
		const maxUrl = first + "a".repeat(2048 - first.length);
		const frame = (url: string) => [url, ...frames.slice(1)];
		expect(valid({ frames: frame(` ${maxUrl} `) }).ok).toBeTrue();
		for (const value of [
			[],
			[first, last, first],
			pair ? [first] : [first, last],
			["", last],
			[first, ` ${first} `],
			frame(`${maxUrl.slice(0, -1)}é`),
			frame("http://public.example.org/a"),
			frame("https://127.0.0.1/a"),
			frame("file:///local"),
			frame("https://u:p@public.example.org/a"),
		])
			expect(valid({ frames: value }).ok).toBeFalse();
		for (const value of ["  ", `${prompt}a`]) expect(valid({ prompt: value }).ok).toBeFalse();
		for (const seed of [0, -1, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])
			expect(valid({ options: { ...draft.options, seed } }).ok).toBeTrue();
		const accepted = valid({ prompt: ` ${prompt} `, frames: frames.map((url) => ` ${url} `) });
		if (!accepted.ok) throw Error(row.key.model);
		const body = buildToapisDerivedVideoBody(row, accepted.draft);
		expect(accepted.draft).toEqual(draft);
		expect(await adapter.submit("fixture", body, null)).toMatchObject({
			kind: "rejected",
			reason: "media-input",
		});
		const changes = [
			{ seed: 2 ** 53 },
			{ seed: 1.5 },
			{ duration: 0 },
			{ duration: 17 },
			{ duration: 1.5 },
			{ audio: 1 },
			{ metadata: { off_peak: true } },
			{ off_peak: true },
			{ disable_nsfw: true },
			{ generate_audio: true },
			{ size: "1:1" },
			{ image: first },
			{ image_urls: [] },
			{ images: frames },
			{ reference_images: frames },
			{ image_with_roles: [] },
			{ video_urls: frames },
			{ callback_url: first },
			{ client_business_id: "bad" },
			{ client_request_id: "bad" },
		];
		for (const edit of changes) {
			expect(valid({ options: { ...draft.options, ...edit } }).ok).toBeFalse();
			const changed: Record<string, unknown> & { model: string } = { ...body, ...edit };
			expect(viduFrameBodyProblem(row, changed, draft)).toBeTrue();
			expect(await adapter.submit("fixture", changed, null)).toEqual({ kind: "unknown" });
		}
	}
});

test("each Vidu descriptor independently binds its evidence, including after recomputing a digest", () => {
	expect(viduFrameCandidates).toHaveLength(4);
	for (const row of viduFrameCandidates) {
		const { key, contract, ...rest } = row;
		const other = viduFrameCandidates.find((r) => r.key.model !== key.model);
		const sibling = viduFrameCandidates.find(
			(r) => r.key.model === key.model && r.key.operation !== key.operation,
		);
		if (!other || !sibling) throw Error(key.model);
		for (const edit of [
			{ catalog: other.contract },
			{ errors: other.contract },
			{ page: undefined },
			{ save: undefined },
			{ countNote: sibling.countNote },
			{ recoveryNote: sibling.recoveryNote },
			{ framingNote: sibling.framingNote },
			{ containerNote: other.containerNote },
			{ frames: sibling.frames },
			{ recovery: undefined },
			{ fields: [] },
			{ localFrames: true as const },
		]) {
			const changed = { key, ...rest, ...edit };
			for (const digest of [contract, contractDigest(changed)])
				expect(viduEvidenceProblem({ ...changed, contract: digest })).not.toBeNull();
		}
		const guide = inventory.text.find((entry) => entry.model === key.model);
		if (!guide?.sha256) throw Error(key.model);
		const pins: { sha256: string }[] = [guide, sources.pages.catalog, videoStatusGuide, errorGuide];
		for (const pin of pins) {
			const previous = pin.sha256;
			try {
				pin.sha256 = "a".repeat(64);
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			} finally {
				pin.sha256 = previous;
			}
		}
	}
	for (const model of ["viduq3", "viduq3-pro-fast"])
		expect(toapisVideoQueueRowFor({ ...viduFrameCandidates[0].key, model })).toBeUndefined();
});

test("every metadata descriptor binds its exact modes, omissions, paths and exclusions", () => {
	for (const model of ["viduq3-pro", "viduq3-turbo"]) {
		for (const operation of ["text-to-video", start, pair] as const) {
			const key = {
				provider: "toapis",
				route: "POST /v1/videos/generations",
				model,
				operation,
			} as const;
			const row = toapisVideoQueueRowFor(key);
			if (!row) throw Error(model);
			const { contract, ...rest } = row;
			expect(viduEvidenceProblem(row)).toBeNull();
			const stale = viduEvidenceProblem(row, "0".repeat(64));
			if (operation === "text-to-video") expect(stale).not.toBeNull();
			else expect(stale).toBe("Vidu Q3 requests require current evidence for this operation.");
			const settings = row.fields.filter((field) => field.wire.startsWith("metadata."));
			expect(settings.map((field) => field.wire)).toEqual([
				"metadata.movement_amplitude",
				"metadata.audio_type",
			]);
			const recorded = row.recorded ?? [];
			for (const wire of ["metadata.subjects", "metadata.videos"]) {
				expect(recorded.find((field) => field.wire === wire)?.reason).toBe("not this model");
			}
			for (const edit of [
				{ recorded: recorded.filter((field) => field.wire !== "metadata.subjects") },
				{ recorded: [...recorded, ...recorded] },
				{
					recorded: recorded.map((field) =>
						field.wire === "metadata.videos" ? { ...field, reason: "held" as const } : field,
					),
				},
				{ key: { ...key, model: "viduq3" } },
				{ key: { ...key, operation: operation === start ? pair : start } as const },
				{ fixed: { disable_nsfw: true } },
				{ combinations: [] },
				{ countNote: null },
				{ containerNote: null },
				{ fields: row.fields.filter((field) => !settings.includes(field)) },
				{ fields: [...row.fields, ...settings] },
				{
					combinations: [
						{ when: { audio: false }, refuses: { "metadata.movement_amplitude": ["large"] } },
					],
				},
				...settings.flatMap((field) =>
					[
						{ values: ["auto"] },
						{ optional: undefined },
						{ omitted: "unknown" },
						{ kind: "boolean" as const },
						{ wire: "metadata.motion" },
					].map((change) => ({
						fields: row.fields.map((current) =>
							current === field ? { ...current, ...change } : current,
						),
					})),
				),
			]) {
				const descriptor = { ...rest, ...edit };
				for (const digest of [contract, contractDigest(descriptor)])
					expect(viduEvidenceProblem({ ...descriptor, contract: digest })).not.toBeNull();
			}
			const guide = inventory.text.find((entry) => entry.model === model);
			if (!guide) throw Error(model);
			inventory.text.push(guide);
			try {
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			} finally {
				inventory.text.pop();
			}
		}
	}
});

test("only exact Vidu metadata allows a task-free asset refusal", async () => {
	const adapter = createToapisVideo(async () =>
		Response.json({ error: { code: "invalid_private_assets" } }, { status: 400 }),
	);
	for (const row of viduFrameCandidates) {
		const draft = createDerivedVideoDraft(
			row,
			"boat",
			row.frames.length === 1 ? [first] : [first, last],
		);
		const selected = {
			...draft,
			options: {
				...draft.options,
				"metadata.movement_amplitude": "auto",
				"metadata.audio_type": "all",
			},
		};
		const body = buildToapisDerivedVideoBody(row, selected);
		const invalidOptions: (typeof draft.options)[] = [
			{ audio: false },
			{ payload: first },
			{ movement_amplitude: "auto" },
			{ audio_type: "all" },
			{ callback_url: first },
		];
		for (const invalid of invalidOptions) {
			expect(
				viduFrameBodyProblem(
					row,
					{ ...body, ...invalid },
					{ ...selected, options: { ...selected.options, ...invalid } },
				),
			).toBeTrue();
		}
		expect(viduFrameBodyProblem(row, body, selected)).toBeFalse();
		expect(await adapter.submit("fixture", body, null)).toMatchObject({
			kind: "rejected",
			reason: "media-input",
		});
		for (const edit of [
			{ metadata: {} },
			{ metadata: null },
			{ metadata: [] },
			{ metadata: { movement_amplitude: "AUTO" } },
			{ audio: false },
			{ metadata: { audio_type: "sound_effect_only" } },
			{ "metadata.audio_type": "all" },
			{ audio_type: "all" },
			{ "metadata.movement_amplitude": "auto" },
			{ movement_amplitude: "auto" },
			...[
				"subjects",
				"videos",
				"payload",
				"callback_url",
				"bgm",
				"auto_subjects",
				"off_peak",
				"voice_id",
				"extra.movement_amplitude",
			].map((wire) => ({ metadata: { movement_amplitude: "auto", [wire]: true } })),
		]) {
			const invalid = { ...body, ...edit };
			expect(viduFrameBodyProblem(row, invalid, selected)).toBeTrue();
			expect(await adapter.submit("fixture", invalid, null)).toEqual({ kind: "unknown" });
		}
	}
});
