import { sql } from "drizzle-orm";
import type { ProviderId } from "../../../shared/providers/connections";
import {
	type InventoryKey,
	type ModelAccess,
	modelAccessAt,
} from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import type { providerStore } from "../../db/provider-store";

// Poyo has no per-model entitlement probe. Settings accepted the key through its balance read.
export const poyoAccessQuery = sql`SELECT revision,verified_at AS checked_at,'eligible' AS state
	FROM provider_credential WHERE provider='poyo' AND ciphertext IS NOT NULL`;
export const poyoAccessMessage = "Connect a balance-verified Poyo.ai key in Settings.";
/** A Poyo.ai key's balance-verified record. ToAPIs access comes from its inventory snapshot. */
export type PoyoVideoAccess = { revision: number; checked_at: number | null; state: "eligible" };

/** The key evidence a video Review shows and a claim reads again inside its transaction. */
export type VideoAccessEvidence =
	| { provider: "poyo"; record: PoyoVideoAccess | null | undefined }
	| { provider: "toapis"; access: ModelAccess; skipped: boolean };

// Pricing and editor reads can cross the inventory deadline before signing or claiming.
export function accessAt(evidence: VideoAccessEvidence, time: number): VideoAccessEvidence {
	if (evidence.provider !== "toapis") return evidence;
	return { ...evidence, access: modelAccessAt(evidence.access, time) };
}

export function videoAccessRevision(evidence: VideoAccessEvidence) {
	return evidence.provider === "poyo" ? evidence.record?.revision : evidence.access.revision;
}

export async function readVideoAccess(
	tx: Pick<InstallationTransaction, "get">,
	key: InventoryKey & { provider: ProviderId },
	readable: number | null,
	time: number,
): Promise<VideoAccessEvidence> {
	switch (key.provider) {
		case "poyo":
			return { provider: "poyo", record: await tx.get<PoyoVideoAccess>(poyoAccessQuery) };
		case "toapis":
			return {
				provider: "toapis",
				access: await inventoryAccess(
					tx,
					{ origin: toapisOrigin, scope: "video", key, readable },
					time,
				),
				skipped: false,
			};
	}
}

/** A manual check or key change can supersede a listing while pricing and editor reads run.
 * Read under the same installation lock as the Review grant. Keep a skipped check only
 * while it still describes the same stale snapshot. */
export async function reviewVideoAccess(
	tx: Pick<InstallationTransaction, "get">,
	key: InventoryKey & { provider: ProviderId },
	readable: number | null,
	record: PoyoVideoAccess | null | undefined,
	checked: { access: ModelAccess; skipped: boolean } | null,
	time: number,
): Promise<VideoAccessEvidence> {
	if (key.provider === "poyo") return { provider: "poyo", record };
	const current = await readVideoAccess(tx, key, readable, time);
	if (
		current.provider === "toapis" &&
		checked?.skipped &&
		current.access.state === "stale" &&
		current.access.revision === checked.access.revision &&
		current.access.checkedAt === checked.access.checkedAt
	)
		current.skipped = true;
	return current;
}

/** The saved key a video Review or claim reads, and Poyo.ai's balance-verified record. */
export function createVideoAccess({ use }: Installation, store: ReturnType<typeof providerStore>) {
	return {
		async current(provider: ProviderId = "toapis") {
			if (provider === "toapis")
				return { record: null, saved: await store.credential("toapis", undefined, "toapis-video") };
			const record = await use((db) => db.get<PoyoVideoAccess>(poyoAccessQuery));
			const saved = record && (await store.credential("poyo", record.revision, "poyo-balance"));
			return { record: saved ? record : null, saved };
		},
	};
}
