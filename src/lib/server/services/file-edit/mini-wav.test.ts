import { expect, test } from "bun:test";
import { miniImageAudioKey } from "../../../shared/media-catalog/toapis-video-rows";
import { derivedVideoRows } from "../queue/derived-video";
import { miniWavSend, parseMiniWav, resolveMiniWav } from "./mini-wav";

const image = "https://frames.example.com/private.png?key=fixture";
const audio = "https://uploads.example.net/prepared.wav";
const stage = {
	mime: "audio/wav",
	transform: "none",
	draft: crypto.randomUUID(),
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: 32_000,
	deadline: 1_800_000_000_000,
};
const slot = { kind: "file", stage };
const body = {
	operationKey: miniImageAudioKey,
	draft: {
		model: miniImageAudioKey.model,
		operation: miniImageAudioKey.operation,
		prompt: "A rhythm for the lighthouse",
		options: { resolution: "720p", duration: 4, aspect_ratio: "16:9", generate_audio: true },
		references: [image, slot],
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
};

test("local WAV requires an exact Mini key, the audio slot and a paired public image", () => {
	expect(parseMiniWav(body, "review")).toBeTruthy();
	for (const references of [
		[slot, image],
		[image, slot, slot],
		[...Array(10).fill(image), slot],
		[image, "\u00a0https://upload-placeholder.example.org/reference#3", slot],
		[slot],
		[image, { ...slot, stage: { ...stage, mime: "image/png" } }],
	])
		expect(parseMiniWav({ ...body, draft: { ...body.draft, references } }, "review")).toBeNull();
	for (const extra of [{ referenceAudio: audio }, { referenceAudioUrls: [audio, audio] }])
		expect(parseMiniWav({ ...body, draft: { ...body.draft, ...extra } }, "review")).toBeNull();
	const live = parseMiniWav(
		{ ...body, draft: { ...body.draft, references: ["http://localhost/image.png", slot] } },
		"review",
	);
	expect(live && resolveMiniWav(live, derivedVideoRows)).toBeNull();
	expect(
		parseMiniWav(
			{ ...body, operationKey: { ...miniImageAudioKey, model: "seedance-2-5" } },
			"review",
		),
	).toBeNull();
});

test("Mini sends the G11c role arrays with the reviewed image and uploaded WAV only", () => {
	const live = parseMiniWav(body, "review");
	const resolved = live && resolveMiniWav(live, derivedVideoRows);
	if (!live || !resolved) throw new Error("Missing Mini fixture.");
	const send = miniWavSend(live, resolved.row, "siluet-job");
	expect(send.build([image, audio])?.body).toMatchObject({
		image_with_roles: [{ role: "reference_image", url: image }],
		audio_with_roles: [{ role: "reference_audio", url: audio }],
	});
	for (const bad of [
		image,
		audio.replace("https:", "http:"),
		audio.replace(".net", ".net:443"),
		audio + "a".repeat(2048),
		"https://a@uploads.example.net/prepared.wav",
		"https://127.0.0.1/prepared.wav",
	])
		expect(send.build([image, bad])).toBeNull();
});

test("a WAV receipt must fill only the last slot and differ from every reviewed image", () => {
	const middle = "https://UPLOADS.example.net:443/prepared.wav";
	const images = [image, middle, image];
	const live = parseMiniWav(
		{ ...body, draft: { ...body.draft, references: [...images, slot] } },
		"review",
	);
	const resolved = live && resolveMiniWav(live, derivedVideoRows);
	if (!live || !resolved) throw new Error("Missing Mini fixture.");
	const send = miniWavSend(live, resolved.row, "siluet-job");
	const receipt = `${audio}?different`;
	expect(send.accepts?.(2, receipt)).toBeFalse();
	expect(send.accepts?.(4, receipt)).toBeTrue();
	expect(send.accepts?.(4, audio)).toBeFalse();
	expect(send.accepts?.(4, `${audio}#wav`)).toBeFalse();
	for (const urls of [
		[...images, audio],
		[image, image, middle, receipt],
		[image, receipt],
		[...images, receipt, receipt],
	])
		expect(send.build(urls)).toBeNull();
});

test("ToAPIs classifies WAV rejection, uncertain upload and unusable receipts before any model flow", async () => {
	const { interpretToapisUpload } = await import("../../providers/toapis/upload");
	const file = { mime: "audio/wav", size: stage.size } as const;
	const receipt = {
		success: true,
		data: { id: "fixture-wav", url: audio, mime_type: file.mime, size: file.size },
	};
	const stored = (changes: Record<string, unknown>) =>
		interpretToapisUpload(
			200,
			{
				...receipt,
				data: { ...receipt.data, ...changes },
			},
			file,
		);
	expect(
		interpretToapisUpload(
			400,
			{ success: false, message: "Unsupported or invalid audio file." },
			file,
		),
	).toEqual({ kind: "rejected", reason: "validation" });
	expect(interpretToapisUpload(503, {}, file)).toMatchObject({ kind: "unknown", retry: true });
	expect(interpretToapisUpload(503, receipt, file)).toMatchObject({
		kind: "unknown",
		retry: false,
	});
	expect(stored({ id: undefined })).toMatchObject({ kind: "unknown" });
	expect(stored({ mime_type: "audio/x-wav" })).toEqual({ kind: "stored" });
	expect(stored({ size: file.size + 1 })).toEqual({ kind: "stored" });
	expect(stored({ expires_at: "2000-01-01T00:00:00Z" })).toEqual({
		kind: "stored",
		reason: "expired-link",
	});
	expect(stored({})).toEqual({ kind: "ready", url: audio });
});
