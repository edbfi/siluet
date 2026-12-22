import {
	fileByteLimit,
	fileUploadRoutes,
	neutralFilename,
} from "../../../../../shared/image-studio/file-edit";
import { filteringFields } from "../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../shared/media-catalog/video-queue";
import type { CleaningSetting } from "../../../../../shared/media-staging/cleaning";
import { estimateDerivedPrice } from "../../../../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../../../../shared/pricing/feeds";
import { h3LocalReferenceRisk } from "../../../../../shared/video-studio/h3-local-references";
import { isKling45 } from "../../../../../shared/video-studio/kling45";
import { isMuseVideoStart } from "../../../../../shared/video-studio/muse-video";
import { localFrameLimits } from "../../../../../shared/video-studio/poyo-frames";
import type { PoyoVideoBody } from "../../../../../shared/video-studio/poyo-video";
import { saveLimitProblem } from "../../../../../shared/video-studio/save-profile";
import { usesSeedance2FrameAuto } from "../../../../../shared/video-studio/seedance2-auto";
import { isPoyoKling4 } from "../../../../providers/poyo/catalog/video/kling4";
import {
	type ReviewManualPins,
	reviewManualProblem,
	reviewManualTerms,
} from "../../../../providers/poyo/review-manuals";
import { cleanupRules } from "../../../media-cleanup/rules";
import type { StageMode } from "../../../media-staging/stages";
import { type PoyoVideoAccess, poyoAccessMessage } from "../../../providers/video-access";
import { requiresAcknowledgement } from "../../../queue/acknowledgement";
import { statements } from "../../../queue/derived-video";
import type { derivedVideoWording } from "../../../queue/derived-video/review";
import type { CheckedFrame, DerivedVideoWording } from "../../../queue/derived-video/review/common";
import {
	type FrameState,
	frameStateLine,
	pendingFrameStatement,
	seedance2AutoFraming,
} from "../../../queue/derived-video/review/poyo/frames";
import { closedAbsentProblem } from "../../../queue/video";
import { signedSlots } from "../../accepted-binding";
import { matchesCleaning } from "../../staged-files";
import {
	frameDisclosure,
	frameTypedSlots,
	type StagedVideoRequest,
	sharedFrames,
	startSize,
	withStages,
} from "../../video-frames";
import type { referenceFileDisclosure } from "../../video-references";
import type { ResolvedVideoFile } from "./request";

export function poyoReviewTerms(
	mac: (...parts: unknown[]) => string,
	now: () => number,
	videoWording: typeof derivedVideoWording,
	referenceDisclosure: typeof referenceFileDisclosure,
	batch: boolean,
	manualPins?: ReviewManualPins,
) {
	/** The blockers a frame Review binds, as a link frame Review does (G8). */
	const videoBlockers = (row: VideoQueueRow, body: PoyoVideoBody, record: PoyoVideoAccess | null) =>
		[
			reviewManualProblem(row.key, manualPins),
			saveLimitProblem({ save: row.save ?? null }),
			closedAbsentProblem(row.d4, filteringFields.poyo, body.input),
			record ? null : poyoAccessMessage,
		].filter((blocker): blocker is string => !!blocker);

	function localVideoWording(
		row: VideoQueueRow,
		body: PoyoVideoBody,
		frame: CheckedFrame | undefined,
		pendingFrame: { endingLink: boolean } | undefined,
		live: StagedVideoRequest,
		modes: readonly StageMode[],
		pending?: ReadonlySet<string>,
	): DerivedVideoWording {
		const wording = videoWording(row, body.input, frame);
		if (isPoyoKling4(row.key) || isKling45(row.key) || isMuseVideoStart(row.key)) {
			const sizes = live.handles.flatMap(({ positions, stage }, index) =>
				positions.map((position) =>
					frameStateLine(position, pending?.has(stage.handle) ? "pending" : modes[index]),
				),
			);
			if (isKling45(row.key) || isMuseVideoStart(row.key)) sizes.push(localFrameLimits);
			return { ...wording, framing: [wording.framing, ...sizes].join(" ") };
		}
		const tier = body.input.resolution;
		if (usesSeedance2FrameAuto(row.key, body.input) && typeof tier === "string") {
			const states = live.slots.map((_, slot): FrameState => {
				const index = live.handles.findIndex(({ positions }) => positions.includes(slot + 1));
				if (index < 0) return "link";
				return pending?.has(live.handles[index].stage.handle) ? "pending" : modes[index];
			});
			return { ...wording, framing: seedance2AutoFraming(row, tier, states) };
		}
		return pendingFrame
			? {
					...wording,
					framing: pendingFrameStatement(row, pendingFrame.endingLink),
				}
			: wording;
	}

	/**
	 * The local-frame terms bind the body with its typed frame slots, the row's contract
	 * digest, Save limit and bound statements, the blockers and the balance-verified record's
	 * revision (not its check time), each file slot's preparation and the share map, the setting,
	 * the upload disclosure, the quote with its feed and price basis, and the upload wire.
	 */
	function videoTermsFor(
		live: StagedVideoRequest,
		resolved: ResolvedVideoFile,
		bound: DerivedVideoWording,
		blockers: readonly string[],
		record: PoyoVideoAccess | null,
		revision: number | null,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
	) {
		if (!matchesCleaning(setting, live)) return null;
		const quote = estimateDerivedPrice(feeds, resolved.row, resolved.body.input, now());
		const requiresConsent = quote.status === "unknown";
		const describe = (request: StagedVideoRequest) =>
			request.referenceFiles
				? referenceDisclosure(request, modes, batch)
				: frameDisclosure(
						request,
						modes,
						requiresConsent ? "unknown" : "estimate",
						(resolved.row.frames ?? []).map(({ role }) => role),
						batch,
					);
		const disclosure = describe(live);
		return {
			quote,
			disclosure,
			requiresConsent,
			acceptance: {
				cleaned: () =>
					describe(
						withStages(
							live,
							live.handles.map(({ stage }) => ({ ...stage, transform: "none" })),
						),
					),
				feeds,
				rate: [resolved.row.rateKey, resolved.row.basis, resolved.row.price],
				wording: bound,
				d4: requiresAcknowledgement(resolved.row.d4),
				save: resolved.row.save ?? null,
				risk: live.referenceFiles ? h3LocalReferenceRisk : undefined,
				uploads: live.uploads.length,
			},
			terms: mac(
				live.referenceFiles ? "h3-reference-file-terms-v1" : "derived-video-file-terms-v2",
				resolved.body,
				live.referenceFiles ? signedSlots(live.slots) : frameTypedSlots(live, resolved.row),
				resolved.row.contract,
				resolved.row.save ?? null,
				bound,
				blockers,
				record?.revision ?? null,
				live.files.map(({ position, stage }) => [
					position,
					stage.transform === "original" ? cleanupRules.original : cleanupRules.cleaned,
					neutralFilename(stage.mime),
				]),
				sharedFrames(live),
				{ enabled: setting.enabled, revision: setting.revision },
				revision,
				disclosure,
				quote,
				feeds.poyo ?? null,
				feeds.poyoBasis ?? null,
				...reviewManualTerms(resolved.row.key, manualPins),
				fileByteLimit.poyo,
				["POST", fileUploadRoutes.poyo, "Bearer", "multipart/form-data", "file", "default"],
				requiresConsent,
				...(live.referenceFiles ? [h3LocalReferenceRisk] : []),
			),
		};
	}
	function frameTermsNow(
		live: StagedVideoRequest,
		resolved: ResolvedVideoFile,
		revision: number,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
		record: PoyoVideoAccess,
	) {
		const { row, body } = resolved;
		const frame = row.frames ? startSize(live, modes) : undefined;
		const bound = localVideoWording(row, body, frame, undefined, live, modes);
		const blockers = videoBlockers(row, body, record);
		const current = videoTermsFor(
			live,
			resolved,
			bound,
			blockers,
			record,
			revision,
			feeds,
			setting,
			modes,
		);
		return (
			current && {
				...current,
				blockers,
				statements: [
					...statements(bound),
					...(live.referenceFiles ? [...current.disclosure, h3LocalReferenceRisk] : []),
				],
			}
		);
	}
	return { localVideoWording, videoTermsFor, frameTermsNow, videoBlockers };
}
