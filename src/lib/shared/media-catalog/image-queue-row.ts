import type { ReviewGuidance } from "../image-studio/derived-review";
import type { imageReviewFiltering } from "../image-studio/review-filtering";
import type { ImageReviewGuidance } from "../image-studio/review-guidance";
import { imagesField } from "./image-counts";
import { expandRows, type Tabulated } from "./projection-tables";
import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import {
	type ImageQueueOperation,
	type ImageQueueRow,
	type QueueKey,
	sameQueueKey,
	type ToapisImageRow,
} from "./queue-row";
import { type ReleasedImageOperation, releasedImageOperations } from "./registry";

type Filtering = ReturnType<typeof imageReviewFiltering>;

/** Expand guidance alongside the operations it describes, without changing signed rows. */
export function expandImageComposer(catalog: {
	poyoImageComposer: TabulatedQueue;
	toapisImageComposer: TabulatedQueue;
	positionedLayer: ImageQueueRow;
	review: ImageReviewGuidance;
	seedreamRequirement: string;
	guidance: Tabulated;
}) {
	const rows = [
		...expandQueueRows<ImageQueueRow>(catalog.poyoImageComposer),
		...expandQueueRows<ToapisImageRow>(catalog.toapisImageComposer),
		catalog.positionedLayer,
	];
	// Only the derived rows have Review terms. The final rows carry released filtering.
	const entries = [...rows, ...releasedImageOperations];
	const guidance = expandRows<ReviewGuidance & { filtering: Filtering }>(catalog.guidance).map(
		({ filtering, ...terms }) => ({ filtering, terms }),
	);
	const { sourcePreview, fields, confirm } = catalog.review ?? {};
	if (
		// The composer reads into these groups as it mounts.
		![
			fields?.prompt?.generate,
			fields?.prompt?.edit,
			fields?.operations,
			fields?.search,
			sourcePreview,
			confirm,
		].every(Boolean) ||
		!catalog.seedreamRequirement ||
		guidance.length !== entries.length ||
		guidance.some(({ filtering }) => !filtering) ||
		rows.some((row, index) => {
			const { imageCount, reference } = guidance[index].terms;
			return (
				!!imagesField(row) !== !!imageCount ||
				(row.references &&
					(!reference?.intro ||
						!reference.disclosure?.length ||
						!reference.requirement ||
						(row.guides && (!reference.sourceIntro || !reference.guideHelp))))
			);
		})
	)
		throw new Error("Incomplete Image Review guidance.");
	return {
		rows,
		review: catalog.review,
		seedreamRequirement: catalog.seedreamRequirement,
		filteringFor(key: QueueKey | ReleasedImageOperation["key"]) {
			const index = entries.findIndex(
				({ key: current }) =>
					current.provider === key.provider &&
					current.model === key.model &&
					current.operation === key.operation &&
					current.route === key.route,
			);
			if (index < 0) throw new Error("Missing Image Review filtering.");
			return guidance[index].filtering;
		},
		guidanceFor: (key: QueueKey) =>
			guidance[rows.findIndex((row) => sameQueueKey(row.key, key))]?.terms,
	};
}

/** Try the preferred operations in order. A picker choice cannot disambiguate routes. */
export function imageChoiceRowFor(
	rows: readonly (ImageQueueRow | ToapisImageRow)[],
	provider: QueueKey["provider"],
	model: string,
	...operations: ImageQueueOperation[]
) {
	for (const operation of operations) {
		const matches = rows.filter(
			({ key }) => key.provider === provider && key.model === model && key.operation === operation,
		);
		if (matches.length > 1) return undefined;
		if (matches.length === 1) return withPricing(matches[0]);
	}
}

/** Resolve a composer row for an exact operation key. */
export function imageQueueRowFor(rows: readonly (ImageQueueRow | ToapisImageRow)[], key: QueueKey) {
	return withPricing(rows.find((row) => sameQueueKey(row.key, key)));
}

function withPricing(row: ImageQueueRow | ToapisImageRow | undefined) {
	if (!row || "basis" in row) return row;
	// ToAPIs prices the exact request by model and has no separate rate key or basis.
	return { ...row, rateKey: null, basis: "" };
}
