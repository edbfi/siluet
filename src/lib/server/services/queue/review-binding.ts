import {
	derivedPricedInput,
	type ImageTemplate,
} from "../../../shared/image-studio/derived-request";
import type { DerivedWording } from "../../../shared/image-studio/derived-review";
import type { editDisclosure } from "../../../shared/image-studio/edit-disclosure";
import { createImageReview } from "../../../shared/image-studio/review";
import { estimateReviewPrice } from "../../../shared/image-studio/review-price";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { originalSetLines } from "../../../shared/image-studio/set-review";
import { zImageDisclosure } from "../../../shared/image-studio/z-image";
import { expectedImageType } from "../../../shared/media-catalog/formats";
import { seedream55Page } from "../../../shared/media-catalog/toapis/seedream-5.5";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { accessBinding, type ModelAccess } from "../../../shared/providers/inventory";
import { legacyToapisOrigin, toapisOrigin } from "../../../shared/providers/toapis-origin";
import { type ReviewManualPins, reviewManualTerms } from "../../providers/poyo/review-manuals";
import type { CaptureBudget } from "../gallery/capture";
import { derivedImageOutput, orderedSetFor } from "./contract";
import { klingImagesDeliveryContract } from "./contracts/kling-images-delivery";
import { layerDeliveryContract } from "./contracts/layer-delivery";
import { MiB } from "./contracts/original-delivery";
import {
	productionSeedreamContract,
	seedreamDeliveryContract,
	seedreamIssuer,
} from "./contracts/seedream-delivery";
import type { DerivedLiveRequest } from "./derived";
import { positionedContractFor } from "./positioned-contract";
import type { LiveRequest } from "./request";
import { isProductionSeedream, type reviewSigner } from "./review-signature";

export const batchDisclosureVersion = "batch-terms-v1";

export function reviewBinding(
	digest: Awaited<ReturnType<typeof reviewSigner>>,
	discloseEdit: typeof editDisclosure,
	discloseZImage = zImageDisclosure,
	manualPins?: ReviewManualPins,
	captureLimits?: CaptureBudget,
) {
	function signature(
		id: string,
		terms: string,
		owner: string,
		live: LiveRequest,
		endpoint: "current" | "legacy" = "current",
	) {
		if (isProductionSeedream(id))
			return digest(
				seedreamIssuer,
				id,
				terms,
				owner,
				live.input.provider,
				live.request,
				live.count,
				live.retryLimit,
			);
		if (live.entry.modelId === "z-image")
			return digest("z-image-review-v1", id, terms, owner, live.entry.key, live.request, 1, 0);
		// The former URL exists only in the signed bytes, never in a dispatchable request.
		const request =
			endpoint === "legacy"
				? { ...live.request, url: `${legacyToapisOrigin}/v1/images/generations` }
				: live.request;
		if (live.count !== 1 || live.retryLimit !== 0) {
			return digest(
				"batch-review-v1",
				id,
				terms,
				owner,
				live.input.operation,
				live.input.provider,
				request,
				live.count,
				live.retryLimit,
			);
		}
		if (live.input.operation === "edit") {
			const { method, url, body } = request;
			return digest(
				"edit-review-v1",
				id,
				terms,
				owner,
				live.input.provider,
				method,
				url,
				body,
				1,
				0,
			);
		}
		return digest("review-v1", id, terms, owner, live.input.provider, live.request.body, 1, 0);
	}
	/** `access` is a ToAPIs Review's evidence, which its terms bind; Poyo.ai binds none. */
	function reviewTerms(
		live: LiveRequest,
		feeds: PricingFeeds,
		revision: number,
		time: number,
		access: ModelAccess | null = null,
	) {
		const provider = live.input.provider;
		const { pricing, framing } = createImageReview(live.input, live.request);
		const quote = estimateReviewPrice(
			feeds,
			pricing,
			{ count: live.count, retryLimit: live.retryLimit },
			time,
		);
		const requiresConsent = quote.status === "unknown" || provider === "toapis";
		const original = captureLimits
			? seedreamDeliveryContract(live, captureLimits)
			: productionSeedreamContract(live);
		const common = {
			quote,
			requiresConsent,
			...(original && { deliveryNotice: original.delivery.notice, original }),
		};
		const priceTerms = [
			revision,
			quote,
			requiresConsent,
			feeds[provider] ?? null,
			...(provider === "toapis" ? [toapisOrigin] : []),
			...(access ? [accessBinding(access)] : []),
			...(provider === "toapis" && live.input.model === "doubao-seedream-5-5"
				? [seedreamEligibilityNote, seedream55Page.markdownSha256]
				: []),
			...(framing ? [framing] : []),
			...(original ? [original] : []),
		];
		if (live.entry.modelId === "z-image") {
			const disclosure = discloseZImage(live.input.operation);
			return {
				...common,
				disclosure,
				terms: digest("z-image-terms-v1", ...priceTerms, disclosure),
			};
		}
		if (live.count !== 1 || live.retryLimit !== 0) {
			const disclosure = live.input.operation === "edit" ? discloseEdit(provider) : undefined;
			return {
				...common,
				...(disclosure && { editDisclosure: disclosure }),
				terms: digest(
					batchDisclosureVersion,
					...priceTerms,
					live.count,
					live.retryLimit,
					disclosure,
				),
			};
		}
		if (live.input.operation === "edit") {
			const disclosure = discloseEdit(provider);
			return {
				...common,
				editDisclosure: disclosure,
				terms: digest("edit-review-terms-v1", ...priceTerms, disclosure),
			};
		}
		return { ...common, terms: digest("review-terms-v1", ...priceTerms) };
	}
	/**
	 * derived-review-v1 signs what a submit carries, so a claimed Review replays without its row:
	 * the operation key and the draft exactly as submitted, at one request and zero retries.
	 */
	function derivedSignature(id: string, terms: string, owner: string, live: DerivedLiveRequest) {
		return digest("derived-review-v1", id, terms, owner, live.key, live.draft, 1, 0);
	}
	/**
	 * derived-terms-v1 binds the exact wire body, the row's contract digest and every bound
	 * statement. It is computed at Review and at a new claim, while the row exists. It binds the
	 * quote with the feed and the price basis it came from: an unknown price asks for consent, and
	 * a quote that changes or expires before the claim makes the Review stale.
	 */
	function derivedTerms(
		live: DerivedLiveRequest & { row: NonNullable<DerivedLiveRequest["row"]> },
		request: ImageTemplate,
		wording: DerivedWording,
		feeds: PricingFeeds,
		revision: number,
		time: number,
		access: ModelAccess | null = null,
	) {
		// The quote prices the exact body sent, with the row's fixed values and its `n`.
		const quote = estimateDerivedPrice(feeds, live.row, derivedPricedInput(request), time);
		// A set's Save contract (v2) follows from the key and the count; Review binds it too.
		const { format, count } = derivedImageOutput(request);

		const layer = captureLimits && layerDeliveryContract(live, request, captureLimits);
		const original =
			layer ??
			(captureLimits && klingImagesDeliveryContract(live, request, captureLimits, manualPins));
		// The guarded claim already includes its exact Save contract.
		const save =
			original ??
			positionedContractFor(request) ??
			orderedSetFor(live.key, count, expectedImageType(format, live.key)?.type ?? null);
		const bound = layer
			? { ...wording, gallery: layer.delivery.notice }
			: original
				? {
						...wording,
						images: originalSetLines(
							live.row,
							live.draft.options,
							original.delivery.capture.bytes / MiB,
						),
						gallery:
							"Gallery shows only verified images. Jobs keeps each saved original in delivery order.",
					}
				: wording;
		const requiresConsent = quote.status === "unknown";
		const priceTerms = [
			revision,
			quote,
			requiresConsent,
			...(live.key.provider === "toapis"
				? [feeds.toapis ?? null, toapisOrigin, access && accessBinding(access)]
				: [
						feeds.poyo ?? null,
						feeds.poyoBasis ?? null,
						...reviewManualTerms(live.key, manualPins),
					]),
		];
		return {
			quote,
			requiresConsent,
			wording: bound,
			...(original && { deliveryNotice: original.delivery.notice, original }),
			terms: digest(
				"derived-terms-v1",
				...priceTerms,
				request.body,
				live.row.contract,
				bound,
				...(save ? [save] : []),
			),
		};
	}
	return { digest, signature, reviewTerms, derivedSignature, derivedTerms };
}
