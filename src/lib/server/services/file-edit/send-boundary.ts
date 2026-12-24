import type { ProviderId } from "../../../shared/providers/connections";
import type { Installation, InstallationTransaction } from "../../db/installation";
import {
	nextProviderStart,
	recordProviderStart,
	submitCooldown,
	withdrawSubmitStart,
} from "../../db/provider-gate";
import { localSubmitHold } from "../../db/submit-holds";
import { withProviderSendLock } from "../queue/submit-gate";

type Cooldown = { reason: "cooldown"; until: number };

export function fileSendBoundary<T, const Stop extends { reason: string } = never>(
	db: Installation,
	provider: ProviderId,
	kind: "upload" | "edit",
	clock: () => number,
	mark: (tx: InstallationTransaction, time: number) => Promise<Stop | undefined>,
	send: () => Promise<T>,
	handoff?: {
		check: () => Stop | { reason: "destination" } | undefined;
		undo: (tx: InstallationTransaction, time: number, cooldown?: Cooldown) => Promise<void>;
	},
) {
	return withProviderSendLock(db, provider, () =>
		db.use(async (conn) => {
			const rollback = Symbol();
			let refused: ReturnType<NonNullable<typeof handoff>["check"]> | Cooldown;
			const cooldown = (): Cooldown | undefined => {
				const until = localSubmitHold(db.id, provider);
				if (!until || until <= clock()) return;
				return { reason: "cooldown", until };
			};
			let start: number | undefined;
			let time = 0;
			const stop = await conn
				.transaction(
					async (tx) => {
						time = clock();
						const until =
							kind === "edit"
								? await nextProviderStart(tx, provider, "submit", time)
								: await submitCooldown(tx, provider);
						if (until > time) return { reason: "cooldown", until } as const;
						refused = handoff?.check();
						if (refused) return refused;
						const blocked = await mark(tx, time);
						if (blocked) return blocked;
						if (kind === "edit") start = await recordProviderStart(tx, provider, "submit", time);
						refused = handoff?.check() ?? cooldown();
						if (refused) throw rollback;
					},
					{ behavior: "immediate" },
				)
				.catch((error) => {
					if (error === rollback && refused) return refused;
					throw error;
				});
			if (stop) return { stop };
			// Hold this connection through synchronous transport handoff. No other
			// reader or writer can observe a live marker for a positively unsent POST.
			const veto = handoff?.check();
			const hold = veto ? undefined : cooldown();
			refused = veto ?? hold;
			if (!refused) {
				const receipt = send();
				// Only the transport guard can prove that send did not start a POST.
				refused = handoff?.check();
				if (!refused) return { receipt };
				void receipt.catch(() => {});
			}
			await conn.transaction(
				async (tx) => {
					if (start !== undefined) await withdrawSubmitStart(tx, provider, start, time);
					await handoff?.undo(tx, time, hold);
				},
				{ behavior: "immediate" },
			);
			return { stop: refused };
		}),
	);
}
