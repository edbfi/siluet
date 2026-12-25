import { digestOf, randomToken } from "./credentials";

export const bearerMs = 10 * 60_000;
const perSession = 64;
type Live = { ended: AbortController; bearers: string[] };

/**
 * Short-lived bearers for live sessions, held in memory only. A bearer names its session, and the
 * session's row decides whether it is still valid.
 */
export function createBearers(monotonic = () => performance.now()) {
	const bearers = new Map<string, { session: string; expires: number }>();
	const sessions = new Map<string, Live>();

	function of(session: string) {
		const live = sessions.get(session) ?? { ended: new AbortController(), bearers: [] };
		sessions.set(session, live);
		return live;
	}
	function drop(digest: string) {
		const entry = bearers.get(digest);
		if (!entry) return;
		bearers.delete(digest);
		const live = of(entry.session);
		live.bearers = live.bearers.filter((other) => other !== digest);
	}
	function find(bearer: unknown) {
		if (typeof bearer !== "string" || !/^[\w-]{43}$/.test(bearer)) return null;
		const digest = digestOf(bearer);
		const entry = bearers.get(digest);
		return entry ? { digest, ...entry } : null;
	}

	return {
		issue(session: string) {
			const now = monotonic();
			const live = of(session);
			for (const digest of [...live.bearers])
				if ((bearers.get(digest)?.expires ?? 0) <= now) drop(digest);
			while (live.bearers.length >= perSession) drop(live.bearers[0]);
			const bearer = randomToken();
			const digest = digestOf(bearer);
			bearers.set(digest, { session, expires: now + bearerMs });
			live.bearers.push(digest);
			return bearer;
		},
		/** The session of a live bearer. */
		session(bearer: string | null) {
			const found = find(bearer);
			if (!found) return null;
			if (found.expires > monotonic()) return found.session;
			drop(found.digest);
			return null;
		},
		/** Drop one bearer, if it belongs to `session`. */
		retire(bearer: unknown, session: string) {
			const found = find(bearer);
			if (found?.session === session) drop(found.digest);
		},
		/** Aborts when the session ends, so whatever it still has open can close. */
		ended: (session: string) => of(session).ended.signal,
		endSessions(ended: Iterable<string>) {
			for (const session of ended) {
				const live = sessions.get(session);
				if (!live) continue;
				for (const digest of live.bearers) bearers.delete(digest);
				sessions.delete(session);
				live.ended.abort();
			}
		},
	};
}
export type Bearers = ReturnType<typeof createBearers>;
