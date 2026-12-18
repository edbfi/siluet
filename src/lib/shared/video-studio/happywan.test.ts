import { expect, test } from "bun:test";
import { happyWanCandidates } from "../../server/providers/toapis/video/happywan";
import { derivedVideoWording } from "../../server/services/queue/derived-video/review";
import {
	unknownTotalAcceptance,
	unstatedCountDisclosure,
} from "../../server/services/queue/derived-video/review/toapis/disclosures";
import { happyWanComposers, isHappyWanKey } from "../media-catalog/happywan";
import type { VideoComposerRow } from "../media-catalog/queue-row";
import { toapisVideoRows } from "../media-catalog/toapis-video-rows";
import { createDerivedVideoDraft, validateDerivedVideoDraft } from "./derived-video";

const links = ["https://first.example.com/a?query=%2B#here", "https://last.example.com/b"];
const options = { duration: 5, resolution: "1080p", ratio: "16:9", audio: true, watermark: false };
const operations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
	"multimodal-reference-to-video",
];

test("only the eight reviewed HappyWan keys select a composer", () => {
	expect(happyWanComposers).toHaveLength(8);
	expect(toapisVideoRows.filter(({ key }) => isHappyWanKey(key))).toEqual(happyWanComposers);
	for (const model of ["happywan", "happywan-prime"]) {
		const rows = happyWanComposers.filter(({ key }) => key.model === model);
		expect(operations).toEqual(rows.map(({ key }) => key.operation));
		for (const { key } of rows) {
			expect(isHappyWanKey(key)).toBe(true);
			for (const change of [
				{ provider: "poyo" },
				{ model: `${model}-extra` },
				{ route: "POST /v1/videos" },
				{ operation: "last-frame-to-video" },
				{ operation: "video-edit" },
			])
				expect(isHappyWanKey({ ...key, ...change })).toBe(false);
		}
	}
});

function check(row: VideoComposerRow) {
	const draft = createDerivedVideoDraft(row, " view ", links, links);
	const valid = (changes: Record<string, unknown>) =>
		validateDerivedVideoDraft(row, { ...draft, ...changes }).ok;
	const accepts = (changes: Record<string, unknown>) =>
		valid({ options: { ...options, ...changes } });
	expect(draft.options).toEqual(options);
	expect(draft.frames).toEqual(row.frames && links.slice(0, operations.indexOf(row.key.operation)));
	expect(valid({})).toBe(true);
	expect(valid({ prompt: "  " })).toBe(!!row.frames || !!row.references);
	const astral = "🎥".repeat(25_000);
	expect(valid({ prompt: ` ${astral} ` })).toBe(true);
	expect(valid({ prompt: `${astral}a` })).toBe(false);
	expect(row.prompt.maxBytes).toBe(100_000);
	for (let duration = 2; duration <= 45; duration++) expect(accepts({ duration })).toBe(true);
	expect(accepts({ duration: -1 })).toBe(true);
	for (const duration of [-2, 0, 1, 46, 2.1, "-1", "2", null])
		expect(accepts({ duration })).toBe(false);
	for (const [field, value] of Object.entries(options)) {
		const rest = { ...options } as Record<string, unknown>;
		delete rest[field];
		expect(valid({ options: rest })).toBe(false);
		expect(accepts({ [field]: typeof value === "string" ? `${value} ` : String(value) })).toBe(
			false,
		);
	}
	expect(accepts({ ratio: "auto" })).toBe(false);
	for (const resolution of ["4K", "4k", "2160p"])
		for (const ratio of ["adaptive", "UHD", "DCI", "16:9"])
			expect(accepts({ ratio, resolution })).toBe(false);
	for (const dynamic_range of ["sdr", "hdr"]) expect(accepts({ dynamic_range })).toBe(false);
	expect(accepts({ audio: false, watermark: true })).toBe(true);
	for (const resolution of ["480p", "720p", "1080p"])
		for (const ratio of ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"])
			expect(accepts({ resolution, ratio })).toBe(true);
	expect(row.cells?.offered).toHaveLength(21);
	expect(row.cells?.held).toEqual([]);
	for (const wire of [
		"client_business_id",
		"callback_url",
		"trace_id",
		"seed",
		"prompt_extend",
		"negative_prompt",
		"metadata",
		"metadata.negative_prompt",
		"file",
		"link",
		"image_with_roles",
		"reference_images",
		"video_with_roles",
		"video_list",
		"audio_with_roles",
		"generate_audio",
		"aspect_ratio",
		"video_operation",
		"reference_task_type",
		"disable_nsfw",
		"output_format",
		"return_last_frame",
	]) {
		expect(accepts({ [wire]: "x" })).toBe(false);
		expect(valid({ [wire]: "x" })).toBe(false);
	}
	if (row.references) {
		const max = `${"https://images.example.com/".padEnd(2044, "x")}🎥`;
		const audio = "http://audio.example.com/take.wav?sig=z#keep";
		for (const length of [0, 1, 10, 11, 50, 51]) {
			const references = Array(length).fill(` ${max} `);
			for (const extra of [{}, { referenceAudio: audio }])
				expect(valid({ references, ...extra })).toBe(length > 0 && length <= 50);
		}
		expect(valid({ referenceAudio: ` ${max} ` })).toBe(true);
		for (const bad of [
			"",
			" ",
			`${max}x`,
			"https://localhost/a",
			"https://name@images.example.com/x",
			{ file: max },
			{ link: max },
			[audio],
			null,
		]) {
			expect(valid({ references: [links[0], bad] })).toBe(false);
			expect(valid({ referenceAudio: bad })).toBe(false);
		}
		expect(valid({ references: [audio] })).toBe(false);
		expect(valid({ referenceAudio: ` ${links[1]} ` })).toBe(false);
		expect(valid({ referenceVideo: audio })).toBe(false);
	}
	if (!draft.frames) {
		expect(valid({ frames: links })).toBe(false);
		return;
	}
	const tail = draft.frames.slice(1);
	const max = `${"https://first.example.com/".padEnd(2044, "x")}🎥`;
	expect(valid({ frames: [` ${max} `, ...tail] })).toBe(true);
	for (const bad of [
		`${max}y`,
		"",
		"http://first.example.com/image",
		"https://localhost/x",
		"https://user@first.example.com/x",
		{ url: links[0], role: "last_frame" },
		{ file: links[0] },
		{ link: links[0] },
	])
		expect(valid({ frames: [bad, ...tail] })).toBe(false);
	expect(valid({ frames: tail })).toBe(false);
	expect(valid({ frames: [...draft.frames, links[1]] })).toBe(false);
	expect(valid({ frames: [links[0], ` ${links[0]} `] })).toBe(false);
}
for (const row of happyWanComposers)
	test(`${row.key.model} ${row.key.operation} accepts only the documented subset`, () =>
		check(row));

const ratios = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
const expectedPixels = {
	"480p": ["854 × 480", "752 × 560", "640 × 640", "560 × 752", "480 × 854", "992 × 432"],
	"720p": ["1,280 × 720", "1,112 × 834", "960 × 960", "834 × 1,112", "720 × 1,280", "1,470 × 630"],
	"1080p": [
		"1,920 × 1,080",
		"1,664 × 1,248",
		"1,440 × 1,440",
		"1,248 × 1,664",
		"1,080 × 1,920",
		"2,206 × 946",
	],
};

for (const row of happyWanCandidates) {
	const { model, operation } = row.key;
	test(`${model} ${operation} Review binds the selected frame, charge risks and provider limits`, () => {
		for (const [resolution, sizes] of Object.entries(expectedPixels))
			for (const [index, size] of sizes.entries()) {
				const wording = derivedVideoWording(row, { resolution, ratio: ratios[index] });
				expect(wording.framing).toContain(size);
			}
		const wording = derivedVideoWording(row, { ...options, image_with_roles: links });
		expect(wording.samePath).toContain("HappyWan Standard");
		expect(wording.samePath).toContain(operation);
		expect(wording.samePath).toContain("2026-12-18");
		if (model === "happywan-prime")
			expect(wording.samePath).toMatch(/Prime was not tested individually/);
		expect(wording.evidence?.url).toContain("/happywan/generation");
		expect(wording.acceptance).toBe(unknownTotalAcceptance);
		const smart = derivedVideoWording(row, { ...options, duration: -1 });
		expect(smart.scalarOptions?.join(" ")).toMatch(
			/Smart.*ToAPIs chooses.*reserves credits.*45 seconds.*actual duration/i,
		);
		expect(smart.price).toBe(wording.price);
		expect(wording.scalarOptions?.join(" ")).not.toContain("Smart");
		expect(smart.acceptance).toBe(unknownTotalAcceptance);
		expect(wording.terms).toMatch(
			/one potentially billable submission.*no uploads.*no submission retries/i,
		);
		expect(wording.terms).toContain("Save");
		expect(wording.output).toContain(unstatedCountDisclosure);
		expect(wording.output).toContain("24 fps");
		expect(wording.routing).toMatch(/lost or unexpected reply.*charge/i);
		expect(wording.routing).toContain("no documented lookup");
		expect(wording.routing).toContain("never sends the request again");
		expect(wording.routing).toContain("truncate");
		expect(wording.d4.join(" ")).toContain("eligible accounts and regions");
		for (const phrase of [
			"45 seconds",
			"1 second",
			"64 MiB",
			"1,920 px",
			"2,073,600",
			"AVC SDR",
			"optional AAC-LC",
			"stays with ToAPIs",
		])
			expect(wording.save).toContain(phrase);
		expect(
			derivedVideoWording(row, { ...options, watermark: true }).scalarOptions?.join(" "),
		).toContain("watermark style");
		expect(JSON.stringify(wording)).not.toMatch(
			/fallback|Seedance|first\.example|last\.example|query=/i,
		);
		if (row.references) {
			for (const phrase of [
				"full links",
				"never opens",
				"30 MB",
				"GIF",
				"240–8,000",
				"8:1",
				"WAV",
				"MP3",
				"15 MB",
				"2–45",
				"silent",
				"unknown",
			])
				expect(wording.framing).toContain(phrase);
			expect(wording.framing).not.toMatch(/starting frame|adaptive/i);
		}
		if (row.frames) {
			for (const phrase of [
				"full links",
				"never opens",
				"adaptive",
				"crop or pad",
				"reference_images",
				"image_with_roles",
			])
				expect(wording.framing).toContain(phrase);
			if (model === "happywan" && operation === "first-frame-to-video")
				for (const phrase of [
					"JPEG",
					"JPG",
					"PNG",
					"opaque",
					"BMP",
					"WebP",
					"HEIC",
					"HEIF",
					"TIFF",
					"GIF",
					"first image",
					"30 MB",
					"240–8,000",
					"8:1",
				])
					expect(wording.framing).toContain(phrase);
		} else expect(wording.framing).not.toContain("adaptive");
	});
}
