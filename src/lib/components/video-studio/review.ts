import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import type { BatchReview } from "../studio/batch.ts";
import { measuredReview } from "./mp4.ts";

type VideoPermission =
	| { token: string; inspection?: never }
	| { inspection: true; token?: never; batch?: never; provisional?: false };
export type VideoReview = VideoPermission & ReviewDetails;

type ReviewDetails = BatchReview & {
	quote: PriceEstimate;
	preview?: Record<string, unknown>;
	frames: string[];
	frameSummary?: string;
	disclosures: string[];
	blockers: string[];
	/** A local-frame Review's uploads and its frames' reviewed copies (G8c). */
	uploads?: number;
	uploadEndpoint?: string;
	files?: { position: number; stage: { handle: string; deadline: number } }[];
	/** An H3 Max local-reference Review's charge-risk acceptance (G8d). */
	chargeRisk?: string;
	/** The ToAPIs access line for this exact model; Poyo.ai has none. */
	access: { state: string; text: string } | null;
	/** A derived closed-absent row's D4 acknowledgement, which Queue needs beside the consent. */
	acknowledgement?: string;
	/** A reference Review's references by position and host (G8b). */
	references?: string[];
	/** Billing terms or the reason a total is unknown, shown beside the acceptance. */
	price?: string | null;
	acceptance?: string;
	/** Queue binds either the estimate and Save together or separate transfer terms. */
	requiresTerms?: boolean;
	/** A transfer acknowledgement Queue needs beside the price consent (G11c). */
	terms?: string;
	evidence?: { url: string; date: string; title?: string };
};

type DerivedWording = Pick<VideoReview, "acceptance" | "terms" | "evidence"> & {
	samePath: string;
	selection?: string;
	routing?: string;
	d4: string[];
	save: string | null;
	output: string;
	access: string;
	framing: string | null;
	references: string[] | null;
	scalarOptions?: string[];
	price: string | null;
};

/**
 * A Review as this page shows it. A derived Review states its wording as disclosures, and a
 * closed-absent row's acknowledgement becomes its own checkbox.
 */
export function shownReview(
	result: VideoReview & {
		wording?: DerivedWording;
		requiresAcknowledgement?: boolean;
		uploadDisclosure?: string[];
	},
	{
		usesMp4,
		extending,
		localVideo,
		localFlash,
	}: { extending?: boolean; usesMp4: boolean; localVideo: boolean; localFlash: boolean },
): VideoReview {
	if (usesMp4 || localVideo) {
		// A stale Flash Review can withdraw its terms. Show the blocker instead.
		if (
			!(localFlash && result.blockers.length) &&
			(!result.uploadEndpoint ||
				(extending &&
					(result.quote.status !== "unknown" || (!result.provisional && !result.terms?.trim()))) ||
				(localVideo && (!result.wording || result.quote.status !== "unknown")) ||
				(!result.provisional &&
					(!(localVideo ? result.wording : result)?.acceptance?.trim() ||
						!result.uploadDisclosure?.length)))
		)
			throw new Error("Missing local source terms.");
		result = measuredReview(result);
	}
	if (usesMp4) {
		return {
			...result,
			disclosures: [...result.disclosures, ...(result.uploadDisclosure ?? [])],
		};
	}
	if (!result.wording) return result;
	const {
		samePath,
		routing,
		d4,
		save,
		output,
		access,
		framing,
		references,
		scalarOptions,
		price,
		acceptance,
		terms,
		evidence,
	} = result.wording;
	// A local-frame Review (G8c) adds its upload disclosure after the frame statement.
	const uploads = result.uploadDisclosure ?? [];
	const [acknowledgement, ...rest] = result.requiresAcknowledgement ? d4 : [undefined, ...d4];
	return {
		...result,
		// A frame row's Review names each frame by role and host (G8).
		frames: result.frames ?? [],
		access: result.access,
		acknowledgement,
		// A reference request states its tier, ratio, count, order and hint after the frame statement,
		// and its unknown-price reason beside the consent (G8b).
		price,
		acceptance,
		terms,
		evidence,
		disclosures: [
			result.wording.selection,
			samePath,
			routing,
			...rest,
			framing,
			...(references ?? []),
			...(scalarOptions ?? []),
			...uploads,
			save,
			output,
			result.access ? null : access,
		].filter((part): part is string => !!part),
	};
}
