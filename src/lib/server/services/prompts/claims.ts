import type { PromptStorage } from "../../db/prompt-storage";
import type { PromptSnapshot } from "./snapshot";
import { type PromptStore, promptLines } from "./store";

/**
 * Admission at the five claim seams (SPEC-stored-prompts "Shutdown"). A seam enters before its
 * claim transaction and leaves once it has queued its save or skipped it. `close` stops new
 * entries and waits for every admitted claim, so the prompt queue drains only after the last
 * save a committed claim will queue.
 */
export function createClaimAdmission(shutdown?: AbortSignal) {
	let closed = false;
	const admitted = new Set<Promise<void>>();
	return {
		/** A ticket for one claim, or null once shutdown has begun. */
		enter() {
			if (closed || shutdown?.aborted) return null;
			let leave = () => {};
			const done = new Promise<void>((resolve) => {
				leave = resolve;
			});
			admitted.add(done);
			let left = false;
			return {
				leave() {
					if (left) return;
					left = true;
					admitted.delete(done);
					leave();
				},
			};
		},
		async close() {
			closed = true;
			while (admitted.size) await Promise.all(admitted);
		},
	};
}
export type ClaimAdmission = ReturnType<typeof createClaimAdmission>;
export type ClaimTicket = NonNullable<ReturnType<ClaimAdmission["enter"]>>;

/** What a claim seam needs of the prompt store (SPEC-stored-prompts "What is stored and when"). */
export type PromptClaims = {
	/** A ticket for one claim, or null once shutdown has begun: the seam answers `closing`. */
	enter(): ClaimTicket | null;
	/**
	 * Queue the save of a claim this seam's transaction inserted, with the setting that
	 * transaction read. Dispatch never waits for it, and nothing it does reaches Queue.
	 */
	save(claimId: string, storage: PromptStorage, snapshot: () => PromptSnapshot): void;
};

export function promptClaims(
	admission: ClaimAdmission,
	store: Pick<PromptStore, "save">,
	log: (line: typeof promptLines.notSaved) => void = (line) => console.error(line),
): PromptClaims {
	return {
		enter: () => admission.enter(),
		save(claimId, storage, snapshot) {
			// Leave the snapshot unevaluated when storing was off at claim time.
			if (!storage.enabled) return;
			try {
				void store.save(claimId, storage, snapshot());
			} catch {
				log(promptLines.notSaved);
			}
		},
	};
}
