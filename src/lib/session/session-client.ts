import { automaticHeader } from "../core/contract";
import type { ClosedReason, Issued } from "../core/key-message";
import {
	type BrowserKey,
	commitKey,
	createCandidate,
	forgetKey,
	readKey,
	type StoredKey,
} from "./key-store";
import { createNotices, type NoticeKind } from "./notices";
import { createOwnerRequests, type Resumed } from "./owner-requests";
import { createSignInAttempts, markPendingSignIn } from "./sign-in-attempt";

/**
 * One tab's view of the owner session. The tab binds to a session ID on its first `resume` and holds
 * short-lived bearers for it in memory. Every answer is classified into one `Row`.
 */
type Ids = { sessionId: string; loginId: string };
/** What a renewal or check found, relative to the session the tab is bound to. */
export type Row =
	| { kind: "bound" }
	| ({ kind: "other" } & Ids)
	| { kind: "gone"; location: string }
	| { kind: "failure" }
	/** The browser could not read its key, so nothing was asked and nothing is known. */
	| { kind: "unreadable" }
	/** The studio is not open for this browser now. The tab shows why, and waits. */
	| { kind: "closed" }
	/** Answered for a session the tab has since left; nothing applies. */
	| { kind: "stale" };
/** The bound session and remount generation when a check or renewal started. */
type Start = { sessionId: string | undefined; generation: number };
type Renewal = (Resumed | { kind: "unreadable" }) & { start?: Start };
/**
 * How a sign-out ended. Only "signed-out" means that the login has ended. "unreadable" can be tried
 * again. "keyless" cannot: the browser lost the key of this login or cannot use it, and may hold a
 * newer one.
 */
export type SignOut = "signed-out" | "other" | "retry" | "unreadable" | "keyless";

export type CodesNotice = "replaced" | "changed" | "signed-out" | null;
export type CodesView = { codes: string[]; notice: CodesNotice };
type ClientState = {
	/** Rises to remount the studio, which drops everything tied to the session. */
	remountKey: number;
	/** Rises when the login ended or another took its place, which drops the tab's drafts too. */
	loginKey: number;
	codes: CodesView | null;
	/** Shown in place of the page. */
	lock: Lock | null;
	/** The page is only hidden behind the lock, since it waits for an answer that comes once. */
	keepsPage: boolean;
	/** Which password or recovery key counts, after a change that a lock interrupted. */
	note: string | null;
};
/**
 * - `locking`: Siluet locks, and a locked one takes its place in a moment.
 * - `silent`: it has not answered for a while, as when it was stopped.
 * - `locked`: it waits for the password of this browser's session.
 * - `finishing`: so it does, while it finishes jobs.
 */
export type Lock = "locking" | "silent" | "locked" | "finishing";

/** A bearer lives ten minutes on the server; renew a little earlier. */
const bearerMs = 9 * 60000;
/** How often a tab asks whether Siluet answers again, and when it says that this takes long. */
const askMs = 250;
/** Longer than Siluet takes to say that it is there. */
const answerMs = 5000;
/** How often a tab looks whether Siluet still finishes jobs, while its owner reads so. */
const finishingMs = 10_000;
const silentAfter = { locking: 40, unreachable: 8 };
const isPublicPath = (path: string) => path === "/sign-in" || path === "/setup";
/** Set before a document load that should offer to sign out the session it joins. */
const signOutOfferKey = "siluet-sign-out-offer";
function takeSignOutOffer() {
	try {
		const value = sessionStorage.getItem(signOutOfferKey);
		sessionStorage.removeItem(signOutOfferKey);
		return value;
	} catch {
		return null;
	}
}

export function createSessionClient(
	installation: string | null,
	nativeFetch: typeof fetch,
	browser: { assign(url: string): void; reload(): void; replace(url: string): void } = location,
	keys: {
		read: typeof readKey;
		candidate: typeof createCandidate;
		commit: typeof commitKey;
		forget: typeof forgetKey;
	} = {
		read: readKey,
		candidate: createCandidate,
		commit: commitKey,
		forget: forgetKey,
	},
) {
	/** Set once this client starts a document load; requests then wait for the unload. */
	let leaving = false;
	/** Hidden while leaving: a back/forward-cache restore of this page is one the tab had left. */
	let abandoned = false;
	const navigate = {
		assign(url: string) {
			leaving = true;
			browser.assign(url);
		},
		reload() {
			leaving = true;
			browser.reload();
		},
		replace(url: string) {
			leaving = true;
			browser.replace(url);
		},
	};
	/** The stored SPKI this tab last resumed or checked; undefined before its first read. */
	let lastSpki: string | null | undefined;
	const noteKey = (key: Exclude<StoredKey, "unreadable">) => {
		lastSpki = key?.spki ?? null;
		// Without a key that can sign, there is no session that waits for its password.
		if (!key?.key) keyLocked = false;
		return key;
	};
	/** The fresh session a sign-out offer names, from the document load that set it. */
	let signOutOffer = takeSignOutOffer();
	/** Set while a sign-out's 409 check runs: a document load it starts carries the offer. */
	let offerOnLoad = false;
	/** `held` keeps codes on screen until Done; a document load is `leaving` instead. */
	let mode: "cold" | "bound" | "keyless" | "signed-out" | "held" = "cold";
	let bound: Ids | null = null;
	let username = "";
	/** What waits until the studio answers this tab again. */
	let shut: { opened: Promise<void>; open: () => void } | null = null;
	const isForPassword = (why: ClosedReason | Lock | null) =>
		why === "locked" || why === "finishing";
	/** The stored key was refused only because the studio waits for its password. */
	let keyLocked = false;
	let bearer: { value: string; sessionId: string; expires: number } | null = null;
	let previous: string | null = null;
	let renewal: Promise<Renewal> | null = null;
	let securityBearer: string | null = null;
	let security: {
		start: string;
		waited: Row[];
		settled: Promise<void>;
		settle: () => void;
	} | null = null;
	let checking: Promise<void> | null = null;
	let recheck = false;
	/** A document load waiting for Done or a back/forward-cache return. Higher priority wins. */
	let destination: { url: string; priority: number } | null = null;
	let codesFrom: { url: string; offer: boolean } | null = null;
	const state: ClientState = {
		remountKey: 0,
		loginKey: 0,
		codes: null,
		lock: null,
		keepsPage: false,
		note: null,
	};
	const listeners = new Set<(state: ClientState) => void>();
	const changed = () => {
		for (const listener of listeners) listener({ ...state });
	};
	const notices = installation
		? createNotices(installation, (notice) => {
				// The same session again matters to a locked tab: another one has given the password.
				if (notice.sessionId !== null && notice.sessionId === bound?.sessionId && !shut) return;
				// `/sign-in`, `/setup` and the codes hold never reload: they look for a new stored key.
				if (isPublicPath(location.pathname) || mode === "held") {
					if (document.visibilityState !== "hidden") void reconcile();
					return;
				}
				if (document.visibilityState === "hidden") {
					if (bearer) previous = bearer.value;
					bearer = null;
					// A check already in flight may answer for the old session: run it once more,
					// or, if it ends while the tab is still hidden, check afresh on return.
					if (checking) recheck = true;
				} else void check();
			})
		: null;

	const requests = createOwnerRequests({
		installation,
		origin: location.origin,
		native: nativeFetch,
	});

	/** Single-flight `resume`, re-reading the key each time. */
	function renew(): Promise<Renewal> {
		renewal ??= (async (): Promise<Renewal> => {
			const start = started();
			try {
				return { ...(await resume()), start };
			} finally {
				renewal = null;
			}
		})();
		return renewal;
	}
	/** An open tab acts on no guess about its key. The next page load or sign-in settles it. */
	async function storedKey(): Promise<StoredKey> {
		const key = installation ? await keys.read(installation) : null;
		const isGuess = key !== "unreadable" && key?.key === null && key.guess;
		return mode === "bound" && isGuess ? "unreadable" : key;
	}
	/**
	 * One signed `resume` with the stored key. "Session gone" from a key no longer stored (another
	 * tab rotated it meanwhile) resumes once more with the stored one. An unusable key needs a new sign-in.
	 */
	async function resume(): Promise<Renewal> {
		const key = await storedKey();
		if (key === "unreadable") {
			// `prepare` may have noted a key that no resume has settled: `/sign-in` still has to ask.
			if (mode === "cold") lastSpki = undefined;
			return { kind: "unreadable" };
		}
		noteKey(key);
		if (!key?.key) return { kind: "gone", location: "/sign-in" };
		const result = await retiring(key);
		if (result.kind !== "gone") return result;
		const stored = await storedKey();
		// Another tab may have rotated the key, so its "Session gone" settles nothing yet.
		if (stored === "unreadable") return { kind: "unreadable" };
		if (!stored || stored.spki === key.spki) return result;
		noteKey(stored);
		return stored.key ? retiring(stored) : result;
	}
	/** Resume with `key` and retire `previous`, unless another bearer took its place meanwhile. */
	async function retiring(key: BrowserKey) {
		const retired = previous;
		const result = await requests.resume(key, retired);
		if (result.kind === "session" && previous === retired) previous = null;
		if (result.kind !== "failure")
			keyLocked = result.kind === "closed" && isForPassword(result.reason);
		return result;
	}

	/** Hold requests back until the studio answers this tab again. */
	function hold() {
		if (shut) return;
		const { promise, resolve } = Promise.withResolvers<void>();
		shut = { opened: promise, open: resolve };
	}
	/** Hide the page meanwhile, too. */
	function show(lock: Lock) {
		hold();
		if (state.lock === lock) return;
		state.lock = lock;
		changed();
	}
	function reopened() {
		const waiting = shut;
		shut = null;
		if (state.lock) {
			state.lock = null;
			changed();
		}
		// What the lock dialog held was meant for this lock only.
		if (waiting) attempts.reset();
		waiting?.open();
	}
	/** What Siluet says of itself. `locking` can take minutes, since it waits for a paid answer. */
	async function presence(): Promise<"there" | "locking" | "silent"> {
		const response = await nativeFetch("/healthz", {
			cache: "no-store",
			signal: AbortSignal.timeout(answerMs),
		}).catch(() => null);
		if (response?.ok) return "there";
		const body = await response?.json().catch(() => null);
		return body?.status === "locking" ? "locking" : "silent";
	}
	const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	/**
	 * Ask until Siluet answers again. A locked one has taken the place of the one that locks. Only
	 * silence can mean that it was stopped, so nothing else runs out of patience.
	 */
	async function served(why: keyof typeof silentAfter) {
		let patience = silentAfter[why];
		for (let silences = 0; ; ) {
			const found = await presence();
			if (found === "there") return;
			if (found === "locking") {
				silences = 0;
				patience = silentAfter.locking;
				if (!isForPassword(state.lock)) show("locking");
			} else if (++silences === patience && !isForPassword(state.lock)) show("silent");
			await pause(silences < patience ? askMs : 8 * askMs);
		}
	}
	let keepers = 0;
	let isWaiting = false;
	/** The studio did nothing for this tab, and said why. */
	function close(reason: ClosedReason) {
		if (leaving || mode === "held") return;
		if (reason === "recovery-key") {
			if (location.pathname !== "/recovery-key") navigate.assign("/recovery-key");
			return;
		}
		if (reason !== "locking") {
			if (mode === "bound") {
				show(reason);
				if (reason === "finishing") void followFinishing();
			}
			// A tab that never had a session has nothing to keep, so it signs in on the page for that.
			else if (!isPublicPath(location.pathname)) navigate.assign("/sign-in");
			return;
		}
		// The form that asks for the password stays, with what was typed into it.
		if (!isForPassword(state.lock)) show("locking");
		wait("locking");
	}
	let isFollowing = false;
	async function followFinishing() {
		if (isFollowing) return;
		isFollowing = true;
		while (state.lock === "finishing" && !leaving) {
			await pause(finishingMs);
			if (state.lock === "finishing" && document.visibilityState !== "hidden") await check(true);
		}
		isFollowing = false;
	}
	/** Go on once Siluet answers again: with this session, or with the password for it. */
	function wait(why: keyof typeof silentAfter) {
		hold();
		if (isWaiting) return;
		isWaiting = true;
		void goOn(why).finally(() => {
			isWaiting = false;
		});
	}
	/** The page stays away until the session is there again, so a renewal that fails is tried again. */
	async function goOn(why: keyof typeof silentAfter) {
		for (let failures = 0; ; ) {
			await served(why);
			// A tab without a session asks for one with its next request.
			if (mode !== "bound") return reopened();
			if (!shut || leaving) return;
			const row = await classify(await renew());
			if (row.kind === "bound" || isForPassword(state.lock) || leaving) return;
			if (row.kind === "other" || row.kind === "gone") return leave(row, null);
			// The dialog says so when the password cannot be signed either.
			if (row.kind === "unreadable") return show("locked");
			// Another process may lock already, or nothing useful came back.
			if (row.kind === "failure" && ++failures === silentAfter.unreachable) show("silent");
			await pause(askMs);
		}
	}
	const started = (): Start => ({ sessionId: bound?.sessionId, generation: state.remountKey });
	/**
	 * A result is stale when the tab has moved since its check or renewal started and the result
	 * does not name where it is now: say a Security change adopted its successor meanwhile.
	 */
	function isStale(result: Renewal) {
		const start = result.start;
		if (!start || (start.sessionId === bound?.sessionId && start.generation === state.remountKey))
			return false;
		if (result.kind === "session") return result.sessionId !== bound?.sessionId;
		return result.kind === "gone" && bound !== null;
	}

	function holdCodes(row: Row & { kind: "other" | "gone" }) {
		mode = "held";
		bearer = null;
		state.remountKey++;
		if (row.kind === "gone" || row.loginId !== bound?.loginId) state.loginKey++;
		const url = row.kind === "other" ? "/settings/security" : row.location;
		if (!destination || destination.priority < 2) destination = { url, priority: 2 };
		if (state.codes)
			state.codes = {
				...state.codes,
				notice:
					row.kind === "gone"
						? "signed-out"
						: row.loginId === bound?.loginId
							? "replaced"
							: "changed",
			};
		// The codes are shown only once, and nothing is left to give the password for.
		reopened();
		changed();
	}

	/**
	 * Apply a renewal to the tab and classify it. While a Security change is pending, an
	 * "Other ID" or "Session gone" result waits for its response.
	 */
	async function classify(result: Renewal, wait = true): Promise<Row> {
		if (isStale(result)) return { kind: "stale" };
		if (result.kind === "failure" || result.kind === "unreadable") return result;
		if (result.kind === "closed") {
			close(result.reason);
			return { kind: "closed" };
		}
		let row: Row =
			result.kind === "gone"
				? result
				: mode !== "bound" || result.sessionId === bound?.sessionId
					? { kind: "bound" }
					: { kind: "other", sessionId: result.sessionId, loginId: result.loginId };
		if (result.kind === "session" && row.kind === "bound" && mode !== "held") {
			// A load that joins a session ends any sign-in that was waiting for its code.
			if (mode !== "bound") markPendingSignIn(false);
			mode = "bound";
			bound = { sessionId: result.sessionId, loginId: result.loginId };
			bearer = {
				value: result.bearer,
				sessionId: result.sessionId,
				expires: performance.now() + bearerMs,
			};
			username = result.username || username;
			reopened();
			return row;
		}
		if (row.kind === "bound") return { kind: "failure" };
		const pending = security;
		if (pending) {
			pending.waited.push(row);
			// The Security POST itself never waits; its caller fails it.
			if (!wait) return row;
			await pending.settled;
			if (row.kind === "other" && row.sessionId === bound?.sessionId && mode === "bound")
				return { kind: "bound" };
			row = pending.waited.at(-1) ?? row;
		}
		return row;
	}

	/**
	 * The tab-level effect of an "Other ID" or "Session gone" row. `navigateSelf` is false
	 * when the caller's own result (an action's redirect) navigates instead.
	 */
	function leave(
		row: Row & { kind: "other" | "gone" },
		target: string | null,
		navigateSelf = true,
	) {
		if (state.codes) return holdCodes(row);
		if (leaving || mode === "held" || (mode === "signed-out" && row.kind === "gone")) return;
		if (row.kind === "other") {
			bearer = null;
			if (offerOnLoad) offerSignOut(row.sessionId);
			if (target && target !== location.href) navigate.assign(target);
			else navigate.reload();
			return;
		}
		// A tab that held a session drops its drafts; a cold tab has none to drop.
		const held = mode === "bound";
		mode = "signed-out";
		bound = null;
		bearer = null;
		if (held) {
			state.remountKey++;
			state.loginKey++;
			changed();
		}
		if (navigateSelf && !isPublicPath(location.pathname)) navigate.assign(row.location);
		else if (navigateSelf) reopened();
	}

	/** No check runs while the tab loads or awaits another document, or has no session to check. */
	const settled = () =>
		leaving ||
		destination !== null ||
		mode === "held" ||
		mode === "keyless" ||
		mode === "signed-out";
	/**
	 * Check the tab's session. A tab coming back (`join`) shares a check already in flight; a
	 * notice or a stale answer asks for another pass, which a hidden tab leaves for its return.
	 */
	async function check(join = false) {
		if (installation && (isPublicPath(location.pathname) || mode === "held")) {
			await reconcile();
			return;
		}
		if (settled()) return;
		if (checking) {
			if (!join) recheck = true;
			return checking;
		}
		checking = (async () => {
			do {
				recheck = false;
				let row: Row | null = null;
				const live = liveBearer();
				const start = started();
				if (live && mode === "bound") {
					const response = await nativeFetch("/owner/session", {
						credentials: "omit",
						headers: { authorization: `Bearer ${live}`, [automaticHeader]: "true" },
					}).catch(() => null);
					const body = await response?.json().catch(() => null);
					if (response?.ok && typeof body?.sessionId === "string")
						row =
							body.sessionId === bound?.sessionId
								? { kind: "bound" }
								: await classify({ kind: "session", bearer: live, ...body, start });
				}
				// An earlier pass may have started a document load or a hold.
				if (!row && settled()) return;
				row ??= await classify(await renew());
				// The sign-in under way brings the owner back to this page, so it is not left for another.
				if (row.kind === "gone" && isForPassword(state.lock) && attempts.holding) return;
				if (row.kind === "other" || row.kind === "gone") leave(row, null);
				// A stale answer applies nothing; ask again where the tab is now.
				if (row.kind === "stale") recheck = true;
			} while (recheck && !settled() && document.visibilityState !== "hidden");
		})().finally(() => {
			checking = null;
		});
		return checking;
	}

	function liveBearer() {
		return bearer && bearer.expires > performance.now() && bearer.sessionId === bound?.sessionId
			? bearer.value
			: null;
	}

	function offerSignOut(sessionId: string) {
		try {
			sessionStorage.setItem(signOutOfferKey, sessionId);
		} catch {}
	}

	let reconciling: Promise<boolean> | null = null;
	let reconcileAgain = false;
	/**
	 * `/sign-in`, `/setup` and the codes hold: a stored key other than the one this tab last
	 * resumed or checked gets a signed `resume`. True when the tab loads `/` for its session.
	 */
	function reconcile(): Promise<boolean> {
		if (reconciling) {
			reconcileAgain = true;
			return reconciling;
		}
		reconciling = (async () => {
			let joined = false;
			do {
				reconcileAgain = false;
				if (leaving || !installation) break;
				// A tab holding its own candidate drops it for another tab's key.
				if (isPublicPath(location.pathname) && attempts.holding) {
					await attempts.storedKeyChanged();
					break;
				}
				const stored = await storedKey();
				// An unreadable key is no change; the next check reads it again.
				if (stored === "unreadable") continue;
				if (!stored?.key) {
					noteKey(stored);
					continue;
				}
				if (stored.spki === lastSpki) continue;
				const result = await requests.resume(stored, null);
				// Only a conclusive answer settles the key; a failed check stays pending.
				if (result.kind === "session" || result.kind === "gone") noteKey(stored);
				keyLocked = result.kind === "closed" && isForPassword(result.reason);
				if (result.kind !== "session" || leaving) continue;
				if (mode === "held") joinedInHold();
				else if (isPublicPath(location.pathname)) {
					navigate.assign("/");
					joined = true;
				}
			} while (reconcileAgain);
			return joined;
		})().finally(() => {
			reconciling = null;
		});
		return reconciling;
	}
	/** The codes hold met the new key's live session: the codes changed, Done opens Security. */
	function joinedInHold() {
		if (state.codes && state.codes.notice !== "replaced")
			state.codes = { ...state.codes, notice: "changed" };
		if (destination?.url === "/sign-in")
			destination = { url: "/settings/security", priority: destination.priority };
		changed();
	}

	const attempts = createSignInAttempts({
		installation,
		requests,
		keys,
		bind(issued: Issued, kind: NoticeKind, key: BrowserKey) {
			noteKey(key);
			bindLogin(issued, kind);
		},
		open: (url) => navigate.assign(url),
		reconcile: () => void (shut ? check() : reconcile()),
		get locked() {
			return keyLocked || state.lock !== null;
		},
		get leaving() {
			return leaving;
		},
		get lastSpki() {
			return lastSpki;
		},
	});

	function bindLogin(issued: Issued, kind: NoticeKind) {
		mode = "bound";
		bound = { sessionId: issued.sessionId, loginId: issued.loginId };
		bearer = {
			value: issued.bearer,
			sessionId: issued.sessionId,
			expires: performance.now() + bearerMs,
		};
		previous = null;
		username = issued.username;
		keyLocked = false;
		notices?.post(kind, issued.sessionId);
		reopened();
	}

	return {
		installation,
		subscribe(listener: (state: ClientState) => void) {
			listeners.add(listener);
			listener({ ...state });
			return () => listeners.delete(listener);
		},
		get mode() {
			return mode;
		},
		get leaving() {
			return leaving;
		},
		get remountKey() {
			return state.remountKey;
		},
		bound: () => bound,
		/** Whose studio it is, for the lock dialog. */
		get username() {
			return username;
		},
		/** Resolves once the studio answers this tab again. Null while it does. */
		get closed() {
			return shut?.opened ?? null;
		},
		close,
		/** The page is hidden, so nothing can be changed now. */
		get hidden() {
			return state.lock !== null;
		},
		/**
		 * Keep the page while it waits for the answer to a change, also behind a lock: the server can
		 * have made the change, and may show its result only once. Call what this returns with the answer.
		 * The lock dialog shows the note, the first one until there is an answer.
		 */
		keepPage(note?: string) {
			keepers++;
			let isKept = true;
			const settle = (note: string | undefined) => {
				state.keepsPage = keepers > 0;
				if (note !== undefined) state.note = note;
				changed();
			};
			settle(note);
			return (note?: string) => {
				if (!isKept) return;
				isKept = false;
				keepers--;
				settle(note);
			};
		},
		/** The page shows what counts, so a later lock need not, unless an answer is still to come. */
		dropNote() {
			if (state.lock || keepers || !state.note) return;
			state.note = null;
			changed();
		},
		/** A read got no answer. True if Siluet is there after all, and otherwise requests wait for it. */
		async reaches() {
			if ((await presence()) === "there") return true;
			if (!leaving && mode === "bound") wait("unreachable");
			return false;
		},
		/** A document load of `url`, as the wrapper follows a hook's `location`. */
		open(url: string) {
			navigate.assign(url);
		},
		liveBearer,
		/**
		 * Make sure the tab knows whether it has a key. False when the key could not be read: the tab
		 * stays cold, and the next request or check reads it again.
		 */
		async prepare() {
			if (mode !== "cold") return true;
			const key = await storedKey();
			// A check or sign-in may have settled the tab during the read.
			if (mode !== "cold") return true;
			if (key === "unreadable") return false;
			if (!noteKey(key)?.key) mode = "keyless";
			return true;
		},
		renew,
		classify,
		leave,
		check,
		/**
		 * The hook refused `value`. Drop it if it is still the tab's bearer, keeping it as `previous`
		 * for the next resume; a bearer renewed meanwhile stays.
		 */
		refused(value: string) {
			if (bearer?.value !== value) return;
			previous = value;
			bearer = null;
		},
		/**
		 * A bearer for the service worker's media requests. `rejected` names one the server refused.
		 * Waiting requests share one renewal.
		 */
		async mediaBearer(rejected: string | null): Promise<string | null> {
			if (rejected) this.refused(rejected);
			if (leaving || mode !== "bound") return null;
			const live = liveBearer();
			if (live) return live;
			const row = await classify(await renew());
			if (row.kind === "other" || row.kind === "gone") leave(row, null);
			// A player can be the first to meet a studio that locks or stops.
			if (row.kind === "failure")
				void this.reaches().then((isThere) => {
					// Another process can have taken its place already.
					if (isThere) void check(true);
				});
			return row.kind === "bound" ? liveBearer() : null;
		},

		/** Claim and sign-in with a new candidate key, on `/setup` and `/sign-in`. */
		attempts,
		/** On `/` bound to the session a sign-out offer names: show it once. */
		takeSignOutOffer() {
			const offered = signOutOffer;
			signOutOffer = null;
			return offered !== null && location.pathname === "/" && offered === bound?.sessionId;
		},

		/**
		 * Sign out this browser's current login. Results apply against the key and login ID taken
		 * when sign-out began; before success applies, a key stored since resumes instead. Without the
		 * key the studio cannot be asked, so the tab stays as it is and the owner is told.
		 */
		async signOut(): Promise<SignOut> {
			const login = bound?.loginId;
			if (!login) {
				leave({ kind: "gone", location: "/sign-in" }, null);
				return "signed-out";
			}
			const key = await storedKey();
			if (key === "unreadable") return "unreadable";
			if (!key?.key) return "keyless";
			const outcome = await requests.signOut(key, login, { retry: true });
			if (bound?.loginId !== login) return "retry";
			if (outcome === "signed-out" || outcome === "locking") {
				// It opens nothing any more, and the other tabs would wait for its password.
				if (installation) await keys.forget(installation, key.spki).catch(() => {});
				if (outcome === "locking") {
					show("locking");
					leave({ kind: "gone", location: "/sign-in" }, null, false);
					await served("locking");
					notices?.post("sign-out", null);
					navigate.assign("/sign-in");
					return "signed-out";
				}
				const stored = await storedKey();
				// The login has ended either way. `/sign-in` joins a new key that is unreadable now.
				if (stored && stored !== "unreadable" && stored.spki !== key.spki) {
					// Another tab signed in with a new key, so its session decides.
					const row = await classify(await renew());
					if (row.kind === "other") {
						offerSignOut(row.sessionId);
						leave(row, new URL("/", location.href).href);
						return "other";
					}
					if (row.kind !== "gone" && row.kind !== "unreadable") return "retry";
				}
				notices?.post("sign-out", null);
				leave({ kind: "gone", location: "/sign-in" }, null);
				return "signed-out";
			}
			if (outcome === "keyless") return "keyless";
			if (outcome === "other") {
				offerOnLoad = true;
				void check().finally(() => {
					offerOnLoad = false;
				});
				return "other";
			}
			// It may have locked meanwhile, which the tab then shows.
			void check();
			return "retry";
		},

		// Security changes.
		/** Record the successor's bearer the wrapper stripped from a Security response. */
		stashSecurityBearer(value: string) {
			securityBearer = value;
		},
		beginSecurity() {
			// An earlier change still pending releases its waiters before it is replaced.
			security?.settle();
			const settle = Promise.withResolvers<void>();
			security = {
				start: bound?.sessionId ?? "",
				waited: [],
				settled: settle.promise,
				settle: settle.resolve,
			};
			securityBearer = null;
		},
		/**
		 * Settle a Security response. Codes go to the layer first; then the tab adopts the
		 * successor if it is still on the start session and no waited result disagrees.
		 * Returns true when the caller should apply the result with `update()`.
		 */
		settleSecurity(
			result: { sessionId: string; codes: string[] } | null,
			present: boolean,
			from: string,
		) {
			const pending = security;
			security = null;
			const successor = securityBearer;
			securityBearer = null;
			if (!pending) return false;
			pending.settle();
			const latest = pending.waited.at(-1);
			if (!result) {
				if (latest && (latest.kind === "other" || latest.kind === "gone")) leave(latest, null);
				return false;
			}
			if (present && result.codes.length) {
				state.codes = { codes: result.codes, notice: null };
				codesFrom = { url: from, offer: new URL(from).searchParams.has("offer") };
			}
			const adopt =
				present &&
				successor !== null &&
				mode === "bound" &&
				bound?.sessionId === pending.start &&
				(!latest || (latest.kind === "other" && latest.sessionId === result.sessionId));
			if (adopt && bound) {
				bound = { sessionId: result.sessionId, loginId: bound.loginId };
				bearer = {
					value: successor,
					sessionId: result.sessionId,
					expires: performance.now() + bearerMs,
				};
				pending.waited.length = 0;
				notices?.post("security", result.sessionId);
				state.remountKey++;
				changed();
				return true;
			}
			// Another tab or browser moved on: only the waited row applies. A response after the
			// owner left installs nothing but still tells other tabs and checks.
			if (!present) {
				notices?.post("security", null);
				void check();
			} else if (latest && (latest.kind === "other" || latest.kind === "gone")) leave(latest, null);
			changed();
			return false;
		},
		/** Done on the codes dialog: consume, then load, any destination. */
		done() {
			const pending = destination;
			const from = codesFrom;
			destination = null;
			codesFrom = null;
			state.codes = null;
			changed();
			if (pending) {
				const url = new URL(pending.url, location.href).href;
				if (url === location.href) navigate.reload();
				else navigate.replace(url);
				return null;
			}
			return from?.offer && location.href === from.url ? "/settings/privacy?offer" : null;
		},
		/** Register a lower-priority destination for a back/forward-cache return. */
		registerDestination(url: string) {
			if (!destination) destination = { url, priority: 1 };
		},
		/** `pagehide` clears codes and the hold; a pending destination waits for `pageshow`. */
		pagehide() {
			attempts.pagehide();
			abandoned = leaving;
			state.codes = null;
			codesFrom = null;
			changed();
		},
		/** The sole `pageshow` path: load a pending destination atomically and check nothing. */
		pageshow(persisted: boolean) {
			// A page restored from the back/forward cache was not replaced after all.
			const left = persisted && abandoned;
			abandoned = false;
			if (persisted) {
				leaving = false;
				signOutOffer = null;
				takeSignOutOffer();
			}
			// A return without the candidate: the sign-in restarts unless a live session is joined.
			if (attempts.pageshow() && !destination && !left) {
				void reconcile().then((joined) => {
					if (!joined) attempts.restarted();
				});
				return;
			}
			if (destination) {
				const url = new URL(destination.url, location.href).href;
				destination = null;
				if (url === location.href) navigate.reload();
				else navigate.replace(url);
				return;
			}
			// This tab had already left it for another session or sign-in: load it afresh.
			if (left) navigate.reload();
			else if (persisted) void check();
		},
	};
}
export type SessionClient = ReturnType<typeof createSessionClient>;

let current: SessionClient | null = null;
/** The page's session client, installed once by the client `init` hook. */
export function setSessionClient(client: SessionClient) {
	current = client;
}
export function sessionClient() {
	if (!current) throw new TypeError("The studio session is not ready.");
	return current;
}
