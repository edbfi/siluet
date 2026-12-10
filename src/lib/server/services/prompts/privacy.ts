import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { Installation } from "../../db/installation";
import { readCleaningIn, writeCleaningIn } from "../../db/media-cleaning";
import type { PromptStorage } from "../../db/prompt-storage";
import type { PromptStore } from "./store";

// The Privacy rules for Save prompts (SPEC-stored-prompts "Server"), applied before any setting
// changes. Each request runs inside the prompt-store slot.

/** A Save prompts request: the choice, the revision the page saw and `confirm=delete`. */
export type PromptRequest = { enabled: boolean; expectedRevision: number; confirm: boolean };

export type PromptOutcome =
	| { status: 200; prompts: PromptStorage }
	/** Off without confirmation, or a stale revision: nothing changed. */
	| { status: 409; reason: "confirm" | "stale"; prompts: PromptStorage }
	/** Storing is off and the deletion is unfinished; `on` when a turn-on could not finish it. */
	| { status: 503; reason: "off" | "on"; prompts: PromptStorage };

export type OfferOutcome = Omit<PromptOutcome, "prompts"> & {
	prompts: PromptStorage;
	cleaning: CleaningSetting;
};

/** The confirmation travels as `confirm=delete`; any other value confirms nothing. */
export const confirmed = (value: unknown) => value === "delete";

class StaleCleaning extends Error {
	constructor(readonly stored: CleaningSetting) {
		super("Changed in another tab");
	}
}

export function promptPrivacy(installation: Pick<Installation, "use">, store: PromptStore) {
	return {
		/** `?/prompts`: turn storing on or off, or run Delete now while it is off. */
		set(request: PromptRequest) {
			return store.exclusive(async ({ read, commit, deletion }): Promise<PromptOutcome> => {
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
			});
		},
		/** Delete now for files an earlier period left behind while storing is on. */
		sweep(expectedRevision: number) {
			return store.exclusive(async ({ read, deletion, sweep }): Promise<PromptOutcome> => {
				const stored = await read();
				if (stored.revision !== expectedRevision)
					return { status: 409, reason: "stale", prompts: stored };
				const done = stored.enabled ? await sweep(stored.revision) : await deletion();
				return done
					? { status: 200, prompts: stored }
					: { status: 503, reason: stored.enabled ? "on" : "off", prompts: stored };
			});
		},
		/**
		 * `?/offer`: both settings in one studio.db transaction under the rules above. A turn-on
		 * that cannot finish a deletion commits Remove metadata before upload alone.
		 */
		offer(cleaning: { enabled: boolean; expectedRevision: number }, request: PromptRequest) {
			return store.exclusive(async ({ read, commit, deletion }): Promise<OfferOutcome> => {
				const stored = await read();
				const storedCleaning = await installation.use((db) => readCleaningIn(db));
				const both = { prompts: stored, cleaning: storedCleaning };
				if (!request.enabled && !request.confirm)
					return { status: 409, reason: "confirm", ...both };
				if (
					stored.revision !== request.expectedRevision ||
					storedCleaning.revision !== cleaning.expectedRevision
				)
					return { status: 409, reason: "stale", ...both };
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
					return { status: 409, reason: "stale", prompts: stored, cleaning: error.stored };
				}
				const committed = { prompts, cleaning: committedCleaning };
				if (!finished) return { status: 503, reason: "on", ...committed };
				if (!request.enabled && !(await deletion()))
					return { status: 503, reason: "off", ...committed };
				return { status: 200, ...committed };
			});
		},
	};
}
