// What a ToAPIs model's access evidence says (docs/SPEC-catalog-engine.md "Shared ToAPIs
// inventory snapshot (G9)"). Browser-safe: Review, Settings and the claim share these rules.

import { toapisOrigin } from "./toapis-origin";

/** The output media of a ToAPIs operation: the model list Siluet reads for it. */
export type InventoryScope = "image" | "video";
export const inventoryScopes = ["image", "video"] as const;

/** A snapshot this old, or dated in the future, is stale. */
export const inventoryFreshMs = 86_400_000;

export type InventoryKey = { provider: string; model: string; route: string; operation: string };

export type InventoryOutcome = "succeeded" | "rejected" | "unavailable";

/** A readable credential revision and the scoped listing returned for it. */
export type AccessInputs = {
	/** The readable saved key's revision, or null without one. */
	revision: number | null;
	snapshot: {
		origin: string;
		scope: InventoryScope;
		revision: number;
		checkedAt: number;
		outcome: InventoryOutcome;
		models: readonly string[] | null;
	} | null;
};

export type AccessState = "listed" | "absent" | "unchecked" | "failed" | "stale" | "disconnected";

/** The access evidence a Review shows and binds: revision, state, check time and basis. */
export type ModelAccess = {
	state: AccessState;
	revision: number | null;
	checkedAt: number | null;
	basis: "snapshot" | "none";
	/** Why a recorded check failed. */
	failure?: "rejected" | "unavailable";
};

export const isFresh = (checkedAt: number, now: number) =>
	checkedAt <= now && now - checkedAt < inventoryFreshMs;

/** Reads and writes between the snapshot read and Review or claim can cross its deadline. */
export function modelAccessAt(access: ModelAccess, time: number): ModelAccess {
	if (access.state !== "listed" && access.state !== "absent") return access;
	if (access.checkedAt !== null && isFresh(access.checkedAt, time)) return access;
	return { ...access, state: "stale" };
}

export function resolveAccess(
	key: InventoryKey,
	scope: InventoryScope,
	inputs: AccessInputs,
	now: number,
): ModelAccess {
	const { revision, snapshot } = inputs;
	if (revision === null) return { state: "disconnected", revision, checkedAt: null, basis: "none" };
	if (
		key.provider !== "toapis" ||
		snapshot?.origin !== toapisOrigin ||
		snapshot.scope !== scope ||
		snapshot.revision !== revision
	)
		return { state: "unchecked", revision, checkedAt: null, basis: "none" };
	const { checkedAt, outcome } = snapshot;
	if (outcome !== "succeeded")
		return { state: "failed", revision, checkedAt, basis: "snapshot", failure: outcome };
	if (!isFresh(checkedAt, now)) return { state: "stale", revision, checkedAt, basis: "snapshot" };
	return {
		state: snapshot.models?.includes(key.model) ? "listed" : "absent",
		revision,
		checkedAt,
		basis: "snapshot",
	};
}

/** Only a fresh listing allows Queue. */
export const accessQueues = (access: ModelAccess) => access.state === "listed";

/** The state of a check that could not reach ToAPIs, which records nothing. */
export const skippedText = "Siluet could not reach ToAPIs. Nothing was recorded.";
export const disconnectedText = "Connect a readable ToAPIs model key in Settings.";
export const uncheckedText = "Check ToAPIs model access.";
export const staleText = "The ToAPIs model list is more than 24 hours old. Check again.";
export const listingCaveat =
	"A listing is not evidence of entitlement, filtering compatibility or price.";
export const utcTime = (time: number) =>
	`${new Date(time).toISOString().slice(0, 19).replace("T", " ")} UTC`;

/** The line Settings and Review show for one exact model. */
export function accessText(access: ModelAccess, model: string) {
	const at = access.checkedAt === null ? "" : utcTime(access.checkedAt);
	switch (access.state) {
		case "listed":
			return `ToAPIs listed ${model} for this key at ${at}.`;
		case "absent":
			return `ToAPIs did not list ${model} for this key at ${at}.`;
		case "failed":
			return `The ToAPIs model check failed at ${at} (${access.failure === "rejected" ? "key refused" : "service unavailable"}). Check again.`;
		case "stale":
			return staleText;
		case "unchecked":
			return uncheckedText;
		case "disconnected":
			return disconnectedText;
	}
}

export function rateLimitText(retryAfterSeconds: number) {
	return `Three checks a minute per scope. Try again in ${Math.max(1, Math.ceil(retryAfterSeconds))} s.`;
}

/** What a Review shows for its exact ToAPIs model: the state, its line and whether it queues. */
export function accessLine(access: ModelAccess, model: string, skipped = false) {
	return {
		state: access.state,
		queues: accessQueues(access),
		text: skipped ? skippedText : accessText(access, model),
	};
}

/** The access evidence a Review's terms digest binds. */
export const accessBinding = ({ revision, state, checkedAt, basis }: ModelAccess) => ({
	revision,
	state,
	checkedAt,
	basis,
});
