import { expect, test } from "bun:test";
import { parseDerivedVideoRequest } from "../../server/services/queue/derived-video";
import { isExtMixed } from "../media-catalog/seedance-ext";
import { videoComposerRows } from "../media-catalog/video-queue";
import {
	checkVideoFields,
	createDerivedVideoDraft,
	type DerivedVideoDraft,
	frameErrorKey,
} from "./derived-video";
import { extMixedRules } from "./ext-mixed";
import { klingLink, klingLinkProblem } from "./kling-references";
import { omniClips } from "./omni-clips";
import { referenceErrorKey } from "./poyo-references";
import { seedanceReferenceKind } from "./seedance-references";
import { wanGuidance } from "./wan-guidance";

type Row = (typeof videoComposerRows)[number];
const message = "Shorten each link to 8,192 characters or fewer.";
const link = (slot: number, length = 0) =>
	`https://media.example.com/${slot}.png?sig=`.padEnd(length, "a");
// Values no shortening can fix, each too long as well.
const invalid = [
	"data:image/png;base64,",
	"https://user:secret@media.example.com/",
	"https://localhost/",
	" ",
].map((value) => [value, value.padEnd(9000, value === " " ? " " : "a")]);

/** The composer's error on one slot, and whether the request parser takes the same draft. */
function check(row: Row, draft: DerivedVideoDraft, key: string) {
	const mixed = seedanceReferenceKind(row.key) === "image-audio" && draft.references;
	const request = {
		operationKey: row.key,
		draft: mixed
			? { ...draft, references: mixed.slice(0, -1), referenceAudio: mixed.at(-1) }
			: draft,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	return {
		error: checkVideoFields(row, draft, isExtMixed(row.key) ? extMixedRules : omniClips(row.key))
			.errors[key],
		parsed: parseDerivedVideoRequest(request) !== null,
	};
}

/** One slot's length limit, counted as entered, and the messages it keeps for other problems. */
function checkSlot(row: Row, key: string, slot: number, at: (link: string) => DerivedVideoDraft) {
	const seen = (entry: string) => check(row, at(entry), key);
	expect(seen(link(slot).padEnd(8192))).toEqual({ error: undefined, parsed: true });
	expect(seen(link(slot).padEnd(8193))).toEqual({ error: message, parsed: false });
	if (row.key.provider === "poyo") {
		expect(seen(link(slot, 8192))).toEqual({ error: undefined, parsed: true });
		expect(seen(link(slot, 8193))).toEqual({ error: message, parsed: false });
	}
	for (const [short, long] of invalid) {
		const { error } = seen(short);
		expect(error).toBeString();
		expect(seen(long)).toEqual({ error, parsed: false });
	}
}

test("every reference and frame slot refuses exactly the lengths the parser refuses", () => {
	const checked: Record<string, number> = {};
	for (const row of videoComposerRows)
		for (const field of ["references", "frames"] as const) {
			const slots = field === "frames" ? row.frames?.length : row.references?.max;
			if (!slots) continue;
			const group = `${row.key.provider} ${field}`;
			checked[group] = (checked[group] ?? 0) + 1;
			const mixed = seedanceReferenceKind(row.key) === "image-audio";
			// One sound and up to nine images.
			const count = mixed ? 10 : slots;
			const links = Array.from({ length: count }, (_, i) => link(i + 1));
			for (const slot of new Set([1, count]))
				checkSlot(
					row,
					field === "frames"
						? frameErrorKey(row.frames?.[slot - 1]?.role ?? "")
						: referenceErrorKey(slot),
					slot,
					(value) => ({
						...createDerivedVideoDraft(row, "A calm sea"),
						[field]: links.with(slot - 1, value),
						...(isExtMixed(row.key) && { referenceVideos: [link(99)] }),
					}),
				);
		}
	expect(checked).toEqual({
		"poyo references": 25,
		"poyo frames": 56,
		"toapis references": 13,
		"toapis frames": 46,
	});
});

test("guidance clips, Gemini Omni clips and audio links follow the same rule", () => {
	const checked = { guidance: 0, clips: 0, audio: 0, mixed: 0 };
	for (const row of videoComposerRows) {
		const { references, ...draft } = createDerivedVideoDraft(row, "A calm sea", [link(8), link(9)]);
		const base = row.frames
			? { ...draft, frames: draft.frames?.slice(0, row.frames.length) }
			: draft;
		if (row.references && wanGuidance(row.key)) {
			checked.guidance++;
			checkSlot(row, "referenceVideo", 1, (referenceVideo) => ({ ...base, referenceVideo }));
		}
		if (isExtMixed(row.key)) {
			checked.mixed++;
			for (const kind of ["referenceVideos", "referenceAudioUrls"])
				checkSlot(row, "reference-2", 1, (entry) => ({
					...base,
					references: [link(2)],
					[kind]: [entry],
				}));
		}
		if (omniClips(row.key)) {
			checked.clips++;
			checkSlot(row, "reference-2", 1, (clip) => ({
				...base,
				references: [link(2)],
				referenceVideos: [clip],
			}));
		}
		if (
			row.key.model === "wan2.6" ||
			(row.key.model.startsWith("happywan") &&
				row.references &&
				!(row.key.provider === "poyo" && row.key.model === "happywan-prime"))
		) {
			checked.audio++;
			checkSlot(row, "referenceAudio", 1, (referenceAudio) => ({
				...base,
				...(references && { references: [link(2)] }),
				referenceAudio,
			}));
		}
	}
	expect(checked).toEqual({ guidance: 2, clips: 2, audio: 5, mixed: 1 });
});

test("a Kling 4.0 link is judged by its form, then its length", () => {
	const form = "Enter a public link.";
	expect(klingLinkProblem(link(1, 8192), form)).toBeNull();
	for (const entry of [link(1, 8193), link(1).padEnd(8193)])
		expect(klingLinkProblem(entry, form)).toBe(message);
	const upper = link(1).replace("https", "HTTPS");
	for (const entry of [...invalid.flat(), upper, upper.padEnd(9000, "a")])
		expect(klingLinkProblem(entry, form)).toBe(form);
	for (const entry of [link(1, 8192), link(1, 8193), upper, ...invalid.flat()])
		expect(klingLink(entry)).toBe(klingLinkProblem(entry, form) === null);
});
