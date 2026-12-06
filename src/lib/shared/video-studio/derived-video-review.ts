// What a derived video Review states and binds (catalog engine spec, "Families and
// admission", condition 5 and D6). Review shows each part, and the Review terms bind them, so a
// change to any of them makes an unclaimed Review stale.
import { orderSentence } from "../image-studio/derived-review";
import { seedreamEligibilityNote } from "../image-studio/seedream-options";
import { derivedVerifiedOperations } from "../media-catalog/derived-verified";
import { poyoAccessNote, toapisAccessNote } from "../media-catalog/eligibility";
import { d4Wording } from "../media-catalog/filtering";
import {
	type VideoQueueRow,
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../media-catalog/video-queue";
import { labelFrameLimits } from "./frame-limits";
import { statedShape } from "./frame-shape";
import { cellVerdict } from "./frames";
import { keyframeDisclosures } from "./keyframes";
import { hintSentence } from "./poyo-references";
import { saveDisclosure } from "./save-profile";

const schemaSentence = `Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`;

/** The family's verified representative, named on every derived video Review of an untested row. */
export const videoSamePathSentence = `Same request path as verified H3 Max on Poyo.ai. ${schemaSentence} This model was not tested individually.`;

/** What one derived video request returns and how Gallery keeps it. */
export const videoOutputSentence =
	"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file.";

export type DerivedVideoWording = {
	readonly samePath: string;
	/** Provider routing, access and retention terms bound by Review. */
	readonly routing?: string;
	/**
	 * The D4 wording the row binds: an open-absent row's disclosure, a closed-absent row's
	 * acknowledgement, and a catalog-only row's note; none for a declared row with an API page.
	 */
	readonly d4: readonly string[];
	/** The Save limit's disclosure, or null when Gallery cannot bound the output. */
	readonly save: string | null;
	readonly output: string;
	readonly access: string;
	/**
	 * On an input-following frame request, Siluet's framing expectation at the chosen tier (G8,
	 * decision 4); null on every other request.
	 */
	readonly framing: string | null;
	/**
	 * On a reference request (G8b): Siluet's frame expectation at the chosen cell, the order promise or
	 * caveat, the prompt's names for the references, and the model's own reference note; null on
	 * every other request.
	 */
	readonly references: readonly string[] | null;
	/** Why the price is unknown, where `unpriced.ts` names it (G8b), shown beside the consent. */
	readonly price: string | null;
};

const count = (value: number) => value.toLocaleString("en-US");

/** A local starting frame's pixel size, as Siluet checked it before upload (G8c). */
export type CheckedFrame = { readonly width: number; readonly height: number };

/**
 * The framing statement an input-following frame request binds at Review: the tier's stated
 * shape, and that Poyo.ai states no image-mode frame size. An explicit ratio takes the ratio-row
 * sentence first; a quoted `auto`, or a row with no ratio, says framing follows the frame. A local
 * starting frame states the size Siluet checked; a link says Siluet cannot check it.
 */
export function framingStatement(
	row: Pick<VideoQueueRow, "following">,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
) {
	if (!row.following) return null;
	const tier = typeof input?.resolution === "string" ? input.resolution : null;
	const shape = tier ? statedShape(tier) : null;
	if (!tier || !shape) return null;
	const ratio = typeof input?.aspect_ratio === "string" && /^\d+:\d+$/.test(input.aspect_ratio);
	const first = ratio
		? "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape."
		: "Framing follows the starting frame.";
	return `${first} Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px. At ${tier}, Siluet expects a starting frame between ${shape.label} to fit, but Poyo.ai does not state image-mode frame sizes. ${frame ? `Siluet checked this starting frame: ${frame.width} × ${frame.height}.` : "Siluet does not open frame links, so it cannot check this one."} A clip Poyo.ai returns larger is still charged and stays with Poyo.ai.`;
}

// The Mini API reference lists the same image limits for both roles. See the page and digest
// bound by providers/toapis/video-rows.ts.
const miniFrameRouting = [
	keyframeDisclosures[0],
	keyframeDisclosures[1],
	"ToAPIs offers an optional verified likeness group for frames depicting real people. Siluet omits it, and portrait acceptance without it is unknown.",
	"ToAPIs keeps API call logs for 90 days by default. Generated video results are documented for 30 days, but original links may fail sooner. Fallback availability and price are unknown.",
].join(" ");

function miniFrameStatement(input?: Readonly<Record<string, unknown>>) {
	const tier = input?.resolution;
	return `ToAPIs lists JPEG, PNG or WebP images up to 30 MB each, with aspect ratios from 2:5 to 5:2 and recommended dimensions of 300–6,000 px. Siluet never opens frame links to check those properties. ToAPIs does not say whether the selected ratio or the starting frame sets this clip's shape. At ${tier}, Siluet expects a starting frame within that shape range to produce a clip that fits Gallery's limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. Gallery checks the completed MP4. A larger billable clip stays with ToAPIs.`;
}

/** A model's own words on references Siluet cannot check (G8b). */
const referenceNotes: Readonly<Record<string, string>> = {
	"h3-max":
		"H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9, 9:16, 5:2 or 2:5. Siluet does not open reference links, so it cannot check their shape, format or file size, and Poyo.ai may refuse them. Poyo.ai rejects a request whose references it cannot use, and Siluet does not resend it.",
};

/**
 * The statements a reference request binds at Review (G8b): the frame Siluet
 * expects at the chosen tier and ratio, read from the cell's verdict, and that Poyo.ai states no
 * reference-mode frame size; the order promise or caveat; the prompt's names for the references
 * sent; and the model's own note. Null on a row without references.
 */
export function referenceStatements(
	row: Pick<VideoQueueRow, "key" | "references" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const { references } = row;
	if (!references) return null;
	const fields = row.cells?.fields ?? [];
	const cell = Object.fromEntries(
		fields.map((field) => [field, input?.[field] as string | number | boolean]),
	);
	const verdict = cellVerdict(row.key.model, cell, {}, row.key.operation);
	const at = [input?.resolution, input?.aspect_ratio].filter((value) => value !== undefined);
	const frame =
		verdict.state === "offered"
			? `Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px. At ${at.join(" and ")}, Siluet expects a ${verdict.frame.width} × ${verdict.frame.height} clip, but Poyo.ai does not state reference-mode frame sizes. A clip outside Gallery's limits is still charged and stays with Poyo.ai.`
			: null;
	const sent = input?.[references.wire];
	return [
		frame,
		orderSentence(references),
		hintSentence(references, Array.isArray(sent) ? sent.length : references.min),
		referenceNotes[row.key.model] ?? null,
	].filter((statement): statement is string => !!statement);
}

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: VideoQueueRow) {
	const verified = derivedVerifiedOperations.find(
		({ key }) => key.model === row.key.model && key.operation === row.key.operation,
	);
	if (!verified) return null;
	// The frame and reference classes are the media themselves, not options.
	const what = verified.classes.includes("image references")
		? "image references from public links"
		: verified.classes.includes("frames")
			? verified.classes.includes("local frames")
				? "starting and ending frames from public links and local JPEG or PNG files"
				: "starting and ending frames from public links"
			: `${verified.classes.join(" and ")} options`;
	return `${row.key.model} is verified on Poyo.ai for ${what}. ${schemaSentence}`;
}

/**
 * Everything a derived video Review shows and binds besides the request and its price. `input`
 * is the request a frame row's statement reads; text rows ignore it. `frame` is a local starting
 * frame's checked size (G8c).
 */
export function derivedVideoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	if (row.key.provider === "toapis") {
		return {
			samePath: `Same request path as verified Seedance 2.5 on ToAPIs. Options from ToAPIs' API reference read ${row.page?.accessed} (${row.page?.sha256.slice(0, 7)}). This model was not tested individually.`,
			routing: row.frames
				? miniFrameRouting
				: "The prompt is sent to ToAPIs for one potentially billable submission. ToAPIs may send it to upstream processors and keeps API call logs for 90 days by default. Generated video results are documented for 30 days, but original links may fail sooner. Fallback availability and price are unknown.",
			d4: [
				...(d4Wording("toapis", row.d4) ?? []),
				...(row.accountRegion ? [seedreamEligibilityNote] : []),
			],
			save: saveDisclosure({ save: row.save ?? null }),
			output: "ToAPIs returns one video. Gallery saves the verified MP4.",
			access: toapisAccessNote,
			framing: row.frames ? miniFrameStatement(input) : null,
			references: null,
			price: row.unpriced ?? null,
		};
	}
	return {
		samePath: verifiedSentence(row) ?? videoSamePathSentence,
		d4: d4Wording("poyo", row.d4) ?? [],
		save: saveDisclosure({ save: row.save ?? null }),
		output: videoOutputSentence,
		access: poyoAccessNote,
		framing: framingStatement(row, input, frame),
		references: referenceStatements(row, input),
		price: row.unpriced ?? null,
	};
}
