import { expect, test } from "bun:test";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { queueEvidenceProblem } from "../../../../shared/media-catalog/filtering";
import type { VideoQueueOperation } from "../../../../shared/media-catalog/queue-row";
import { videoQueueRowFor } from "../../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { derivedVideoWording } from "../../../services/queue/derived-video/review";
import { unstatedCountDisclosure } from "../../../services/queue/derived-video/review/toapis/disclosures";
import { errorGuide } from "../error-guide";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { magiBodyProblem, magiCandidates, magiEvidenceProblem } from "./magi";

const first = "https://first.example.org/image.jpg?sig=%2b+x#one";
const last = "https://last.example.org/f.png?x=%2F#two";
const page = "28e6d67afe16661511ff714f1ef85beb2a4c4a84513d94a248c05cbd1612c8a3";
const key = (operation: VideoQueueOperation) =>
	({
		provider: "toapis",
		model: "magi-2",
		route: "POST /v1/videos/generations",
		operation,
	}) as const;
const operations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
] as const;
const acknowledgement =
	"ToAPIs allows only the fields listed for MAGI-2. Siluet sends this request without disable_nsfw. Filtering is up to ToAPIs. I understand.";

test("MAGI-2 pins close every new claim and the acknowledgement grants no other operation", () => {
	const generation = inventory.text.find((row) => row.model === "magi-2");
	if (!generation?.sha256) throw Error("Missing MAGI-2 page");
	const pins: { sha256: string }[] = [
		generation,
		sources.pages.catalog,
		videoStatusGuide,
		errorGuide,
	];
	for (const source of pins) {
		const previous = source.sha256;
		try {
			source.sha256 = "a".repeat(64);
			for (const operation of operations)
				expect(toapisVideoQueueRowFor(key(operation))).toBeUndefined();
		} finally {
			source.sha256 = previous;
		}
	}
	const held = key("multimodal-reference-to-video");
	expect(videoQueueRowFor(held)).toBeUndefined();
	expect(toapisVideoQueueRowFor(held)).toBeUndefined();
	expect(
		queueEvidenceProblem(
			{ d4: "closed-absent", closedBy: "api" },
			"toapis",
			[acknowledgement],
			held,
		),
	).toBeString();
});

for (const [slots, operation] of operations.entries()) {
	test(`MAGI-2 ${operation} exposes only the intended controls and signs its own evidence`, () => {
		const row = toapisVideoQueueRowFor(key(operation));
		const composer = videoQueueRowFor(key(operation));
		if (!row || !composer) throw Error("Missing reviewed MAGI-2 operation");
		expect(row).toMatchObject({
			key: key(operation),
			page: { accessed: "2026-12-14", sha256: page },
			count: null,
			countNote: { key: key(operation), page, statusGuide: videoStatusGuide.sha256 },
			d4: { d4: "closed-absent", closedBy: "api" },
			save: { seconds: 30, basis: "provider" },
		});
		if (slots) expect(row).toMatchObject({ ratioNote: { key: key(operation), page } });
		expect(composer).not.toHaveProperty("localFrames");
		const draft = createDerivedVideoDraft(composer, "  Boat  ", [first, last]);
		expect(draft.options).toEqual({ duration: 5, aspect_ratio: "16:9", generate_audio: true });
		const body = {
			model: "magi-2",
			video_generation_mode: slots ? "first_frame_image_to_video" : "text_to_video",
			prompt: "Boat",
			duration: 5,
			resolution: "1080p",
			aspect_ratio: "16:9",
			generate_audio: true,
			...(slots > 0 && { image_urls: [first] }),
			...(slots === 2 && { last_frame_url: last }),
		};
		const quote = (change: Record<string, unknown> = {}) =>
			estimateDerivedPrice({}, row, { ...body, ...change }, Date.now());
		expect(quote()).toEqual({ status: "unknown", reason: "unsupported-model", maxAttempts: 1 });
		for (const change of [
			{ model: "seedance-2-mini" },
			{ video_generation_mode: "reference_to_video" },
			{ image_with_roles: [] },
			{ video_urls: [last] },
			{ audio_urls: [] },
			{ image_urls: [] },
			{ image_urls: [first, last] },
			{ image_urls: ["http://first.example.org/image.jpg"] },
			{ image_urls: [` ${first}`] },
			{ last_frame_url: first },
			...(slots === 2 ? [{ last_frame_url: undefined }, { last_frame_url: "bad" }] : []),
		])
			expect(quote(change)).toMatchObject({ status: "unknown", reason: "unsupported-input" });
		const limit = "🎬".repeat(8000);
		const url = `${first + "x".repeat(2048 - first.length - 4)}🎬`;
		for (const value of [composer, row]) {
			const valid = (change: object) =>
				validateDerivedVideoDraft(value, { ...draft, ...change }).ok;
			const accepts = (options: object) => valid({ options: { ...draft.options, ...options } });
			for (const aspect_ratio of ["16:9", "4:3", "1:1", "3:4", "9:16"])
				expect(accepts({ aspect_ratio })).toBe(true);
			for (const aspect_ratio of ["21:9", "auto", ""])
				expect(accepts({ aspect_ratio })).toBe(false);
			for (const duration of [4, 30]) expect(accepts({ duration })).toBe(true);
			for (const duration of [3, 31, 4.5, "5"]) expect(accepts({ duration })).toBe(false);
			for (const seed of [-0, 0, 2147483647]) expect(accepts({ seed })).toBe(true);
			for (const seed of [-1, 2147483648, 1.2, "0"]) expect(accepts({ seed })).toBe(false);
			expect(valid({ prompt: ` ${limit} ` })).toBe(true);
			for (const prompt of [" ", `${limit}x`]) expect(valid({ prompt })).toBe(false);
			for (const wire of [
				"n",
				"resolution",
				"video_generation_mode",
				"disable_nsfw",
				"seed_mode",
				"seconds",
				"metadata",
				"client_business_id",
				"callback_url",
				"webhook",
				"video_urls",
				"image_urls",
				"last_frame_url",
				"image_with_roles",
				"audio_urls",
			])
				expect(accepts({ [wire]: 1 })).toBe(false);
			if (slots) {
				const links = (link: string) => [link, last].slice(0, slots);
				expect(valid({ frames: links(` ${url} `) })).toBe(true);
				for (const link of [
					`${url}x`,
					"",
					first.replace("https:", "http:"),
					"https://localhost/a",
					"file:///tmp/x",
					"data:image/png;base64,AAAA",
				])
					expect(valid({ frames: links(link) })).toBe(false);
			}
			for (const frames of [[], [first, first], [first, last, first]])
				expect(valid({ frames })).toBe(false);
		}
		const result = validateDerivedVideoDraft(row, draft);
		if (!result.ok) throw Error("Rejected canonical MAGI-2 draft");
		expect(buildToapisDerivedVideoBody(row, result.draft)).toEqual(body);
		const serialized = JSON.parse(JSON.stringify({ ...body, seed: 0, generate_audio: false }));
		const reviewed = {
			...result.draft,
			options: { ...result.draft.options, seed: 0, generate_audio: false },
		};
		expect(magiBodyProblem(row, serialized, reviewed)).toBe(false);
		const negativeZero = { ...reviewed, options: { ...reviewed.options, seed: -0 } };
		expect(magiBodyProblem(row, buildToapisDerivedVideoBody(row, negativeZero), negativeZero)).toBe(
			false,
		);
		expect(magiBodyProblem(row, { ...serialized, seed: 1 }, negativeZero)).toBe(true);
		for (const extra of [
			{ seed: null },
			{ duration: 7 },
			{ aspect_ratio: "9:16" },
			{ image_urls: [last], last_frame_url: first },
			{ duration: "5" },
			{ video_generation_mode: "reference_to_video" },
			{ model: "magi2" },
			{ prompt: " Boat " },
			{ resolution: "720p" },
			{ generate_audio: 0 },
			{ image_urls: [] },
			{ image_urls: [first, last] },
			{ last_frame_url: slots === 2 ? first : last },
			{ client_business_id: "chosen" },
			{ n: 1 },
			{ video_urls: [] },
			{ audio_urls: [] },
			{ disable_nsfw: false },
			{ webhook: "" },
			{ callback_url: "" },
			{ metadata: {} },
			{ input: body },
		])
			expect(magiBodyProblem(row, { ...serialized, ...extra }, reviewed)).toBe(true);
		const wording = derivedVideoWording(row, { ...body, seed: 0 });
		expect(wording.d4).toEqual([acknowledgement]);
		expect(wording.output).toContain(unstatedCountDisclosure);
		expect(wording.samePath).toContain(page);
		expect(wording.samePath).toContain("2026-12-14");
		expect(wording.samePath).toContain("MAGI-2");
		if (slots === 1) expect(wording.samePath).toContain("not tested individually");
		expect(wording.routing).toContain("model fallback");
		expect(wording.routing).toContain("repeatability");
		expect(wording.selection).toBe("Selected output · 1080p · 16:9");
		expect(wording.framing).not.toContain("1080p at");
		expect(wording.framing).not.toMatch(/×|dimensions|unknown/i);
		expect(wording.framing).toContain("64 MiB, 1,920 px per edge and 2,073,600 total pixels");
		expect(wording.framing?.includes("Match the starting frame")).toBe(slots > 0);
		expect(wording.save).toContain("30 seconds");
		expect(wording.price).toContain("per generated second");
		expect(wording.price).toContain("same billing rules apply to all modes");
		expect(wording.price).toContain("reference media are not billed separately");
		expect(wording.price).not.toContain("same rates");
		expect(JSON.stringify(wording)).not.toContain("example.org");
	});
}

test("the frame ratio evidence cannot move between MAGI-2 operations", () => {
	const [text, start, pair] = magiCandidates;
	expect(text.ratioNote).toBeUndefined();
	for (const [row, other] of [
		[start, pair],
		[pair, start],
	]) {
		const { ratioNote, ...without } = row;
		expect(ratioNote?.lines).toEqual([25, 26, 72, 80]);
		expect(magiEvidenceProblem(without)).toBeString();
		expect(magiEvidenceProblem({ ...row, ratioNote: other.ratioNote } as typeof row)).toBeString();
	}
});
