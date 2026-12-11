import { queueRevision, queueRevisionDate } from "../media-catalog/image-queue";
import {
	derivedWordingForSchema,
	poyoSamePathSentence,
	poyoSchemaSentence,
} from "./derived-review";

const schemaSentence = poyoSchemaSentence(queueRevision, queueRevisionDate);
export const samePathSentence = poyoSamePathSentence(schemaSentence);

/** The Review wording bound to the server's pinned schema. */
export const derivedWording = derivedWordingForSchema.bind(null, schemaSentence);
