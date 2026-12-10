/**
 * Admission at the five claim seams (SPEC-stored-prompts "Shutdown"). A seam enters before its
 * claim transaction and leaves once it has queued its save or skipped it. `close` stops new
 * entries and waits for every admitted claim, so the prompt queue drains only after the last
 * save a committed claim will queue.
 */
export function createClaimAdmission() {
	let closed = false;
	const admitted = new Set<Promise<void>>();
	return {
		/** A ticket for one claim, or null once shutdown has begun. */
		enter() {
			if (closed) return null;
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
