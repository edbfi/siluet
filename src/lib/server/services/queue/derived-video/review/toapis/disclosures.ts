import { isHappyHorseGeneration } from "../../../../../../shared/media-catalog/happyhorse";
import { isKlingNegativePrompt } from "../../../../../../shared/media-catalog/legacy-kling-frames";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { isWan26Generation } from "../../../../../../shared/media-catalog/toapis-wan26";
import {
	labelFrameLimits,
	videoByteLimit,
} from "../../../../../../shared/video-studio/frame-limits";
import { isRecord } from "../../../../../providers/connection-check";
import { count, referenceSummary } from "../common";

/** What Review shows and binds on a row bound to a one-output count note (G11a decision 1). */
export const unstatedCountDisclosure =
	"ToAPIs does not state how many clips this model returns. If it returns more than one, Siluet saves none. ToAPIs still charges for the request, and the clips stay with ToAPIs.";

/** What Review shows and binds on a row without request lookup (G11a decision 2). */
export const uncorrelatedDisclosure =
	"ToAPIs offers no lookup for this request if its reply is lost. Then ToAPIs may still charge for the clip, Siluet cannot find it, and Siluet never sends the request again.";

/**
 * What Review shows and binds on a row whose container a paid check settled (G11a Wan 3.0
 * amendment): the page does not state it, and Jobs holds any other format before download.
 */
export const checkedContainerDisclosure =
	"ToAPIs does not state this model's file format. If ToAPIs reports a format other than MP4, Siluet downloads and saves nothing, and ToAPIs may still charge for a result Gallery cannot save.";

export const toapisVideoPage = "https://docs.toapis.com/docs/en/api-reference/videos";

export const unknownTotalAcceptance = "I accept the unknown total charge.";

export const videoLimits = `Gallery limits the video to ${count(videoByteLimit / (1024 * 1024))} MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels.`;

export function toapisFraming(input?: Readonly<Record<string, unknown>>) {
	const summary = referenceSummary(input, {
		images: input?.image_with_roles ?? input?.image_urls,
		videos: input?.video_with_roles,
		audio: input?.audio_with_roles,
	});
	return summary
		? `${summary}. Gallery checks the completed MP4 against its limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. A larger billable clip stays with ToAPIs.`
		: null;
}

/** Scalar choices and omissions as Review states them. */
export function scalarWording(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	const offers = (wire: string) => row.fields.some((field) => field.wire === wire);
	const scalar: string[] = [];
	if (
		offers("metadata.negative_prompt") &&
		(!isRecord(input?.metadata) || input.metadata.negative_prompt === undefined)
	)
		scalar.push("Negative prompt omitted. ToAPIs does not state a default.");
	if (isKlingNegativePrompt(row.key)) {
		const source =
			row.key.model === "kling-v3-omni"
				? "Siluet infers from the ToAPIs guide that the negative prompt belongs inside metadata."
				: row.key.model === "kling-v2-6"
					? "Siluet follows the ToAPIs field rule and example for nesting the negative prompt in metadata. Some generated examples disagree."
					: "The ToAPIs guide places the negative prompt inside metadata.";
		scalar.push(
			source,
			"Siluet tested this option offline with kling-v3. Provider acceptance is unverified.",
			"If the task ID repeats your text, Siluet withholds it. Check submission cannot recover a withheld ID. Check your provider history for charges. Provider links may contain submitted text.",
		);
	}
	if (isWan26Generation(row.key) && row.key.operation === "text-to-video") {
		if (input)
			scalar.push(
				`The clip is set to ${input.duration} seconds. Audio is ${input.audio ? "on" : "off"}. Prompt extend is ${input.prompt_extend ? "on" : "off"}.`,
			);
		if (!isRecord(input?.metadata) || input.metadata.template === undefined)
			scalar.push("Effect template omitted.");
		scalar.push(
			"ToAPIs lists no defaults for shot type, negative prompt or effect template and gives no template names. Siluet limits the name to 4,000 UTF-8 bytes. These options have only been tested offline.",
		);
	}
	if (offers("seed")) {
		const seed =
			isHappyHorseGeneration(row.key) && isRecord(input?.metadata) && input.metadata.seed === 0
				? 0
				: input?.seed;
		if (seed === undefined) scalar.push("Seed unset.");
		else {
			scalar.push(`Seed ${String(seed)} selected. ToAPIs gives no repeatability guarantee.`);
			if (seed === -1)
				scalar.push("ToAPIs documents no special meaning for seed -1 on this model.");
		}
	}
	// Always sent: from the page's documented default `false`, or, where a page states none (Kling
	// v2.6, v3 and v3 Omni), from `false` as the composer's explicit choice (*Unresolved defaults*).
	if (offers("watermark")) scalar.push(watermarkDisclosure(input?.watermark === true));
	return scalar;
}

export function watermarkDisclosure(on: boolean) {
	return `Watermark is ${on ? "on" : "off"}. ToAPIs does not document the watermark style.`;
}
