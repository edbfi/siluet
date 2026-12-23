import { continuationNotice } from "#lib/shared/image-studio/continued.ts";
import type { DerivedWording, ReviewedRow } from "#lib/shared/image-studio/derived-review.ts";
import { isLocalizedKey } from "#lib/shared/image-studio/references.ts";
import type { ReviewOperation } from "#lib/shared/image-studio/review.ts";
import type { ImageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import { reviewPriceExpiry } from "#lib/shared/image-studio/review-price.ts";
import { isToapisMuseImage2, musePixelTier } from "#lib/shared/media-catalog/muse.ts";
import { zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { seedreamSearchWire } from "#lib/shared/media-catalog/seedream-search.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import type { PricingProvider } from "#lib/shared/pricing/feeds.ts";
import type { ReviewedAccess } from "../review-access.ts";
import type { QueueInput, QueueReview } from "./request.ts";

export type ReviewTerms = QueueReview &
	ReviewedAccess & {
		quote: PriceEstimate;
		requiresConsent: boolean;
		/** A closed-absent row: Queue needs the D4 acknowledgement beside any consent. */
		requiresAcknowledgement?: boolean;
		deliveryNotice?: string;
		notice?: string;
		editDisclosure?: readonly string[];
		disclosure?: readonly string[];
		/** What a derived Review bound. */
		wording?: DerivedWording;
	};

const nonempty = (line: unknown) => typeof line === "string" && !!line.trim();
const filled = (list: unknown) => Array.isArray(list) && list.length > 0 && list.every(nonempty);

/** Require every applicable disclosure before accepting the Review token. */
export function hasDisclosure(
	input: QueueInput,
	terms: ReviewTerms,
	catalogRow: ReviewedRow | null,
	bound: DerivedWording | null,
) {
	const parent = "continues" in input.draft && input.draft.continues;
	if (parent) {
		if (
			terms.notice !== continuationNotice(parent) ||
			!bound ||
			JSON.stringify(terms.wording) !== JSON.stringify(bound) ||
			terms.requiresConsent !== true ||
			terms.quote?.status !== "unknown"
		)
			return false;
	} else if (terms.notice !== undefined) return false;
	if (!catalogRow) {
		if (input.operationKey.model === zImageModel.id) return filled(terms.disclosure);
		return input.draft.operation !== "edit" || filled(terms.editDisclosure);
	}
	const wording = terms.wording;
	if (!wording) return false;
	if (
		isLocalizedKey(catalogRow.key) &&
		(!bound?.edit ||
			terms.editDisclosure !== undefined ||
			terms.requiresAcknowledgement !== true ||
			!terms.quote ||
			terms.requiresConsent !== (terms.quote.status === "unknown") ||
			JSON.stringify(wording) !== JSON.stringify(bound))
	)
		return false;
	const muse = isToapisMuseImage2(catalogRow.key);
	const search =
		seedreamSearchWire in input.draft.options &&
		input.draft.options[seedreamSearchWire] === "web_search";
	if (
		wording.output?.mime !== bound?.output?.mime ||
		wording.output?.quality !== bound?.output?.quality ||
		wording.thinking !== bound?.thinking ||
		wording.safety !== bound?.safety ||
		(bound?.safety && JSON.stringify(wording.d4) !== JSON.stringify(bound.d4)) ||
		((bound?.output || bound?.thinking || bound?.safety || search || muse) &&
			wording.samePath !== bound?.samePath)
	)
		return false;
	const lines = wording.d4;
	if (
		!Array.isArray(lines) ||
		!lines.every(nonempty) ||
		![wording.samePath, wording.access, wording.gallery].every(nonempty) ||
		(catalogRow.d4.d4 !== "declared" && lines.length === 0)
	)
		return false;
	if (
		(bound?.priceConsent ||
			search ||
			(muse && "size" in input.draft.options && musePixelTier(input.draft.options.size))) &&
		(terms.quote?.status !== "unknown" ||
			(search && (terms.quote.advertisedUnitRate || terms.quote.advertisedSecondRate)))
	)
		return false;
	if (
		(bound?.priceConsent || search || muse) &&
		(!terms.quote ||
			terms.requiresConsent !== (!!input.files || terms.quote.status === "unknown") ||
			wording.priceConsent !== bound?.priceConsent ||
			!bound?.priceNotes?.length ||
			JSON.stringify(wording.priceNotes) !== JSON.stringify(bound.priceNotes))
	)
		return false;
	// Only plain O3 text has optional elements and no edit terms. Every other row needs its terms.
	if (!catalogRow.references || (catalogRow.references.max === 0 && bound && !bound.edit))
		return true;
	const edit = wording.edit;
	return (
		!!edit &&
		(!muse || (edit.order === bound?.edit?.order && edit.limit === bound?.edit?.limit)) &&
		filled(edit.disclosure) &&
		nonempty(edit.order) &&
		nonempty(edit.limit) &&
		(!bound?.edit?.fileLimits || filled(edit.fileLimits)) &&
		(!catalogRow.guides || nonempty(edit.guides)) &&
		(!input.files || filled(terms.editDisclosure))
	);
}

export function reviewExpiry(terms: ReviewTerms | null, quote: PriceEstimate | null) {
	const quoted = reviewPriceExpiry(quote ?? undefined);
	const price = terms?.provisional ? Math.min(terms.deadline, quoted ?? Infinity) : quoted;
	return terms?.files?.length
		? Math.min(...terms.files.map(({ stage }) => stage.deadline), price ?? Infinity)
		: price;
}

export function providerDisclosure(
	wording: DerivedWording | null,
	current: ReviewTerms | null,
	isEdit: boolean,
	modelId: string,
	operation: ReviewOperation,
	zImage: ImageReviewGuidance["zImage"],
) {
	if (wording) {
		// A derived edit shows its signed upload instructions for files and link requirements for URLs.
		// A series without references sends no link, so it shows neither.
		const edit = current?.editDisclosure ?? (isEdit ? wording.edit?.disclosure : undefined) ?? [];
		const lines = [...wording.d4, ...edit];
		return lines.length ? lines : undefined;
	}
	return modelId === zImageModel.id
		? (current?.disclosure ?? zImage[operation])
		: current?.editDisclosure;
}

export function costConsent(
	current: ReviewTerms | null,
	{ count, retryLimit }: Pick<QueueInput, "count" | "retryLimit">,
	catalogRow: ReviewedRow | null,
	fileCount: number,
	labels: ImageReviewGuidance["consent"],
	selectedProvider?: PricingProvider,
) {
	if (!current) return "";
	const consent = current.wording?.priceConsent;
	if (consent) return consent;
	if (count > 1 || retryLimit > 0) return labels.batch;
	if (
		catalogRow &&
		fileCount &&
		selectedProvider === "toapis" &&
		current.quote.status !== "unknown"
	)
		return labels.edit;
	if (catalogRow || selectedProvider !== "toapis") return labels.unknown;
	return current.quote.status === "known" ? labels.fallback : labels.standard;
}
