import { expect, test } from "bun:test";
import { validateDerivedVideoDraft } from "../video-studio/derived-video";
import { toapisVideoRows } from "./toapis-video-rows";
import type { VideoComposerRow } from "./video-queue";

const rows: readonly VideoComposerRow[] = toapisVideoRows;
const frameRows = rows.filter((row) => row.key.model === "seedance-2-mini" && row.frames);
const options = { duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: true };

test("Mini publishes both ordered HTTPS frame rows with explicit ratios", () => {
	expect(frameRows.map((row) => row.key.operation)).toEqual([
		"first-frame-to-video",
		"first-and-last-frame-to-video",
	]);
	for (const row of frameRows) {
		expect(row.fields.find(({ wire }) => wire === "aspect_ratio")?.values).toEqual([
			"21:9",
			"16:9",
			"4:3",
			"1:1",
			"3:4",
			"9:16",
		]);
		expect(row.fields.find(({ wire }) => wire === "aspect_ratio")?.values).not.toContain(
			"adaptive",
		);
	}
});

test("Mini validates ordered frame drafts without changing trimmed signed URLs", () => {
	for (const row of frameRows) {
		const start = "https://frames.example.com/start.png?sig=one";
		const end = "https://frames.example.com/end.png?sig=two#slice";
		const frames = row.frames?.length === 1 ? [start] : [start, end];
		const checked = validateDerivedVideoDraft(row, {
			model: row.key.model,
			operation: row.key.operation,
			prompt: "A quiet pier",
			options,
			frames: frames.map((url) => `  ${url}  `),
		});
		if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
		expect(checked.draft.frames).toEqual(frames);
	}
});

test("Mini rejects an omitted or adaptive aspect ratio and non-HTTPS frames", () => {
	const row = frameRows[0];
	if (!row) throw new Error("Missing Mini frame row.");
	for (const [input, frame] of [
		[{ ...options, aspect_ratio: "adaptive" }, "https://frames.example.com/start.png"],
		[{ ...options, aspect_ratio: undefined }, "https://frames.example.com/start.png"],
		[options, "http://frames.example.com/start.png"],
	] as const) {
		const checked = validateDerivedVideoDraft(row, {
			model: row.key.model,
			operation: row.key.operation,
			prompt: "A quiet pier",
			options: Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)),
			frames: [frame],
		});
		expect(checked.ok).toBe(false);
	}
});

test("Mini limits trimmed frame URLs by UTF-8 bytes and requires distinct public links", () => {
	const row = frameRows.find(({ key }) => key.operation === "first-and-last-frame-to-video");
	if (!row) throw new Error("Missing Mini two-frame row.");
	const prefix = "https://frames.example.com/frame.png?sig=";
	const padding = 2048 - prefix.length;
	const atLimit = prefix + "é".repeat(Math.floor(padding / 2)) + "x".repeat(padding % 2);
	expect(new TextEncoder().encode(atLimit).length).toBe(2048);
	const start = "https://frames.example.com/start.png";
	const check = (frames: string[]) =>
		validateDerivedVideoDraft(row, {
			model: row.key.model,
			operation: row.key.operation,
			prompt: "A quiet pier",
			options,
			frames,
		});
	expect(check([start, `  ${atLimit}  `]).ok).toBe(true);
	for (const url of [`${atLimit}x`, `  ${start}  `]) expect(check([start, url]).ok).toBe(false);
	for (const url of [
		"invalid link",
		"http://frames.example.com/end.png",
		"https://127.0.0.1/frame.png",
		"https://user:secret@frames.example.com/frame.png",
	]) {
		expect(check([start, url])).toMatchObject({
			ok: false,
			errors: { "frame-end": "Ending frame requires a public HTTPS URL without credentials." },
		});
	}
});
