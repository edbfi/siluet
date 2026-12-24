import { slotPlaceholder } from "../../../../../../shared/image-studio/file-edit";
import { isFrameOperation } from "../../../../../../shared/media-catalog/frame-roles";
import { isPoyoHappyWan } from "../../../../../../shared/media-catalog/poyo-happywan";
import { sameQueueKey, type VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { type Frame, labelFrameLimits } from "../../../../../../shared/video-studio/frame-limits";
import { kling21StartTier } from "../../../../../../shared/video-studio/kling21";
import {
	klingO3PairTier,
	klingO3StartTier,
	klingStandardPairTier,
} from "../../../../../../shared/video-studio/kling30-pair";
import { klingTurboStartTier } from "../../../../../../shared/video-studio/kling30-turbo";
import { isMuseVideoStart } from "../../../../../../shared/video-studio/muse-video";
import { museFrameLink, seedancePairNote } from "../../../../../../shared/video-studio/poyo-frames";
import { isPoyoHailuoStart } from "../../../../../../shared/video-studio/poyo-hailuo";
import { usesSeedance2FrameAuto } from "../../../../../../shared/video-studio/seedance2-auto";
import { isSeedance26Text } from "../../../../../../shared/video-studio/seedance26";
import { c2Key } from "../../../../../providers/poyo/c2-qualification";
import type { FrameSource } from "../../../../../providers/poyo/catalog/frames/evidence";
import {
	firstFrameBasis,
	firstFrameFramingFor,
	firstFrameShape,
	hailuoFrameNote,
	kling21FrameNote,
	klingTurboFrameNote,
} from "../../../../../providers/poyo/catalog/frames/first-frame";
import { c2TextBounds, flashModel } from "../../../../../providers/poyo/catalog/frames/flash-text";
import { flux3TextBounds } from "../../../../../providers/poyo/catalog/frames/flux3-text";
import { isFlux31Text } from "../../../../../providers/poyo/catalog/frames/flux31-text";
import { followingRecord } from "../../../../../providers/poyo/catalog/frames/input-following";
import {
	seedance2AutoModels,
	standardTextBounds,
} from "../../../../../providers/poyo/catalog/frames/seedance2-text";
import { cellVerdict } from "../../../../../providers/poyo/catalog/frames/verdict";
import { isPoyoKling4 } from "../../../../../providers/poyo/catalog/video/kling4";
import { kling25Text } from "../../../../../providers/poyo/catalog/video/kling25";
import {
	klingO3Framing,
	klingO3StartFraming,
} from "../../../../../providers/poyo/catalog/video/kling30-pair";
import { isVeoImage } from "../../../../../providers/poyo/catalog/video/schemas";
import { textFrameModel } from "../../../../../providers/poyo/text-frame-qualification";
import { type CheckedFrame, count } from "../common";

/** A request's frame cell, read from the materialized input on the row's frame fields. */
export function inputVerdict(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const fields = row.cells?.fields ?? [];
	const cell = Object.fromEntries(
		fields.map((field) => [field, input?.[field] as string | number | boolean]),
	);
	const offeredAuto =
		cell.aspect_ratio === "auto" &&
		row.cells?.offered.some(
			(offered) => offered.aspect_ratio === "auto" && offered.resolution === cell.resolution,
		);
	if (offeredAuto) {
		if (sameQueueKey(row.key, c2Key))
			return cellVerdict(row.key.model, cell, { bounds: c2TextBounds }, row.key.operation);
		if (textFrameModel(row.key) === "flux-3/text-to-video")
			return cellVerdict(row.key.model, cell, { bounds: flux3TextBounds }, row.key.operation);
		if (textFrameModel(row.key) === "seedance-2")
			return cellVerdict(row.key.model, cell, { bounds: standardTextBounds }, row.key.operation);
	}
	return cellVerdict(row.key.model, cell, {}, row.key.operation);
}

/** A bound's ceiling: every frame of the cell, not one frame. */
export const ceiling = ({ edge, area }: { readonly edge: number; readonly area: number }) =>
	`${count(edge)} px per edge and ${count(area)} px`;

export const galleryLimits = `Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px.`;
export const staysWithPoyo =
	"A clip outside Gallery's limits is still charged and stays with Poyo.ai.";

/** A fixed ratio can be offered even when its precedence over the image is unknown. */
function followingBasis(row: Pick<VideoQueueRow, "key">, ratio: unknown) {
	if (typeof ratio === "string" && /^\d+:\d+$/.test(ratio))
		return "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape.";
	const record = followingRecord(row.key.model, row.key.operation);
	if (record?.autoSources && ratio === record.autoValue) {
		if (row.key.model === "seedance-2.5")
			return "BytePlus says adaptive follows the starting frame’s aspect ratio. Siluet assumes Poyo.ai’s auto works the same way.";
		const maker = publisher(record.autoSources[0]) ?? "The model maker";
		return `${maker} says ${ratio} follows the starting frame's aspect ratio.`;
	}
	return "Poyo.ai says framing follows the starting frame.";
}

function endingFrameLink(fullLink: boolean) {
	const destination = fullLink ? " to Poyo.ai in full" : "";
	return `Siluet sends the ending frame link${destination} without opening it.`;
}

function startStatement({ key }: Pick<VideoQueueRow, "key">, start: string) {
	const statement = (note: string) => [note, start, galleryLimits, staysWithPoyo].join(" ");
	if (klingO3StartTier(key)) return statement(klingO3StartFraming);
	if (kling21StartTier(key)) return statement(kling21FrameNote);
	if (klingTurboStartTier(key)) return statement(klingTurboFrameNote);
	if (isPoyoHailuoStart(key))
		return [
			hailuoFrameNote,
			"1080p lacks a qualified starting-frame range.",
			start,
			galleryLimits,
			"Poyo.ai may charge you even if Save fails.",
		].join(" ");
	return null;
}

function klingPairStatement(row: Pick<VideoQueueRow, "key">, start: string) {
	return [
		klingO3PairTier(row.key)
			? klingO3Framing
			: "Poyo.ai says the clip follows the starting frame’s shape at about 720p.",
		"Siluet accepts a local starting frame between 3:8 and 8:3, inclusive.",
		start,
		"Even a frame at the edge of this range can produce a clip outside Gallery’s limits.",
		galleryLimits,
		staysWithPoyo,
	].join(" ");
}

export function pendingFrameStatement(row: Pick<VideoQueueRow, "key">, endingLink: boolean) {
	const pending = "Siluet will check the starting frame dimensions when preparation finishes.";
	const statement = startStatement(row, pending);
	if (statement) return statement;
	if (klingStandardPairTier(row.key))
		return klingPairStatement(row, endingLink ? `${pending} ${endingFrameLink(true)}` : pending);
	return endingLink ? `${pending} ${endingFrameLink(isVeoImage(row.key))}` : pending;
}

function startingFrame(frame?: CheckedFrame, fullLinks = false) {
	if (!frame)
		return fullLinks
			? "Siluet sends each public frame link to Poyo.ai in full without opening it."
			: "Siluet sends linked frames without opening them.";
	const checked = `Siluet checked this starting frame: ${frame.width} × ${frame.height}.`;
	return frame.endingLink ? `${checked} ${endingFrameLink(fullLinks)}` : checked;
}

/** What Siluet knows about one frame: its prepared size, that preparation is running, or a link. */
export type FrameState = Frame | "pending" | "link";

/** One frame's own line, by its 1-based position. */
export function frameStateLine(position: number, state: FrameState) {
	const role = position === 1 ? "Starting" : "Ending";
	if (state === "link") return `${role} frame is a link Siluet does not open.`;
	return state === "pending"
		? `${role} frame dimensions pending.`
		: `${role} frame ${state.width} × ${state.height} px.`;
}

const isPair = ({ key }: Pick<VideoQueueRow, "key">) =>
	key.operation === "first-and-last-frame-to-video";

/**
 * Seedance 2's Auto (decisions, "Seedance 2 frame Auto on Poyo.ai"). BytePlus (225, 271, 540–543)
 * and Runway (`api.md` and `inputs.md` 415) differ, so this reports both and predicts no size.
 */
export function seedance2AutoFraming(
	row: Pick<VideoQueueRow, "key">,
	tier: string,
	states: readonly FrameState[],
) {
	const pair = isPair(row);
	const range = firstFrameShape(undefined, tier)?.label;
	return [
		"Poyo.ai does not explain Auto. BytePlus and Runway also offer this model.",
		`BytePlus says the model picks one of six aspect ratios from the starting frame${pair ? " and crops the ending frame to fit" : ""}.`,
		`Runway says the video keeps the frame’s shape${pair ? ", without saying which frame" : ""}.`,
		`At ${tier}, Siluet accepts local frames between ${range}. BytePlus accepts only frames from 2:5 to 5:2. Runway adds black bars to wider or taller frames.`,
		...states.map((state, index) => frameStateLine(index + 1, state)),
		`Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} pixels in total. A clip outside those limits, including one from a very wide or tall link, is still charged but not saved. It stays with Poyo.ai.`,
	].join(" ");
}

export function framingStatement(
	row: Pick<VideoQueueRow, "following" | "key">,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
) {
	if (row.key.provider !== "poyo") return null;
	const tier = typeof input?.resolution === "string" ? input.resolution : null;
	if (tier && usesSeedance2FrameAuto(row.key, input))
		return seedance2AutoFraming(row, tier, isPair(row) ? ["link", "link"] : ["link"]);
	if (!row.following) return null;
	const statement = startStatement(row, startingFrame(frame, true));
	if (statement) return statement;
	if (klingStandardPairTier(row.key)) return klingPairStatement(row, startingFrame(frame, true));
	const { model, operation } = row.key;
	const c1 = firstFrameFramingFor(model, operation);
	const shape = tier ? firstFrameShape(c1, tier) : null;
	if (!tier || !shape) return null;
	if (c1?.kling45)
		return [
			"Poyo.ai uses the starting frame’s shape, even with an ending frame.",
			"Each frame must be at least 300 px per side, between 2:5 and 5:2, and at most 30 MB.",
			"Siluet checks the dimensions of each prepared local frame.",
			"Public links can point to JPEG, PNG or WebP images. Siluet does not open them to check.",
			galleryLimits,
			staysWithPoyo,
		].join(" ");
	if (c1?.kling4)
		return [
			firstFrameBasis(c1),
			"Siluet checks the shape of a local starting frame at 720p.",
			galleryLimits,
			staysWithPoyo,
		].join(" ");
	return [
		c1?.source ? firstFrameBasis(c1) : followingBasis(row, input?.aspect_ratio),
		c1?.happyHorse
			? `${c1.source} documents starting frames from 2:5 to 5:2 at ${tier}.`
			: `At ${tier}, Siluet recommends a starting frame between ${shape.label}.`,
		c1 && "1080p lacks a qualified starting-frame range.",
		startingFrame(frame),
		galleryLimits,
		staysWithPoyo,
	]
		.filter(Boolean)
		.join(" ");
}

export function statedFrameDetails({ width, height }: Frame, sources: readonly FrameSource[]) {
	const details: string[] = [];
	const names = new Set<string>();
	for (const source of sources) {
		if ("measuredAt" in source) {
			details.push(`Siluet measured ${width} × ${height} pixels on one clip.`);
			continue;
		}
		const attribution = publisher(source);
		if (attribution) names.add(attribution);
	}
	if (names.size)
		details.push(
			`${[...names].join(" and ")} ${names.size === 1 ? "lists" : "list"} ${width} × ${height} pixels for this setting.`,
		);
	if (names.has("Black Forest Labs") && !names.has("Poyo.ai"))
		details.push("Poyo.ai may return a different size.");
	return details;
}

/** A documented ceiling is not an output size. Never display a frame inferred from a tier. */
export function documentedFrame(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
) {
	const frames = isFrameOperation(row.key.operation);
	if (row.key.operation !== "text-to-video" && !frames) return null;
	if (sameQueueKey(row.key, kling25Text))
		return [
			"Kling lists 16:9, 9:16 and 1:1 for text generation, up to 1080p.",
			"Poyo.ai showed the same choices in its form on 23 December 2026. Its API documents only an optional string.",
			"Poyo.ai may refuse the chosen ratio or return a different shape.",
			galleryLimits,
			staysWithPoyo,
		].join(" ");
	const details: string[] = [];
	const kling = isPoyoKling4(row.key);
	if (kling && input?.aspect_ratio === "auto")
		details.push("Poyo.ai treats auto as 16:9 for text generation.");
	if (frames) {
		const veo = isVeoImage(row.key);
		const pair = seedancePairNote(row.key);
		if (pair) return [pair, startingFrame(frame), galleryLimits, staysWithPoyo].join(" ");
		if (isMuseVideoStart(row.key)) {
			details.push(
				input?.aspect_ratio === undefined
					? "Poyo.ai chooses the closest supported ratio to the starting frame."
					: "Poyo.ai uses the selected ratio for this clip.",
			);
			if (Array.isArray(input?.image_urls) && input.image_urls[0] !== slotPlaceholder(1))
				details.push(museFrameLink, startingFrame());
		} else if (veo)
			details.push(
				"Google documents the selected output ratio for paired frames. Google lists JPEG or PNG at 720p or 1080p and a 20 MB image-to-video limit. Poyo.ai does not confirm these input limits. Siluet uploads up to 10 MB per frame.",
			);
		else
			details.push(
				isPoyoHappyWan(row.key)
					? "Siluet infers that Alibaba’s fixed ratios apply to this Poyo.ai frame request. The frame examples use adaptive."
					: "Poyo.ai uses the selected ratio for this clip.",
			);
		if (!isMuseVideoStart(row.key)) details.push(startingFrame(frame, veo));
	}
	const verdict = inputVerdict(row, input);
	if (verdict.state === "offered" && "frame" in verdict) {
		const { basis } = verdict;
		if (basis.kind === "stated") {
			if (row.key.model === "flux-3.1/image-to-video")
				details.push(
					`Siluet uses the ${input?.resolution === "720p" ? "hd" : "fhd"} dimensions for Poyo.ai’s ${input?.resolution} tier.`,
				);
			details.push(...statedFrameDetails(verdict.frame, basis.sources));
			if (isSeedance26Text(row.key)) details.push("Poyo.ai may return a different size.");
		} else if (basis.kind === "bound" && textFrameModel(row.key) === "flux-3/text-to-video") {
			details.push(
				"Poyo.ai does not explain Auto.",
				`Siluet assumes 720p means HD and the prompt selects one of eight sizes listed by Black Forest Labs, up to ${count(basis.edge)} px per edge and ${count(basis.area)} pixels in total.`,
				"Actual dimensions may differ.",
			);
		} else if (basis.kind === "bound" && isFlux31Text(row.key)) {
			details.push(
				"Poyo.ai says the model chooses the aspect ratio.",
				"Black Forest Labs says Auto uses the prompt.",
				`Siluet infers that the model chooses among the eight HD sizes Black Forest Labs lists, up to ${count(basis.edge)} px per edge and ${count(basis.area)} pixels in total.`,
				"Actual dimensions may differ.",
			);
		} else if (basis.kind === "bound" && isSeedance26Text(row.key)) {
			details.push(
				`The model chooses the aspect ratio from the prompt. Siluet infers limits of ${ceiling(basis)} from BytePlus’s Seedance 2.6 table.`,
			);
		} else if (basis.kind === "bound" && row.key.model === flashModel && !frames) {
			details.push(
				`The model chooses the aspect ratio. Siluet infers limits of ${ceiling(basis)} from BytePlus’s Seedance 2.5 table.`,
			);
		} else if (
			basis.kind === "bound" &&
			(row.key.model === "seedance-2.5" || row.key.model === "seedance-2") &&
			!frames
		) {
			const edition = row.key.model === "seedance-2.5" ? "2.5" : "2.0";
			details.push(
				`Poyo.ai does not say how Auto picks the aspect ratio. Siluet infers that the model chooses from the prompt, with limits of ${ceiling(basis)} from BytePlus’s Seedance ${edition} table.`,
			);
		} else if (basis.kind === "bound" && seedance2AutoModels.includes(row.key.model) && !frames) {
			details.push(
				`Poyo.ai does not say how Auto picks the aspect ratio. Siluet infers limits of ${ceiling(basis)} from BytePlus’s Seedance 2.0 table.`,
			);
		} else if (basis.kind === "bound" && basis.host) {
			details.push(
				`${basis.host}, which serves the same model under its name, documents its clips within ${ceiling(basis)}.`,
			);
		} else if (basis.kind === "bound") {
			// Only these sources in frames/bounds.ts list pixel sizes. Other bounds come from tier labels.
			const maker = basis.sources
				.map(publisher)
				.find((name) => name === "Runway" || name === "BytePlus" || name === "Alibaba Cloud");
			if (maker) details.push(`${maker} lists frames up to ${ceiling(basis)}.`);
		} else if (basis.kind === "explicit") {
			details.push("Poyo.ai takes the selected pixel dimensions directly.");
		}
	}
	return details.length || kling ? [...details, galleryLimits, staysWithPoyo].join(" ") : null;
}

function publisher(source: { readonly url: string }) {
	return publishers[new URL(source.url).hostname];
}

const publishers: Readonly<Record<string, string | undefined>> = {
	"www.alibabacloud.com": "Alibaba Cloud",
	"docs.bfl.ml": "Black Forest Labs",
	"docs.byteplus.com": "BytePlus",
	"docs.poyo.ai": "Poyo.ai",
	"poyo.ai": "Poyo.ai",
	"docs.ltx.io": "Lightricks",
	"docs.dev.runwayml.com": "Runway",
};
