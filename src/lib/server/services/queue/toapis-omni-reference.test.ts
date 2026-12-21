import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import * as videoQueue from "../../../shared/media-catalog/video-queue";
import { unknownVideoPriceAcceptance } from "../../../shared/video-studio/seedance-review";
import { openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import { fieldSnapshot } from "../prompts/snapshot";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import { prepareVideoComposer } from "../video-studio/composer";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
	resolveQueueVideo,
} from "./derived-video";
import { reviewVideo, seedVideoAccess } from "./toapis-video.fixture";

const model = "kling-v3-omni";
const operation = "image-reference-to-video";
const operationKey = { provider: "toapis", route: "POST /v1/videos/generations", model, operation };
const prompt = "Follow {{image_1}} past [[image_2]] to <<<image_3>>>";
const negative = "Avoid violet streaks https://hide.example.net/?sig=z";
const links = ["http://a.example.net/path?sig=x#crop", "https://b.example.net/path?sig=y"];
const references = [...links, links[0]];
const options = {
	duration: 13,
	mode: "std",
	aspect_ratio: "9:16",
	audio: true,
	watermark: true,
	"metadata.negative_prompt": negative,
};
const request = {
	operationKey,
	draft: { model, operation, prompt, references, options },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
};

test("Omni Queue parses only one to seven image links and no frame roles", () => {
	for (const action of ["review", "submit"] as const) {
		const parse = (patch: object) =>
			parseDerivedVideoRequest({ ...request, draft: { ...request.draft, ...patch } }, action);
		for (const count of [0, 1, 2, 7, 8])
			expect(!!parse({ references: Array(count).fill(links[0]) })).toBe(count >= 1 && count <= 7);
		expect(parse({ frames: [links[0]] })).toBeNull();
		expect(parse({ references: [{ image_url: links[0], type: "first_frame" }] })).toBeNull();
	}
});

test("Omni Review signs each untyped reference position and both prompts before consent", async () => {
	const directory = await createOwnerDirectory();
	const db = await openInstallation(directory);
	try {
		await seedVideoAccess(db, "fixture", Date.now(), [model]);
		const queue = await createDerivedVideoQueue(
			db,
			createVideoAccess(db, providerStore(db)),
			async () => {
				throw Error("Unexpected dispatch");
			},
		);
		const { reviewed, click } = await reviewVideo(queue, request);
		expect(reviewed).toMatchObject({
			access: { state: "listed" },
			blockers: [],
			quote: { status: "unknown" },
			requiresConsent: true,
			acceptUnknown: false,
			requiresAcknowledgement: false,
			frames: [],
			references: [
				"Reference image 1 · a.example.net",
				"Reference image 2 · b.example.net",
				"Reference image 3 · a.example.net",
			],
			preview: {
				prompt: "[Prompt hidden]",
				client_business_id: "[Siluet assigns a correlation ID at Queue]",
			},
			wording: { acceptance: unknownVideoPriceAcceptance, d4: [d4Disclosure("toapis")] },
		});
		expect(reviewed.preview).toHaveProperty("metadata", {
			negative_prompt: "[Negative prompt hidden]",
			image_list: [1, 2, 3].map((n) => ({ image_url: `[Reference image ${n} URL hidden]` })),
		});
		expect(JSON.stringify(reviewed)).not.toMatch(/sig=|#crop|hide\.example/);
		const { wording } = reviewed;
		expect(wording.samePath).toMatch(
			/Reference images.*13 seconds.*std \(720p\).*9:16.*Audio is on.*Sound rate/,
		);
		expect(wording.scalarOptions?.join(" ")).toMatch(
			/Watermark is on.*Avoid violet streaks \[URL hidden\]/,
		);
		expect(wording.framing).toMatch(
			/without assigning a frame role.*first mention.*seven.*no maximum.*repeat.*without a type/,
		);
		expect(wording.routing).toMatch(
			/ordered public images and recovery.*Seedance 2.5 Ext.*individually through Save.*live submission.*2026-12-09.*642f5631.*toapis\.com.*api\.toapis\.com.*Check submission/,
		);
		expect(wording.references?.join(" ")).toMatch(
			/JPEG or PNG.*300 px.*2:5 to 5:2.*10 MB.*full links.*never opens/,
		);
		expect(wording.output).toContain(
			"With zero or multiple clips, there is no Save or provider link",
		);
		expect(wording.save).toContain("15 seconds");
		const omitted = await reviewVideo(queue, {
			...request,
			draft: { ...request.draft, options: { ...options, "metadata.negative_prompt": "  " } },
		});
		expect(omitted.reviewed.wording.scalarOptions?.join(" ")).toContain("Negative prompt omitted");
		expect(omitted.reviewed.preview).not.toHaveProperty("metadata.negative_prompt");
		expect(await queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		for (const edit of [
			{ prompt: `${prompt} now` },
			{ references: [links[1], links[0], links[0]] },
			{ references: references.with(2, links[0].replace("#crop", "#new")) },
			...Object.entries({
				duration: 12,
				mode: "pro",
				aspect_ratio: "1:1",
				audio: false,
				watermark: false,
				"metadata.negative_prompt": `${negative}!`,
			}).map(([name, value]) => ({ options: { ...options, [name]: value } })),
		])
			expect(await queue.submit("owner", { ...click, draft: { ...click.draft, ...edit } })).toEqual(
				{ error: "invalid" },
			);
	} finally {
		await db.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Omni Run again restores the two texts and choices without links only while the evidence holds", () => {
	const parsed = parseDerivedVideoRequest(request);
	const resolved = parsed && resolveQueueVideo(parsed, derivedVideoRows);
	if (!resolved) throw Error("Missing Omni reference request");
	const saved = fieldSnapshot(
		"video",
		resolved.row.key,
		resolved.body,
		resolved.options,
		resolved.row.fields,
	);
	expect(saved.prompt).toBe(prompt);
	const restored = videoPrefill(saved.draft, prompt);
	expect(restored).toMatchObject({ derived: operationKey, draft: { prompt }, options });
	expect(restored).not.toHaveProperty("references");
	expect(restored.draft).not.toHaveProperty("references");
	expect(JSON.stringify([saved, restored])).not.toContain("/path?");
	const page = inventory.text.find((entry) => entry.model === model);
	if (!page) throw Error(model);
	const digest = page.sha256;
	try {
		page.sha256 = "0".repeat(64);
		const held = videoPrefill(saved.draft, prompt);
		expect(held).not.toHaveProperty("derived");
		expect(held.message).toContain("on hold");
		expect(
			prepareVideoComposer(videoQueue, null).operationHolds.some(
				(hold) => hold.model === model && hold.operations.includes(operation),
			),
		).toBe(true);
	} finally {
		page.sha256 = digest;
	}
});
