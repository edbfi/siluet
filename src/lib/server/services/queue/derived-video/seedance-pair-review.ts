import { standardProfile } from "../../../../shared/gallery/limits";
import {
	type AccessInputs,
	accessText,
	resolveAccess,
} from "../../../../shared/providers/inventory";
import {
	assetReviewDisclosure,
	fallbackPriceDisclosure,
} from "../../../../shared/video-studio/seedance-review";
import { toapisVideoSubmitUrl } from "../../../providers/toapis/video";
import {
	areaLimit,
	contentCredentialsByteLimit,
	edgeLimit,
	movieByteLimit,
	saveBounds,
	videoByteLimit,
} from "../../video-media/limits";
import { acceptedBinding, acknowledgementMatches, d4Blocked } from "../acknowledgement";
import { pairBinding } from "../contracts/happywan-pair-claim";
import { qualifiedBudget } from "../contracts/original-delivery";
import type { Sign } from "../contracts/sealed-input";
import {
	pairQuote,
	seedancePairEnvelope,
	seedancePairProfile,
} from "../contracts/seedance-pair-claim";
import { sealSharedJob } from "../contracts/shared-video-claim";
import { sameContract, sharedReviewId, sharedToken } from "../review-signature";
import type { DerivedVideoRequest } from "./request";
import { derivedVideoWording } from "./review";
import { count } from "./review/common";
import { unknownTotalAcceptance } from "./review/toapis/disclosures";
import { frameDeposit } from "./review/toapis/terms";
import type { DerivedVideoRows } from "./rows";
import { projectSeedanceTextPair } from "./seedance-pair";
import { statements } from "./wording";

type Context = {
	sign: Sign;
	owner: string;
	key: string;
	access: AccessInputs;
	now: number;
	rows: DerivedVideoRows;
};

function validTime(now: number) {
	return Number.isInteger(now) && now >= 0 && now <= 0xffffffffffff;
}

function signature(
	sign: Sign,
	id: string,
	digest: string,
	owner: string,
	live: DerivedVideoRequest,
) {
	return sign("shared-pair-review-v1", id, digest, owner, live.key, live.draft, 1, 0);
}

// A replay authenticates the original click without a current listing, credential or catalog row.
export function seedancePairAcceptance(sign: Sign, owner: string, live: DerivedVideoRequest) {
	if (
		!owner ||
		live.acceptUnknown !== true ||
		live.acceptTerms !== true ||
		typeof live.token !== "string"
	)
		return null;
	const match = sharedToken.exec(live.token);
	if (!match) return null;
	const [, id, digest, signed] = match;
	if (!sameContract(signed, signature(sign, id, digest, owner, live))) return null;
	const accepted = acceptedBinding(sign, signed, true, live.acknowledgeD4);
	return { id, token: live.token, binding: pairBinding(sign("accepted-terms-v1", accepted, true)) };
}

// Pure offline qualification. The archive must supply fresh evidence and the original
// credential under its claim lock. Never retain the prompt or raw credential.
function terms(
	id: string,
	live: DerivedVideoRequest,
	{ sign, owner, key, access, now, rows }: Context,
) {
	const current = projectSeedanceTextPair(live, rows);
	if (!current || !owner || !key) return null;
	const { row, body } = current;
	const { prompt, ...settings } = body;
	if (typeof prompt !== "string" || !prompt.trim()) return null;
	const profile = seedancePairProfile(id, settings);
	const listing = resolveAccess(row.key, "video", access, now);
	if (
		!profile ||
		profile.evidence !== current.digest ||
		profile.rowDigest !== row.contract ||
		toapisVideoSubmitUrl !== "https://api.toapis.com/v1/videos/generations" ||
		!listing.revision ||
		listing.revision < 1 ||
		!Number.isSafeInteger(listing.revision) ||
		listing.state !== "listed" ||
		listing.checkedAt === null ||
		!validTime(listing.checkedAt) ||
		!acknowledgementMatches(live.acknowledgeD4, row.d4)
	)
		return null;

	const { video, frame, capture, notice } = profile.delivery;
	const bounds = saveBounds(video.seconds);
	if (
		!qualifiedBudget(capture) ||
		frame.bytes !== standardProfile.bytes ||
		frame.pixels !== standardProfile.pixels ||
		frame.edge !== standardProfile.edge ||
		row.save?.seconds !== video.seconds ||
		video.bytes !== videoByteLimit ||
		video.movieBytes !== movieByteLimit ||
		video.contentCredentialsBytes !== contentCredentialsByteLimit ||
		video.displayed.edge !== edgeLimit ||
		video.displayed.area !== areaLimit ||
		bounds.presented !== video.seconds + video.allowance ||
		bounds.video !== video.videoSamples ||
		bounds.audio(960) !== video.audioSamples960
	)
		return null;

	const written = derivedVideoWording(row, body);
	if (d4Blocked(row.d4, written.d4, "toapis", row.key)) return null;
	const outputCount =
		row.key.model === "seedance-2-fast" ? written.output : "ToAPIs specifies one video.";
	const MiB = 1024 * 1024;
	const wording = {
		...written,
		samePath: `Siluet checks paired video and last-frame requests offline on Seedance 2 Fast. Mini shares this request format. ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}).`,
		access: accessText(listing, row.key.model),
		routing: `${fallbackPriceDisclosure} ${assetReviewDisclosure} After a lost reply, use Check submission to look up this request. Siluet never resubmits it.`,
		output: `${outputCount} Request an MP4 and its last frame. BytePlus describes a JPEG matching the video dimensions and watermark setting. ToAPIs guarantees none of these. The frame may be absent and its lifetime is unknown.`,
		price: `${body.tools ? written.price : frameDeposit} Any surcharge for the frame is unknown.`,
		save: `${notice} This request cannot fall back to ordinary video Save. Preview requires an AVC SDR MP4 with optional AAC-LC audio, up to ${count(video.bytes / MiB)} MiB, ${count(video.displayed.edge)} px per edge and ${count(video.displayed.area)} total pixels. Allow ${video.seconds} seconds plus ${video.allowance} second for rounding. JPEG preview requires an upright image up to ${count(frame.bytes / MiB)} MiB, ${count(frame.pixels)} pixels and ${count(frame.edge)} px per edge.`,
		acceptance: unknownTotalAcceptance,
		terms:
			"I accept Gallery’s Save limits and the risk of a charge even if either file is missing or cannot be saved. I authorize one submission with no uploads and no submission retries.",
	};
	const targetDigest = sign(`seedance-pair-target-v${profile.version}`, id, {
		...body,
		client_business_id: profile.correlation,
	});
	const stored = seedancePairEnvelope(profile, targetDigest);
	const digest = sign(
		"shared-pair-terms-v1",
		toapisVideoSubmitUrl,
		key,
		listing,
		pairQuote,
		wording,
		stored,
	);
	const signed = signature(sign, id, digest, owner, live);
	return {
		body,
		profile,
		stored,
		revision: listing.revision,
		wording,
		token: [id, digest, signed].join("."),
	};
}

export function reviewSeedanceTextPair(live: DerivedVideoRequest, context: Context) {
	if (
		!validTime(context.now) ||
		live.acceptUnknown !== false ||
		live.acceptTerms !== undefined ||
		live.token !== undefined
	)
		return null;
	const current = terms(sharedReviewId(context.now), live, context);
	if (!current) return null;
	return {
		wording: current.wording,
		token: current.token,
		quote: pairQuote,
		requiresConsent: true,
		acceptUnknown: false,
		requiresTerms: true,
		acceptTerms: false,
	} as const;
}

export function issueSeedanceTextPair(live: DerivedVideoRequest, context: Context) {
	return prepareSeedanceTextPair(live, context)?.job ?? null;
}

// Keep the wire body in memory, separate from the durable agreement.
export function prepareSeedanceTextPair(live: DerivedVideoRequest, context: Context) {
	if (!validTime(context.now)) return null;
	const { sign, now } = context;
	const click = seedancePairAcceptance(sign, context.owner, live);
	if (!click) return null;
	const { id, binding } = click;
	const current = terms(id, live, context);
	if (!current || !sameContract(click.token, current.token)) return null;
	const { profile, stored, revision, wording } = current;
	const agreement = {
		id,
		provider: profile.operationKey.provider,
		model: profile.operationKey.model,
		operation: profile.operationKey.operation,
		revision,
		binding,
		quote: JSON.stringify(pairQuote),
		accepted_unknown: 1,
		video_terms: JSON.stringify(statements(wording)),
		save_seconds: profile.delivery.video.seconds,
		business_id: profile.correlation,
		created_at: now,
	};
	const seal = sealSharedJob(sign, agreement, stored, "shared-pair-claim-v1");
	return {
		body: current.body,
		job: { ...agreement, contract: JSON.stringify({ ...stored, seal }) },
	};
}
