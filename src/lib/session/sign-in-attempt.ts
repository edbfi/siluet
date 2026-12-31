import type { Issued } from "../core/key-message";
import {
	type BrowserKey,
	type commitKey,
	type createCandidate,
	KeyUnavailable,
	keyUnreadable,
	type readKey,
} from "./key-store";
import type { NoticeKind } from "./notices";
import {
	type Answer,
	type Credentials,
	type OwnerRequests,
	requestFailed,
	type Step,
} from "./owner-requests";

/**
 * One tab's claim or sign-in with a new candidate key. The candidate, the base it replaces and the
 * submitted fields live only in this tab's memory. The candidate replaces the stored key only once
 * its session is issued and no other tab has stored a key meanwhile. After a lock the session of the base
 * can go on instead, with its own key.
 */
export type AttemptView = {
	/** `factor` and `password` ask for a code or a new password, while a pending proof waits. */
	step: Step;
	/** Whose password a recovery replaces. */
	username: string;
	busy: boolean;
	/** Retry is offered; the credential inputs stay disabled meanwhile. */
	retry: boolean;
	message: string | null;
};
/** Its `fields` are those of the request in flight or offered for Retry. */
type Attempt = Credentials & {
	step: Step;
	/** The stored SPKI the commit expects to replace. */
	expected: string | null;
	/** An answer was lost: the server may have issued the candidate a session. */
	lost: boolean;
};

const restartedKey = "siluet-sign-in-pending";
const restarted = "Sign-in restarted. Enter your username and password again.";
const recoveryRestarted = "Your recovery has to start again from your recovery key.";
const passwordUnsure =
	"Your new password may work already. Sign in with it, or start again from your recovery key.";

/** A reload or another document while a factor step waits shows "Sign-in restarted". */
export function markPendingSignIn(waiting: boolean) {
	try {
		if (waiting) sessionStorage.setItem(restartedKey, "1");
		else sessionStorage.removeItem(restartedKey);
	} catch {}
}
function takePendingSignIn() {
	try {
		const waiting = sessionStorage.getItem(restartedKey) !== null;
		sessionStorage.removeItem(restartedKey);
		return waiting;
	} catch {
		return false;
	}
}

export function createSignInAttempts(owner: {
	installation: string | null;
	requests: OwnerRequests;
	keys: {
		read: typeof readKey;
		candidate: typeof createCandidate;
		commit: typeof commitKey;
	};
	/** Bind the committed session and tell other tabs. */
	bind(issued: Issued, kind: NoticeKind, key: BrowserKey): void;
	/** A document load of `url`. */
	open(url: string): void;
	/** The studio waits for the password of the stored key, whose session may go on. */
	readonly locked: boolean;
	/** Look for a stored-key change that waited for this tab's own request. */
	reconcile(): void;
	readonly leaving: boolean;
	/** The stored SPKI this tab last resumed or checked; undefined before its first read. */
	readonly lastSpki: string | null | undefined;
}) {
	const { requests } = owner;
	let attempt: Attempt | null = null;
	/** Bumped on `pagehide`: steps of an earlier generation do nothing more. */
	let generation = 0;
	/** A stored-key change found while this tab's own request was in flight. */
	let deferred = false;
	/** What `pagehide` interrupted, for a back/forward-cache return. */
	let hidden: { proof: boolean } | null = null;
	const view: AttemptView = {
		step: "primary",
		username: "",
		busy: false,
		retry: false,
		message: null,
	};
	const listeners = new Set<(view: AttemptView) => void>();
	const changed = (patch: Partial<AttemptView>) => {
		Object.assign(view, patch);
		for (const listener of listeners) listener({ ...view });
	};
	const installation = () => {
		if (!owner.installation) throw new TypeError("Siluet could not identify this installation.");
		return owner.installation;
	};

	/** Drop the candidate, base and held fields; a pending proof goes with them. */
	function drop() {
		attempt = null;
		markPendingSignIn(false);
	}

	/** Best-effort sign-out of a session the candidate will never store. */
	const abandon = (key: BrowserKey, loginId: string) =>
		requests.signOut(key, loginId, { retry: false });

	/** The session that a lost answer gave, if it gave one: the candidate's, or that of a base that goes on. */
	async function regain({ kind, candidate, base }: Attempt) {
		const resumed = await requests.resume(candidate, null);
		if (resumed.kind !== "gone" || !base || kind === "sign-in") return resumed;
		const going = await requests.resume(base, null);
		return going.kind === "session" ? { ...going, kept: true } : going;
	}

	/** Another tab stored a key: drop both and load `/`, which joins a live session if any. */
	async function joinStored(current: Attempt, alive: () => boolean) {
		// The attempt stays held through the awaits, so a `pagehide` there still records its proof.
		if (current.lost) {
			const resumed = await requests.resume(current.candidate, null);
			if (!alive()) return null;
			if (resumed.kind === "session") await abandon(current.candidate, resumed.loginId);
			if (!alive()) return null;
		}
		attempt = null;
		// The pending marker stays, so `/sign-in` says "Sign-in restarted" if no session is joined.
		owner.open("/");
		return null;
	}

	async function commit(current: Attempt, issued: Issued, alive: () => boolean) {
		if (!alive()) return null;
		const { candidate, expected } = current;
		const going = issued.kept ? current.base : candidate.spki === expected ? candidate : null;
		// Nobody could end a new login of a stored key that another tab has taken away meanwhile.
		const isGone = going === candidate && (await moved(current)) === true;
		if (!alive()) return null;
		if (going && !isGone) {
			// It is stored already.
			drop();
			owner.bind(issued, "sign-in", going);
			changed({ step: "primary", retry: false, message: null });
			return "/";
		}
		let stored: boolean | null;
		try {
			stored = !isGone && (await owner.keys.commit(installation(), candidate, expected));
		} catch {
			stored = null;
		}
		// A `pagehide` during the write: the return re-reads the stored key instead.
		if (!alive()) return null;
		if (stored === null) {
			await abandon(current.candidate, issued.loginId);
			if (!alive()) return null;
			drop();
			changed({ step: "primary", retry: false, message: new KeyUnavailable().message });
			return null;
		}
		if (!stored) {
			await abandon(current.candidate, issued.loginId);
			if (!alive()) return null;
			attempt = null;
			owner.open("/");
			return null;
		}
		drop();
		owner.bind(
			issued,
			current.kind === "claim" ? "claim" : current.proof ? "factor" : "sign-in",
			current.candidate,
		);
		changed({ step: "primary", retry: false, message: null });
		return current.kind === "claim" ? "/recovery-key" : "/";
	}

	/** A refusal, mapped the same for a first answer and a resend. */
	function refuse(current: Attempt, answer: Answer & { kind: "refused" }) {
		if (answer.reason === "invalid-code" && current.proof) {
			current.fields = null;
			changed({ retry: false, message: answer.message });
			return null;
		}
		const { kind, proof, step, lost } = current;
		const isStale = kind !== "recover" || answer.reason === "stale-proof";
		const mayBeDone = step === "password" && lost;
		const again = kind !== "recover" ? restarted : mayBeDone ? passwordUnsure : recoveryRestarted;
		drop();
		changed({
			step: "primary",
			retry: false,
			message: proof !== null && isStale ? again : answer.message,
		});
		return null;
	}

	async function settle(
		current: Attempt,
		answer: Answer,
		resend: boolean,
		alive: () => boolean,
	): Promise<string | null> {
		if (!alive()) return null;
		switch (answer.kind) {
			case "session":
				return commit(current, answer, alive);
			case "proof":
				current.proof = answer.proof;
				current.fields = null;
				current.lost = false;
				current.step = answer.next === "password" ? "password" : "factor";
				if (current.kind !== "recover") markPendingSignIn(true);
				changed({
					step: current.step,
					username: answer.username ?? "",
					retry: false,
					message: null,
				});
				return null;
			case "cancelled":
				drop();
				changed({ step: "primary", retry: false, message: null });
				return null;
			case "refused": {
				if (!resend) return refuse(current, answer);
				// The original may have committed after all: resume once more before refusing.
				const resumed = await regain(current);
				if (!alive()) return null;
				if (resumed.kind === "session") return commit(current, resumed, alive);
				if (resumed.kind === "closed" && current.kind === "claim") {
					// The claim was made after all, and Siluet has locked since.
					drop();
					owner.open("/sign-in");
					return null;
				}
				return resumed.kind === "failure" ? offerRetry() : refuse(current, answer);
			}
			case "retry":
				return offerRetry(answer.message);
			case "invalid":
				// Another password can be tried with the same proof.
				if (current.step === "password") {
					current.fields = null;
					changed({ retry: false, message: answer.message });
					return null;
				}
				drop();
				changed({ step: "primary", retry: false, message: answer.message });
				return null;
			case "lost":
				current.lost = true;
				// One automatic resend per request; a second lost answer offers Retry.
				return resend ? offerRetry() : recover(current, alive);
		}
	}
	function offerRetry(message = requestFailed) {
		changed({ retry: true, message });
		return null;
	}

	/**
	 * After a lost answer, or on Retry: `resume` with the candidate first. A session means the
	 * request committed; a 401 alone is no proof it failed, so the held fields go once more.
	 */
	async function recover(current: Attempt, alive: () => boolean): Promise<string | null> {
		const resumed = await regain(current);
		if (!alive()) return null;
		if (resumed.kind === "session") return commit(current, resumed, alive);
		if (resumed.kind === "failure") return offerRetry();
		return settle(current, await requests.attempt(current.step, current, alive), true, alive);
	}

	/** Run one step of this tab's own request; stored-key changes wait until it settles. */
	async function run(step: (alive: () => boolean) => Promise<string | null>, quiet = false) {
		if (view.busy) return null;
		const started = generation;
		const alive = () => generation === started && !owner.leaving;
		// A background check keeps what the form shows.
		changed(quiet ? { busy: true } : { busy: true, message: null });
		try {
			return await step(alive);
		} catch (error) {
			if (alive()) {
				if (error instanceof KeyUnavailable) drop();
				changed({ message: error instanceof KeyUnavailable ? error.message : requestFailed });
			}
			return null;
		} finally {
			if (generation === started) changed({ busy: false });
			if (deferred && generation === started) {
				deferred = false;
				owner.reconcile();
			}
		}
	}
	/** Before a retry or factor step: has another tab stored a key since the first read? */
	async function moved(current: Attempt): Promise<boolean | "unreadable"> {
		const stored = await owner.keys.read(installation());
		return stored === "unreadable" ? stored : (stored?.spki ?? null) !== current.expected;
	}

	/** A notice or check found a stored-key change: act on it once this tab's request settles. */
	async function storedKeyChanged() {
		if (view.busy) {
			deferred = true;
			return;
		}
		await run(async (alive) => {
			const current = attempt;
			if (current && (await moved(current)) === true && alive() && attempt === current)
				await joinStored(current, alive);
			return null;
		}, true);
	}

	return {
		subscribe(listener: (view: AttemptView) => void) {
			listeners.add(listener);
			listener({ ...view });
			return () => listeners.delete(listener);
		},
		/** The candidate this tab holds, if any. */
		get holding() {
			return attempt !== null || view.busy;
		},
		/** For tests: what the attempt holds, naming its fields without their values. */
		get held() {
			return (
				attempt && {
					candidate: attempt.candidate.spki,
					base: attempt.base?.spki ?? null,
					fields: attempt.fields && Object.keys(attempt.fields),
					proof: attempt.proof !== null,
				}
			);
		},
		/** A sign-in page shows "Sign-in restarted" after a reload during a factor step. */
		mount(claim: boolean) {
			if (!claim && takePendingSignIn()) changed({ message: restarted });
		},
		/**
		 * Claim, the primary sign-in or a recovery, with a new candidate, in place of the
		 * stored key. While the studio waits for a password, the session of the stored key can go on.
		 * Resolves to the destination on commit.
		 */
		submit(kind: Credentials["kind"], fields: Record<string, string>) {
			return run(async (alive) => {
				drop();
				const waits = kind !== "claim" && (kind === "reopen" || owner.locked);
				const stored = await owner.keys.read(installation());
				if (!alive()) return null;
				if (stored === "unreadable") {
					if (!waits) throw new KeyUnavailable();
					changed({ message: keyUnreadable });
					return null;
				}
				// Another tab has signed out.
				if (!stored && kind === "reopen") {
					owner.reconcile();
					return null;
				}
				const expected = stored?.spki ?? null;
				const base = stored?.key ? stored : null;
				// Another tab stored a key since this tab last read one: join it instead.
				if (!waits && owner.lastSpki !== undefined && expected !== owner.lastSpki) {
					owner.open("/");
					return null;
				}
				const candidate = await owner.keys.candidate(installation()).catch((error: unknown) => {
					// Where no new key can be stored, the stored one still opens the studio.
					if (!waits || !base) throw error;
					return base;
				});
				if (!alive()) return null;
				const signIn = waits && base ? "reopen" : "sign-in";
				const current: Attempt = {
					kind: kind === "claim" || kind === "recover" ? kind : signIn,
					candidate,
					base: candidate !== base && (waits || kind === "sign-in") ? base : null,
					step: "primary",
					expected,
					fields,
					proof: null,
					lost: false,
				};
				attempt = current;
				changed({ retry: false });
				return settle(current, await requests.attempt("primary", current, alive), false, alive);
			});
		},
		/** The next step for the pending proof, on the sign-in's candidate and base. */
		next(fields: { code: string } | { password: string }) {
			return run(async (alive) => {
				const current = attempt;
				if (!current?.proof) {
					changed({ step: "primary", message: restarted });
					return null;
				}
				const another = await moved(current);
				if (!alive()) return null;
				current.fields = fields;
				// The commit would probably fail too: keep the code, which may work only once, for Retry.
				if (another === "unreadable") return offerRetry(keyUnreadable);
				if (another) return joinStored(current, alive);
				return settle(current, await requests.attempt(current.step, current, alive), false, alive);
			});
		},
		/** Cancel the pending proof: no `replaces`, nothing retired, both dropped. */
		cancel() {
			return run(async (alive) => {
				const current = attempt;
				if (current?.proof) await requests.attempt("cancel", current, alive);
				if (!alive()) return null;
				drop();
				changed({ step: "primary", retry: false, message: null });
				return null;
			});
		},
		/** Retry: resume with the candidate first, resending the held fields only on a 401. */
		retry() {
			return run(async (alive) => {
				const current = attempt;
				if (!current) {
					changed({ retry: false, step: "primary" });
					return null;
				}
				const another = await moved(current);
				if (!alive()) return null;
				if (another === "unreadable") return offerRetry(keyUnreadable);
				if (another) return joinStored(current, alive);
				changed({ retry: false });
				return recover(current, alive);
			});
		},
		storedKeyChanged,
		/** The lock is over, whoever ended it. Nothing of this tab's own attempt is left. */
		reset() {
			generation++;
			deferred = false;
			drop();
			changed({ step: "primary", busy: false, retry: false, message: null });
		},
		/** `pagehide`: later steps of the attempt do nothing; its candidate and fields go. */
		pagehide() {
			if (!attempt && !view.busy) return;
			hidden = { proof: attempt?.proof != null && attempt.kind !== "recover" };
			generation++;
			deferred = false;
			attempt = null;
		},
		/**
		 * A back/forward-cache return: the form is back at its first step. True when a factor proof
		 * was pending, so the caller shows "Sign-in restarted" unless a live session was joined.
		 */
		pageshow() {
			const was = hidden;
			hidden = null;
			if (!was) return false;
			markPendingSignIn(false);
			changed({ step: "primary", busy: false, retry: false, message: null });
			return was.proof;
		},
		restarted() {
			changed({ message: restarted });
		},
	};
}
