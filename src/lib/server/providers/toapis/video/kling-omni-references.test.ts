import { expect, test } from "bun:test";
import { omniMarkerProblem } from "../../../../shared/media-catalog/toapis-kling-omni";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { toapisVideoQueueRowFor, videoEvidenceProblem } from "../video-rows";
import { contractDigest } from "./frame-evidence";
import { klingOmniReferenceBodyProblem } from "./kling-omni-frames";

const key = {
	provider: "toapis",
	model: "kling-v3-omni",
	operation: "image-reference-to-video",
	route: "POST /v1/videos/generations",
} as const;
const portrait = "https://example.com/portrait.jpg";
const prompt = "Make the person in <<<image_1>>> wave at the camera";

function referencesRow() {
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw Error("Missing Kling v3 Omni reference row");
	return row;
}

test("Omni references bind a local seven-image cap, explicit framing, recovery and same-ID MP4", () => {
	const row = referencesRow();
	expect(row).toMatchObject({
		key,
		d4: { d4: "open-absent" },
		references: {
			min: 1,
			max: 7,
			documentedMax: null,
			localMax: 0,
			wire: "metadata.image_list",
			order: { promised: true },
			hint: { template: "<<<image_{n}>>>", first: 1 },
		},
		submitObjects: ["video", "generation.task"],
		countNote: { key, reviewed: "2026-12-21" },
		framingNote: { key, reviewed: "2026-12-21" },
		mediaNote: { key, reviewed: "2026-12-21" },
		recoveryNote: { key, reviewed: "2026-12-21" },
		save: { seconds: 15 },
		formats: ["mp4"],
		rateKey: null,
	});
	expect(row.frames).toBeUndefined();
	const frame = toapisVideoQueueRowFor({ ...key, operation: "first-frame-to-video" });
	expect(row.containerNote?.record).toEqual(frame?.containerNote?.record);
	if (!row.references) throw Error(key.model);
	for (const change of [
		{ countNote: frame?.countNote },
		{ framingNote: undefined },
		{ mediaNote: undefined },
		{ recoveryNote: undefined },
		{ containerNote: undefined },
		{ submitObjects: ["generation.task"] as const },
		{ references: { ...row.references, documentedMax: 7 } },
		{ references: { ...row.references, max: 8 } },
		{ references: { ...row.references, wire: "image_urls" as const } },
		{ references: { ...row.references, localMax: 1 } },
	]) {
		const { contract, ...descriptor } = { ...row, ...change };
		for (const pin of [contract, contractDigest(descriptor)])
			expect(videoEvidenceProblem({ ...descriptor, contract: pin })).toBeTruthy();
	}
});

function* omniSettings() {
	for (const mode of ["std", "pro", "4k"])
		for (const aspect_ratio of ["16:9", "9:16", "1:1"])
			for (let duration = 3; duration <= 15; duration++)
				for (const audio of [false, true])
					for (const watermark of [false, true])
						yield { duration, mode, aspect_ratio, audio, watermark };
}

test("Omni references keep the guide's untyped list on every offered choice and hold 4k", () => {
	const row = referencesRow();
	const draft = createDerivedVideoDraft(row, prompt);
	expect(draft.references).toEqual([""]);
	expect(draft.options).toEqual({
		duration: 5,
		mode: "pro",
		aspect_ratio: "16:9",
		audio: false,
		watermark: false,
	});
	for (const options of omniSettings()) {
		for (const negative_prompt of [undefined, "Motion blur"]) {
			const result = validateDerivedVideoDraft(row, {
				...draft,
				references: [portrait],
				options: negative_prompt
					? { ...options, "metadata.negative_prompt": negative_prompt }
					: options,
			});
			expect(result.ok).toBe(options.mode !== "4k");
			if (!result.ok) continue;
			const body = buildToapisDerivedVideoBody(row, result.draft);
			const image_list = [{ image_url: portrait }];
			expect(JSON.stringify(body)).toBe(
				JSON.stringify({
					...options,
					disable_nsfw: false,
					model: "kling-v3-omni",
					prompt,
					metadata: negative_prompt ? { image_list, negative_prompt } : { image_list },
				}),
			);
			expect(klingOmniReferenceBodyProblem(body, result.draft)).toBeFalse();
		}
	}
});

test("Omni references preserve repeated positions, aliases and independent negative text", () => {
	const row = referencesRow();
	const url = "http://example.org/street.png?token=1%2B2#crop";
	const references = [url, portrait, portrait, url, portrait, url, portrait];
	const prompt = `Use {{image_1}} [[image_2]] \${image_3} <<<image_4>>> {{image_2}} [[image_5]] {{image_6}} <<<image_7>>>`;
	const negative_prompt = "Hide <<<video_1>>> and [[image_8]]";
	const options = { duration: 15, mode: "std", aspect_ratio: "9:16", audio: true, watermark: true };
	const draft = {
		model: key.model,
		operation: key.operation,
		prompt: ` ${prompt} `,
		references: references.map((link) => ` ${link} `),
		options: { ...options, "metadata.negative_prompt": ` ${negative_prompt} ` },
	};
	const valid = validateDerivedVideoDraft(row, draft);
	if (!valid.ok) throw Error(JSON.stringify(valid.errors));
	const body = buildToapisDerivedVideoBody(row, valid.draft);
	const image_list = [
		{ image_url: url },
		{ image_url: portrait },
		{ image_url: portrait },
		{ image_url: url },
		{ image_url: portrait },
		{ image_url: url },
		{ image_url: portrait },
	];
	const metadata = { image_list, negative_prompt };
	expect(JSON.stringify(body)).toBe(
		JSON.stringify({
			...options,
			disable_nsfw: false,
			model: "kling-v3-omni",
			prompt,
			metadata,
		}),
	);
	expect(klingOmniReferenceBodyProblem(body, valid.draft)).toBeFalse();
	expect(estimateDerivedPrice({}, row, body, 0)).toMatchObject({ reason: "unsupported-model" });
	for (const patch of [
		{ image_list },
		{ reference_images: references },
		{ image_urls: references },
		{ image_with_roles: [{ url, role: "reference_image" }] },
		{ video_list: [{ video_url: url }] },
		{ multi_shot: true },
		{ metadata: { image_list } },
		{ metadata: { ...metadata, element_list: [{ element_id: 3 }] } },
		{ metadata: { ...metadata, image_list: image_list.toReversed() } },
		{
			metadata: {
				...metadata,
				image_list: [{ image_url: url, type: "first_frame" }, ...image_list.slice(1)],
			},
		},
	])
		expect(klingOmniReferenceBodyProblem({ ...body, ...patch }, valid.draft)).toBeTrue();
	for (const edit of [
		{ prompt: `${prompt}\ud800` },
		{ references: [...references.slice(0, 6), `${portrait}?sig=\ud800`] },
		{ options: { ...options, "metadata.negative_prompt": "blur\ud800" } },
		{ references: [], prompt: "No images" },
		{ references: [...references, url], prompt: `${prompt} {{image_8}}` },
		{ references: [{ image_url: portrait }] },
		{ references: ["file:///tmp/image.png", ...references.slice(1)] },
		{ frames: [portrait] },
		{ referenceVideo: url },
		{ referenceAudio: url },
		{ options: { ...options, multi_shot: true } },
		{ options: { ...options, metadata } },
	])
		expect(validateDerivedVideoDraft(row, { ...draft, ...edit }).ok).toBeFalse();
});

test("Omni references enforce the link byte limit per position and omit blank negative text", () => {
	const row = referencesRow();
	const url = `${portrait}?`.padEnd(2048, "x");
	const draft = createDerivedVideoDraft(row, "{{image_1}} then [[image_2]]", undefined, [url, url]);
	draft.options["metadata.negative_prompt"] = "  ";
	const valid = validateDerivedVideoDraft(row, draft);
	if (!valid.ok) throw Error(JSON.stringify(valid.errors));
	expect(buildToapisDerivedVideoBody(row, valid.draft).metadata).toEqual({
		image_list: [{ image_url: url }, { image_url: url }],
	});
	const tooLong = `${url.slice(0, -1)}é`;
	for (const references of [
		[tooLong, url],
		[url, tooLong],
	])
		expect(validateDerivedVideoDraft(row, { ...draft, references }).ok).toBeFalse();
});

test("Omni references reject malformed, absent or out-of-order markers through position seven", () => {
	const row = referencesRow();
	const six = "{{image_1}} [[image_2]] <<<image_3>>> {{image_4}} {{image_5}} [[image_6]]";
	const valid = `${six} <<<image_7>>>`;
	const draft = createDerivedVideoDraft(row, valid, undefined, Array(7).fill(portrait));
	expect(validateDerivedVideoDraft(row, draft).ok).toBeTrue();
	for (const invalid of [
		six,
		`${six.replace("image_5", "image_7")} {{image_5}}`,
		valid.replace("image_7", "image_8"),
		...[
			"[[image_0]]",
			"{{image_07}}",
			"<<<Image_7>>>",
			"{{image_7]]",
			"[[video_7]]",
			"{{element_7}}",
			"[[image_99999999999999999999]]",
		].map((marker) => `${valid} ${marker}`),
	])
		expect(validateDerivedVideoDraft(row, { ...draft, prompt: invalid })).toMatchObject({
			ok: false,
			errors: { prompt: expect.any(String) },
		});
});

test("Omni frame marker errors use the starting and ending frame labels", () => {
	expect(omniMarkerProblem("pan", 1, true)).toBe("Insert the starting frame marker.");
	expect(omniMarkerProblem("{{image_1}}", 2, true)).toBe(
		"Insert the ending frame marker after the starting frame.",
	);
	expect(omniMarkerProblem("{{image_2}}", 2, true)).toBe("Mention the starting frame first.");
	expect(omniMarkerProblem("{{image_3}}", 2, true)).toBe("No frame matches image_3.");
});
