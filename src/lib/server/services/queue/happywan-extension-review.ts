import { timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { poyoExtensionEvidence } from "../../../../../scripts/media-catalog/providers/poyo/happywan-extension";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { d4Acknowledgement } from "../../../shared/media-catalog/filtering";
import { poyoAccessNote } from "../../../shared/media-catalog/review-evidence";
import { isPricingClock } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { poyoFeedExpiryMs } from "../../../shared/pricing/poyo-feed";
import { toapisFeedExpiryMs } from "../../../shared/pricing/toapis-feed";
import {
	type AccessInputs,
	accessBinding,
	accessLine,
	resolveAccess,
} from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { saveAllowanceSeconds } from "../../../shared/video-studio/save-profile";
import {
	fallbackPriceDisclosure,
	unknownVideoPriceAcceptance,
} from "../../../shared/video-studio/seedance-review";
import { imageStagingLimit } from "../../db/gallery-staging";
import { isRecord } from "../../providers/connection-check";
import type { toapisExtensionEvidence } from "../../providers/toapis/video/happywan-extension-evidence";
import type { CaptureBudget } from "../gallery/capture";
import { freeSpaceFloor } from "../media-staging/disk-space";
import type { PoyoVideoAccess } from "../providers/video-access";
import {
	contentCredentialsByteLimit,
	happyWanPreviewTrial,
	movieByteLimit,
	videoByteLimit,
} from "../video-media/limits";
import { capture, MiB, qualifiedBudget } from "./contracts/original-delivery";
import {
	unknownTotalAcceptance,
	watermarkDisclosure,
} from "./derived-video/review/toapis/disclosures";
import { happyWanExtension } from "./happywan-extension";

type Sign = (...parts: unknown[]) => string;
type Evidence = ReturnType<typeof poyoExtensionEvidence | typeof toapisExtensionEvidence>;
type Context = {
	now: number;
	feeds: PricingFeeds;
	evidence: Evidence;
	access: AccessInputs | PoyoVideoAccess | null;
};

function eligibility(key: NonNullable<Evidence>["key"], access: Context["access"], now: number) {
	if (
		!access ||
		access.revision === null ||
		!Number.isSafeInteger(access.revision) ||
		access.revision < 1
	)
		return null;
	if (key.provider === "poyo") {
		if (
			!("state" in access) ||
			access.state !== "eligible" ||
			access.checked_at === null ||
			!isPricingClock(access.checked_at) ||
			access.checked_at > now
		)
			return null;
		return { binding: access, text: poyoAccessNote };
	}
	if (!("snapshot" in access) || !access.snapshot || !isPricingClock(access.snapshot.checkedAt))
		return null;
	const listed = resolveAccess(key, "video", access, now);
	if (listed.state !== "listed") return null;
	return {
		binding: { ...accessBinding(listed), origin: toapisOrigin },
		text: accessLine(listed, key.model).text,
	};
}

// Neither bundle has a reviewed extension rate. Bind the relevant feed and its
// validity window without applying a text, frame or reference price to this clip.
function pricing(provider: "poyo" | "toapis", feeds: PricingFeeds, now: number) {
	const feed = feeds[provider];
	if (!feed) return null;
	const expires = feed.provider === "poyo" ? poyoFeedExpiryMs(feed, now) : toapisFeedExpiryMs(feed);
	return {
		feed,
		expires,
		expired: now >= expires,
		...(feed.provider === "poyo" && { basis: feeds.poyoBasis ?? null }),
	};
}

function schemaNote(sources: NonNullable<Evidence>["sources"]) {
	if ("generation" in sources) {
		const { accessed, sha256 } = sources.generation;
		return `API reference read ${accessed} (${sha256.slice(0, 7)}).`;
	}
	const { catalog, openapi } = sources;
	return `Catalog schema published ${catalog.publishedAt.slice(0, 10)} (${catalog.revision.slice(0, 7)}). OpenAPI read ${openapi.date} (${openapi.sha256.slice(0, 7)}).`;
}

// Offline terms only. The server supplies fresh evidence for the selected key.
// This creates neither a Review ID nor permission to issue a job.
export function happyWanExtensionReview(
	sign: Sign,
	key: unknown,
	draft: unknown,
	context: Context,
) {
	return reviewedExtension(sign, key, draft, context)?.review ?? null;
}

// Offline only. The caller supplies current server evidence, credential access and
// capture limits. Never forward the candidate or expose the raw body in Review.
export function happyWanExtensionHandoff(
	sign: Sign,
	key: unknown,
	draft: unknown,
	context: Context & { captureLimits: CaptureBudget },
	candidate: unknown,
) {
	if (!qualifiedBudget(context.captureLimits) || !isRecord(candidate)) return null;
	const { terms, ...request } = candidate;
	if (typeof terms !== "string" || !/^[0-9a-f]{64}$/.test(terms)) return null;
	const current = reviewedExtension(sign, key, draft, context);
	if (!current) return null;
	const { review, body } = current;
	const signed = Buffer.from(review.terms);
	if (signed.length !== terms.length || !timingSafeEqual(Buffer.from(terms), signed)) return null;
	const consent =
		"input" in body
			? { acceptUnknown: true, acknowledgeD4: true }
			: { acceptUnknown: true, acceptTerms: true };
	return isDeepStrictEqual(request, { consent, body }) ? body : null;
}

function reviewedExtension(
	sign: Sign,
	key: unknown,
	draft: unknown,
	{ now, feeds, evidence, access }: Context,
) {
	if (!evidence || !isPricingClock(now)) return null;
	const request = happyWanExtension(key, draft);
	if (!request || canonicalJson(key) !== canonicalJson(evidence.key)) return null;
	const eligible = eligibility(evidence.key, access, now);
	if (!eligible) return null;
	const { provider, model } = evidence.key;
	const api = provider === "toapis";
	const name = api ? "ToAPIs" : "Poyo.ai";
	const { body, preview, hostname, instruction, template, direction } = request;
	const output = "input" in body ? body.input : body;
	const audio = "input" in body ? body.input.generate_audio : body.audio;
	const { bounds, ...profile } = happyWanPreviewTrial;
	const { edge, area } = profile.displayed;
	const review = {
		hostname,
		instruction,
		direction,
		preview,
		access: eligible.text,
		selection: `Length of returned clip · ${output.duration} s · ${output.resolution} · Audio ${audio ? "on" : "off"} · Adaptive. ${name} chooses the frame based on your clip and prompt.`,
		quote: { status: "unknown", reason: "rate-unavailable", maxAttempts: 1 },
		disclosures: [
			`One potentially billable request to ${name}. No uploads or automatic retries. If the reply is lost or unexpected, Siluet may be unable to find a task you paid for.`,
			...(model === "happywan-prime"
				? [
						`HappyWan Standard is the reference for this ${name} request. Prime has not been individually qualified or tested. ${schemaNote(evidence.sources)}`,
					]
				: []),
			`${name} receives the full link, including the query and fragment. Siluet checks URL syntax only. The provider checks the file. An expired link can cause failure.`,
			"Use one downloadable MP4 or MOV up to 200 MB and 2–45 seconds. H.264 or H.265, 24–60 fps including variable frame rates, 240–4,096 px per edge and up to 8:1. MP4 audio can be AAC or MP3. MOV also accepts PCM.",
			"The opening instruction asks for one end. Your description or the provider’s interpretation can change the direction or whether the result includes the original. The request may fail or produce a different clip and still incur a charge.",
			"Input and output are billed separately, up to 45 seconds each or 90 seconds of media. The source length, routing and rounding are unknown. Siluet has no verified extension rate, total or maximum charge.",
			...("watermark" in body
				? [
						seedreamEligibilityNote,
						fallbackPriceDisclosure,
						watermarkDisclosure(body.watermark),
						"ToAPIs may truncate the prompt. The result count is unstated. ToAPIs may charge for multiple clips even though Siluet saves none.",
					]
				: [
						"Poyo.ai documents one video. Reported task credits and changes in your wallet can differ.",
					]),
			`Offline trial only. Save and export each need up to ${capture.bytes / MiB} MiB, with ${Number(freeSpaceFloor) / MiB} MiB kept free. A failed Save may still incur a charge. A saved original can be exported offline without a preview.`,
			`Preview requires a compatible AVC MP4 up to ${videoByteLimit / MiB} MiB, ${movieByteLimit / MiB} MiB of movie metadata, ${edge.toLocaleString("en-US")} px per edge and ${area.toLocaleString("en-US")} pixels. The ${evidence.save.seconds}-second limit allows ${saveAllowanceSeconds} second for rounding.`,
		],
		consent: api
			? {
					acceptUnknown: false,
					acceptTerms: false,
					acceptance: unknownTotalAcceptance,
					terms:
						"I accept the Save limits and the risk of a charge for a clip that cannot be saved.",
				}
			: {
					acceptUnknown: false,
					acknowledgeD4: false,
					acceptance: unknownVideoPriceAcceptance,
					d4: d4Acknowledgement("both"),
				},
	} as const;
	const signed = {
		...review,
		terms: sign(
			"happywan-extension-terms-v1",
			canonicalJson({
				evidence,
				delivery: {
					capture,
					exportBytes: capture.bytes,
					stagingBytes: imageStagingLimit,
					freeBytes: Number(freeSpaceFloor),
					preview: {
						...profile,
						videoByteLimit,
						movieByteLimit,
						contentCredentialsByteLimit,
						saveAllowanceSeconds,
						presented: bounds.presented,
						videoSamples: bounds.video,
						audioSamples: { 960: bounds.audio(960), 1024: bounds.audio(1024) },
					},
				},
				access: eligible.binding,
				pricing: pricing(provider, feeds, now),
				review,
				template,
				wire: sign("happywan-extension-wire-v1", canonicalJson(body)),
			}),
		),
	};
	return { review: signed, body };
}
