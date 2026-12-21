import { expect, test } from "bun:test";
import { flashEditOperation, seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { localMp4Send, measuredClip, parseLocalMp4 } from "./local-mp4";

const stage = {
	mime: "video/mp4",
	transform: "none",
	size: 50000000,
	draft: crypto.randomUUID(),
	handle: crypto.randomUUID(),
	digest: "d".repeat(64),
	generation: 1,
	deadline: 500,
};
const slot = { kind: "file", stage };
const body = {
	operationKey: seedanceEditOperation.key,
	draft: { prompt: " source ", resolution: "720p", generate_audio: false, frames: [slot] },
	count: 1,
	retryLimit: 0,
	acceptTerms: false,
};
test("local edits require a numbered video, and revalidate the sole filled URL", () => {
	const request = parseLocalMp4(body, "review");
	if (!request) throw new Error("Missing local edit");
	const { acceptTerms: _terms, ...missing } = body;
	expect(parseLocalMp4(missing, "review")).toBeNull();
	for (const patch of [
		{ acceptTerms: "yes" },
		{ count: 2 },
		{ retryLimit: 1 },
		{
			draft: {
				...body.draft,
				frames: [{ role: "reference_video", url: "https://cdn.example.com/source.mp4" }],
			},
		},
		{ operationKey: flashEditOperation.key, acceptUnknown: true },
		{ acceptUnknown: true },
		{ draft: { ...body.draft, duration: -1 } },
		{ draft: { ...body.draft, tools: "web_search" } },
		{ draft: { ...body.draft, frames: [slot, slot] } },
		{ draft: { ...body.draft, frames: [{ ...slot, url: "https://cdn.example.com/source.mp4" }] } },
	])
		expect(parseLocalMp4({ ...body, ...patch }, "review")).toBeNull();
	for (const patch of [
		{ generation: undefined },
		{ mime: "image/jpeg" },
		{ mime: "audio/wav" },
		{ size: 50000001 },
	])
		expect(
			parseLocalMp4(
				{ ...body, draft: { ...body.draft, frames: [{ ...slot, stage: { ...stage, ...patch } }] } },
				"review",
			),
		).toBeNull();
	const send = localMp4Send(request, "siluet-test");
	const url = "https://cdn.example.com/source.mp4?token=redacted";
	expect(send.build([url])).toMatchObject({
		body: {
			duration: -1,
			aspect_ratio: "adaptive",
			prompt: "source",
			video_with_roles: [{ role: "reference_video", url }],
		},
	});
	expect(send.build([url, url])).toBeNull();
	for (const invalid of [
		"http://cdn.example.com/source.mp4",
		"https://cdn.example.com:443/a",
		url + "a".repeat(2048),
	])
		expect(send.build([invalid])).toBeNull();
});
test("Review refuses out-of-profile measurements", () => {
	const clip = { duration: 15, width: 854, height: 480, codec: "avc1" } as const;
	expect(measuredClip(clip)).toBeTrue();
	for (const patch of [{ duration: 3.9 }, { duration: 15.1 }, { width: 848 }])
		expect(measuredClip({ ...clip, ...patch })).toBeFalse();
});
