import { queueRevision, queueRevisionDate } from "../media-catalog/image-queue";
import {
	draftWording,
	poyoSamePathSentence,
	poyoSchemaSentence,
	type ReviewedRow,
	reviewGuidanceForSchema,
} from "./derived-review";

const schemaSentence = poyoSchemaSentence(queueRevision, queueRevisionDate);
export const samePathSentence = poyoSamePathSentence(schemaSentence);

export const reviewGuidance = reviewGuidanceForSchema.bind(null, schemaSentence);

/** The Review wording bound to the server's pinned schema. */
export function derivedWording(
	row: ReviewedRow,
	options?: Readonly<Record<string, unknown>>,
	references?: number,
	localGif?: boolean,
	elementViews?: readonly number[],
) {
	return draftWording(reviewGuidance(row), row, options, references, localGif, elementViews);
}
