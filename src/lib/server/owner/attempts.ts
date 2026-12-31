import { AccessError } from "./errors";

const windowMs = 5 * 60_000;
const limits = { claim: 5, "sign-in": 10, "recovery-key": 10, factor: 5 };

/**
 * How often someone may try within five minutes, held in memory. Only the right password can end this
 * process and so clear it, and the lasting count of wrong codes is in the database.
 */
export function createAttempts(now: () => number) {
	const started = {
		claim: new Map(),
		"sign-in": new Map(),
		"recovery-key": new Map(),
		factor: new Map(),
	} satisfies Record<keyof typeof limits, Map<symbol, number>>;
	return {
		/** Count one attempt, before its answer is known. Call what this returns if it was right. */
		start(kind: keyof typeof limits) {
			const earlier: Map<symbol, number> = started[kind];
			for (const [id, at] of earlier) if (at <= now() - windowMs) earlier.delete(id);
			if (earlier.size >= limits[kind]) {
				const first = Math.min(...earlier.values());
				const seconds = Math.max(1, Math.ceil((first + windowMs - now()) / 1000));
				throw new AccessError(`Too many attempts. Try again in ${seconds} seconds.`, 429);
			}
			const id = Symbol();
			earlier.set(id, now());
			return () => void earlier.delete(id);
		},
	};
}
export type Attempts = ReturnType<typeof createAttempts>;
