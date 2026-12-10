import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { PromptsView } from "../../../shared/prompts/privacy";
import type { Installation } from "../../db/installation";
import { readCleaningIn, writeCleaningIn } from "../../db/media-cleaning";
import { type PromptStorage, readPromptStorageIn } from "../../db/prompt-storage";
import type { PromptStore } from "./store";

// The Privacy rules for Save prompts (SPEC-stored-prompts "Server"), applied before any setting
// changes. Each request runs inside the prompt-store slot.

/** A Save prompts request: the choice, the revision the page saw and `confirm=delete`. */
export type PromptRequest = { enabled: boolean; expectedRevision: number; confirm: boolean };

type Answer =
	| { status: 200 }
	/** Off without confirmation, or a stale revision: nothing changed. */
	| { status: 409; reason: "confirm" | "stale" }
	/**
	 * Storing is off and the deletion is unfinished; `on` when a turn-on could not finish it.
	 * `remains`: storing is on and an earlier period's file is still there.
	 */
	| { status: 503; reason: "off" | "on" | "remains" };
type Settled = Answer & { prompts: PromptStorage };
/** `view`: the row as the action's own slot left it, with its count and state. */
export type PromptOutcome = Settled & { view: PromptsView };
/** A successful offer redirects, so it reads no view and leaves the store unopened. */
export type OfferOutcome =
	| { status: 200; prompts: PromptStorage; cleaning: CleaningSetting }
	| (Exclude<PromptOutcome, { status: 200 }> & { cleaning: CleaningSetting });

/** The confirmation travels as `confirm=delete`; any other value confirms nothing. */
export const confirmed = (value: unknown) => value === "delete";

class StaleCleaning extends Error {
	constructor(readonly stored: CleaningSetting) {
		super("Changed in another tab");
	}
}

/** The row after `answer`, read in the same slot; a failed read leaves the count unknown. */
async function withView<A extends Settled>(answer: A, status: () => Promise<PromptsView>) {
	const remains = answer.status === 503 && answer.reason === "remains";
	const view = await status().catch(
		(): PromptsView => ({
			...answer.prompts,
			count: null,
			state: answer.status === 503 && !remains ? "deleting" : "available",
			remains,
		}),
	);
	return { ...answer, view };
}

export function promptPrivacy(installation: Pick<Installation, "use">, store: PromptStore) {
	return {
		/** A single settings snapshot, queued behind every offer and its deletion. */
		state() {
			return store.exclusive(async ({ status }) => {
				const { cleaning, storage } = await installation.use((db) =>
					db.transaction(async (tx) => ({
						cleaning: await readCleaningIn(tx),
						storage: await readPromptStorageIn(tx).catch(() => null),
					})),
				);
				return { cleaning, prompts: storage && (await status(storage).catch(() => null)) };
			});
		},
		/** `?/prompts`: turn storing on or off, or run Delete now while it is off. */
		set(request: PromptRequest) {
			return store.exclusive(async ({ read, commit, deletion, status }) => {
				const settle = async (): Promise<Settled> => {
					const stored = await read();
					if (!request.enabled && !request.confirm)
						return { status: 409, reason: "confirm", prompts: stored };
					if (stored.revision !== request.expectedRevision)
						return { status: 409, reason: "stale", prompts: stored };
					if (request.enabled) {
						if (stored.enabled) return { status: 200, prompts: stored };
						// Turning on first finishes any unfinished deletion, and commits only if it did.
						if (!(await deletion())) return { status: 503, reason: "on", prompts: stored };
						return { status: 200, prompts: await commit(true) };
					}
					const committed = await commit(false);
					return (await deletion())
						? { status: 200, prompts: committed }
						: { status: 503, reason: "off", prompts: committed };
				};
				return withView(await settle(), status) satisfies Promise<PromptOutcome>;
			});
		},
		/**
		 * Delete now for files an earlier period left behind while storing is on. While it is off,
		 * deleting needs the confirmed `?/prompts`, so this refuses like an unconfirmed turn-off.
		 */
		sweep(expectedRevision: number) {
			return store.exclusive(async ({ read, sweep, status }) => {
				const settle = async (): Promise<Settled> => {
					const stored = await read();
					if (stored.revision !== expectedRevision)
						return { status: 409, reason: "stale", prompts: stored };
					if (!stored.enabled) return { status: 409, reason: "confirm", prompts: stored };
					return (await sweep(stored.revision))
						? { status: 200, prompts: stored }
						: { status: 503, reason: "remains", prompts: stored };
				};
				return withView(await settle(), status) satisfies Promise<PromptOutcome>;
			});
		},
		/**
		 * `?/offer`: both settings in one studio.db transaction under the rules above. A turn-on
		 * that cannot finish a deletion commits Remove metadata before upload alone.
		 */
		offer(cleaning: { enabled: boolean; expectedRevision: number }, request: PromptRequest) {
			return store.exclusive(async ({ read, commit, deletion, status }): Promise<OfferOutcome> => {
				const answer = (
					settled: Exclude<Settled, { status: 200 }> & { cleaning: CleaningSetting },
				) => withView(settled, status);
				const stored = await read();
				const storedCleaning = await installation.use((db) => readCleaningIn(db));
				const both = { prompts: stored, cleaning: storedCleaning };
				if (!request.enabled && !request.confirm)
					return answer({ status: 409, reason: "confirm", ...both });
				if (
					stored.revision !== request.expectedRevision ||
					storedCleaning.revision !== cleaning.expectedRevision
				)
					return answer({ status: 409, reason: "stale", ...both });
				const finished = request.enabled && !stored.enabled ? await deletion() : true;
				let committedCleaning = storedCleaning;
				let prompts: PromptStorage;
				try {
					prompts = await commit(
						request.enabled ? stored.enabled || finished : false,
						async (tx) => {
							const current = await readCleaningIn(tx);
							if (current.revision !== cleaning.expectedRevision) throw new StaleCleaning(current);
							committedCleaning = await writeCleaningIn(tx, cleaning.enabled);
						},
					);
				} catch (error) {
					if (!(error instanceof StaleCleaning)) throw error;
					return answer({ status: 409, reason: "stale", prompts: stored, cleaning: error.stored });
				}
				const committed = { prompts, cleaning: committedCleaning };
				if (!finished) return answer({ status: 503, reason: "on", ...committed });
				if (!request.enabled && !(await deletion()))
					return answer({ status: 503, reason: "off", ...committed });
				return { status: 200, ...committed };
			});
		},
	};
}
