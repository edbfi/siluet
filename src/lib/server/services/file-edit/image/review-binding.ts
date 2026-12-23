import { singleFrameGifProfile } from "../../../../shared/image-studio/bria-gif";
import { continuationNotice } from "../../../../shared/image-studio/continued";
import { referenceFileByteLimit } from "../../../../shared/image-studio/derived";
import { derivedPricedInput } from "../../../../shared/image-studio/derived-request";
import {
	type DisclosedFile,
	fileByteLimit,
	type fileDisclosure,
	fileUploadRoutes,
	neutralFilename,
	type StageDescriptor,
} from "../../../../shared/image-studio/file-edit";
import { qwenWebpProfile } from "../../../../shared/image-studio/local-webp";
import type { SlotSources } from "../../../../shared/image-studio/references";
import { createImageReview } from "../../../../shared/image-studio/review";
import { estimateReviewPrice } from "../../../../shared/image-studio/review-price";
import { seedreamEligibilityNote } from "../../../../shared/image-studio/seedream-options";
import { expectedImageType } from "../../../../shared/media-catalog/formats";
import { modelLabel } from "../../../../shared/media-catalog/model-name";
import { seedream55Page } from "../../../../shared/media-catalog/toapis/seedream-5.5";
import type { CleaningSetting } from "../../../../shared/media-staging/cleaning";
import { estimateDerivedPrice } from "../../../../shared/pricing/derived-estimate";
import type { PriceEstimate } from "../../../../shared/pricing/estimate";
import type { PricingFeeds } from "../../../../shared/pricing/feeds";
import { accessBinding, type ModelAccess } from "../../../../shared/providers/inventory";
import { type ReviewManualPins, reviewManualTerms } from "../../../providers/poyo/review-manuals";
import { nanoEvidence } from "../../../providers/toapis/nano-evidence";
import { cleanupRules } from "../../media-cleanup/rules";
import type { StageMode } from "../../media-staging/stages";
import { requiresAcknowledgement } from "../../queue/acknowledgement";
import { derivedImageOutput, orderedSetFor } from "../../queue/contract";
import { positionedContractFor } from "../../queue/positioned-contract";
import { signedSlots } from "../accepted-binding";
import type { FileScope } from "../draft-review";
import type { DerivedFileRequest, FileRequest } from "../request";
import { matchesCleaning, slotByteLimit } from "../staged-files";
import type { Relationship } from "./nano";
import type { ResolvedImage } from "./resolution";

/**
 * Each slot as the request template types it: a public URL, or a staged image to upload. A draft
 * with guides also names each slot's wire (`image_urls[0]`, `reference_image_urls[k]`); every
 * other draft binds what it bound before.
 */
const typedSlots = (live: Pick<DerivedFileRequest, "slots" | "draft">) => {
	const own = live.draft.references?.length ?? 0;
	const named = live.draft.guides !== undefined;
	return live.slots.map((slot, index) => ({
		position: index + 1,
		...(named && {
			wire: index < own ? `image_urls[${index}]` : `reference_image_urls[${index - own}]`,
		}),
		...(slot.kind === "url" ? { kind: "url" } : { kind: "staged image", mime: slot.stage.mime }),
	}));
};

/** Bind the operation's admission profile to the verified bytes from either staging path. */
function formatTerms(
	mime: StageDescriptor["mime"],
	mode: StageMode,
	configured: number,
	qwenWebp: boolean,
) {
	if (mime === "image/gif") return [singleFrameGifProfile, mode.width, mode.height];
	if (mime !== "image/webp") return [];
	const profile = qwenWebp ? [qwenWebpProfile, slotByteLimit(configured, mime)] : ["still-webp-v1"];
	return [...profile, mode.width, mode.height];
}

export function imageReviewBinding(
	mac: (...parts: unknown[]) => string,
	now: () => number,
	disclose: typeof fileDisclosure,
	batch: boolean,
	manualPins?: ReviewManualPins,
) {
	/** Sign the submit's ordered slots and draft so replay needs no current catalog row. */
	function imageSignature(
		id: string,
		terms: string,
		scope: FileScope,
		live: FileRequest | DerivedFileRequest,
	) {
		const derived = "derived" in live;
		return mac(
			derived ? "derived-file-review-v1" : "file-review-v3",
			id,
			terms,
			scope.owner,
			scope.session,
			signedSlots(live.slots),
			...(derived ? [live.key, live.draft] : [live.draft, live.request]),
			...(derived && live.continues ? [live.continues] : []),
			1,
			0,
		);
	}

	function describeFiles(
		live: FileRequest | DerivedFileRequest,
		modes: readonly StageMode[],
		quote: PriceEstimate,
		sources?: SlotSources,
	) {
		const { provider, model } = live.input;
		const files: DisclosedFile[] = live.files.map(({ position, stage }, index) => ({
			position,
			transform: stage.transform,
			rotated: stage.transform === "original" && modes[index].rotated,
			...("derived" in live && { mime: stage.mime }),
		}));
		const price = quote.status === "unknown" ? "unknown" : "estimate";
		const label = modelLabel("derived" in live ? live.key : { provider, model, operation: null });
		const describe = (input: readonly DisclosedFile[]) =>
			disclose(provider, input, price, sources, undefined, label, batch);
		return {
			disclosure: describe(files),
			cleaned: () => describe(files.map((file) => ({ ...file, transform: "none" }))),
			requiresConsent: provider === "toapis" || quote.status === "unknown",
		};
	}

	/**
	 * The terms a file Review binds: the setting and its revision, every slot's rules and
	 * preparation, the disclosure, the price, each upload's wire and a ToAPIs key's access
	 * evidence. Files whose mode disagrees with the setting have none.
	 */
	function seedreamTerms(
		live: FileRequest,
		revision: number,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
		access: ModelAccess | null,
	) {
		if (!matchesCleaning(setting, live)) return null;
		const provider = live.input.provider;
		const { pricing, framing } = createImageReview(live.input, live.request);
		const quote = estimateReviewPrice(feeds, pricing, { count: 1, retryLimit: 0 }, now());
		const { disclosure, cleaned, requiresConsent } = describeFiles(live, modes, quote);
		return {
			quote,
			disclosure,
			requiresConsent,
			acceptance: {
				cleaned,
				feeds,
				rate: pricing.model,
				wording: provider === "toapis" ? [seedreamEligibilityNote, framing] : framing,
			},
			terms: mac(
				"file-disclosure-v3",
				live.files.map(({ position, stage }) => [
					position,
					stage.transform === "original" ? cleanupRules.original : cleanupRules.cleaned,
					neutralFilename(stage.mime),
				]),
				{ enabled: setting.enabled, revision: setting.revision },
				revision,
				disclosure,
				quote,
				feeds[provider] ?? null,
				fileByteLimit[provider],
				["POST", fileUploadRoutes[provider], "Bearer", "multipart/form-data", "file", "default"],
				requiresConsent,
				...(access ? [accessBinding(access)] : []),
				...(provider === "toapis" ? [seedreamEligibilityNote, seedream55Page.markdownSha256] : []),
				...(framing ? [framing] : []),
			),
		};
	}
	/**
	 * derived-file-terms-v1 binds the request template with its typed slots, the row's contract
	 * digest and every bound statement, the upload disclosure, the setting and its revision,
	 * each slot's preparation, the upload wire, the quote with its feed and price basis, and a
	 * set's Save contract.
	 */
	function derivedTerms(
		live: DerivedFileRequest,
		resolved: ResolvedImage,
		revision: number,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
		access: ModelAccess | null,
		relation?: Relationship,
	) {
		if (!matchesCleaning(setting, live) || live.continues !== relation?.continues) return null;
		const provider = live.input.provider;
		const { format, count } = derivedImageOutput(resolved.template);
		const estimate = estimateDerivedPrice(
			feeds,
			resolved.row,
			derivedPricedInput(resolved.template),
			now(),
		);
		const quote =
			relation && estimate.status !== "unknown"
				? ({ status: "unknown", reason: "unsupported-input", maxAttempts: 1 } as const)
				: estimate;
		const continuation = relation && {
			...relation,
			notice: continuationNotice(relation.continues),
			evidence: nanoEvidence,
		};
		const { disclosure, cleaned, requiresConsent } = describeFiles(
			live,
			modes,
			quote,
			resolved.sources,
		);
		// A set's Save contract (v2) follows from the key and the count; Review binds it too.
		const positioned = positionedContractFor(resolved.template);
		const save =
			positioned ??
			orderedSetFor(live.key, count, expectedImageType(format, live.key)?.type ?? null);
		const configured = referenceFileByteLimit(provider, resolved.row.references);
		return {
			quote,
			disclosure,
			requiresConsent,
			acceptance: {
				cleaned,
				feeds,
				rate: [resolved.row.rateKey, resolved.row.basis, resolved.row.price],
				wording: continuation ? [resolved.bound, continuation] : resolved.bound,
				d4: requiresAcknowledgement(resolved.row.d4),
			},
			terms: mac(
				"derived-file-terms-v1",
				resolved.template.body,
				typedSlots(live),
				resolved.row.contract,
				resolved.bound,
				...(continuation ? [continuation] : []),
				live.files.map(({ position, stage }, index) => [
					position,
					stage.transform === "original" ? cleanupRules.original : cleanupRules.cleaned,
					neutralFilename(stage.mime),
					...formatTerms(stage.mime, modes[index], configured, resolved.qwenWebp),
				]),
				{ enabled: setting.enabled, revision: setting.revision },
				revision,
				disclosure,
				quote,
				feeds[provider] ?? null,
				...(provider === "poyo"
					? [feeds.poyoBasis ?? null, ...reviewManualTerms(live.key, manualPins)]
					: []),
				configured,
				["POST", fileUploadRoutes[provider], "Bearer", "multipart/form-data", "file", "default"],
				requiresConsent,
				...(access ? [accessBinding(access)] : []),
				...(save ? [save] : []),
			),
		};
	}

	return { imageSignature, seedreamTerms, derivedTerms };
}
