// The closed-absent acknowledgement (D4) of a derived Queue request (G6, docs/decisions.md
// D4): how a request carries it, what a claim binds, and when a new claim needs it. Derived image,
// file and video requests share it, so every path keeps one contract.
import { queueingD4 } from "../../../shared/media-catalog/eligibility";
import {
	type FilteringEvidence,
	type FilteringProvider,
	queueEvidenceProblem,
} from "../../../shared/media-catalog/filtering";

/**
 * The request's acknowledgement, or null when the key is malformed: optional, valid only as
 * `true`, and refused on a Review. Only a new claim checks it against the row.
 */
export function parseAcknowledgement(value: Record<string, unknown>, action: "review" | "submit") {
	if (!Object.hasOwn(value, "acknowledgeD4")) return false;
	return action === "submit" && value.acknowledgeD4 === true ? true : null;
}

/** Whether a row queues only with the acknowledgement beside any consent. */
export const requiresAcknowledgement = (evidence: FilteringEvidence) =>
	evidence.d4 === "closed-absent";

/** A new claim carries the acknowledgement exactly when the row is closed-absent. */
export const acknowledgementMatches = (acknowledgeD4: boolean, evidence: FilteringEvidence) =>
	acknowledgeD4 === requiresAcknowledgement(evidence);

/**
 * The durable binding of an accepted derived Review. The acknowledgement binds its own claim, so
 * a claim bound before G6 replays unchanged. It is computed before the replay lookup.
 */
export function acceptedBinding(
	digest: (...parts: unknown[]) => string,
	signed: string,
	acceptUnknown: boolean,
	acknowledgeD4: boolean,
) {
	return acknowledgeD4
		? digest("accepted-d4-v1", signed, acceptUnknown, true)
		: digest("accepted-v1", signed, acceptUnknown);
}

/**
 * Only the queueing D4 states queue, as the projection's gate says, and a derived Review binds
 * its row's D4 wording: the disclosure of an open-absent row, the acknowledgement of a
 * closed-absent one.
 */
export const d4Blocked = (
	evidence: FilteringEvidence,
	bound: readonly string[],
	provider: FilteringProvider,
	key?: unknown,
) =>
	!queueingD4.includes(evidence.d4) ||
	queueEvidenceProblem(evidence, provider, bound, key) !== null;
