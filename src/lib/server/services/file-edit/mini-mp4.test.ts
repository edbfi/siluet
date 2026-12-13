import { expect, test } from "bun:test";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import { derivedVideoRows } from "../queue/derived-video";
import { measuredClip } from "./local-mp4";
import { miniMp4Disclosure, miniMp4Send, parseMiniMp4, resolveMiniMp4 } from "./mini-mp4";
import { projectPending } from "./pending";

const key = { ...miniTextKey, operation: "video-reference-to-video" };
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
const body = (references: unknown[]) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt: "night sky",
		options: { resolution: "720p", duration: 4, aspect_ratio: "16:9", generate_audio: false },
		references,
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
test("Mini projects pending video references and accepts only a numbered file group", () => {
	const pending = body([{ kind: "pending", draft: stage.draft, generation: 1 }]);
	expect(projectPending(pending, { owner: "owner", session: "session" })).toBeTrue();
	expect(parseMiniMp4(pending, "review")?.files[0].stage.mime).toBe("video/mp4");
	for (const references of [
		[],
		[slot, slot, slot, slot],
		[slot, "https://media.example.com/a.mp4"],
		[{ ...slot, stage: { ...stage, generation: undefined } }],
		[slot, { ...slot, stage: { ...stage, digest: "b".repeat(64) } }],
	])
		expect(parseMiniMp4(body(references), "review")).toBeNull();
});
test("a repeat counts twice even when the upload and handle are shared", () => {
	const live = parseMiniMp4(body([slot, slot]), "review");
	const resolved = live && resolveMiniMp4(live, derivedVideoRows);
	if (!live || !resolved) throw new Error("Missing Mini video row");
	expect(live.uploads).toEqual([{ position: 1, positions: [1, 2], handle: 0 }]);
	const send = miniMp4Send(live, resolved.row, "biz");
	const url = "https://media.example.com/a.mp4";
	expect(send.build([url, url])?.body).toMatchObject({
		video_with_roles: [
			{ role: "reference_video", url },
			{ role: "reference_video", url },
		],
	});
	expect(send.build([url])).toBeNull();
	const facts = { duration: 5, codec: "avc1" as const, width: 1280, height: 720 };
	const counted = {
		...facts,
		miniDuration: { numerator: "15", denominator: "2", longer: true as const },
	};
	expect(measuredClip(counted, true)).toBeFalse();
	expect(miniMp4Disclosure(live, [{ mp4: facts }])).toBeNull();
	const lines = miniMp4Disclosure(live, [{ mp4: counted }]);
	expect(lines?.join(" ")).toContain("7.500");
	expect(
		miniMp4Disclosure(live, [
			{ mp4: { ...counted, miniDuration: { numerator: "75000001", denominator: "10000000" } } },
		]),
	).toBeNull();
});
