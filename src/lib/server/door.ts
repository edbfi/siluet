import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Driver } from "../core/driver";
import { openCatalog, type Refreshed } from "./catalog/catalog";
import { fileLimit } from "./catalog/check";
import { type ArgonProfile, type Login, SlotError } from "./crypto/slot";
import type { NewEvent } from "./diagnostics";
import type { Disk } from "./files/disk";
import type { Network } from "./net/network";
import { createProviderFetch } from "./net/provider-fetch";
import { oneAtATime } from "./one-at-a-time";
import { createOwnerAccess, type Heir, type OwnerAccess, proofMs } from "./owner/access";
import { createAttempts } from "./owner/attempts";
import {
	digestOf,
	isUsername,
	normalPassword,
	normalUsername,
	randomToken,
	requireGoodPassword,
} from "./owner/credentials";
import {
	AccessError,
	backupCodeGiven,
	closed,
	setupUnfinished,
	staleProof,
	wrongRecoveryKey,
} from "./owner/errors";
import { isBackupCode } from "./owner/factors";
import { createRecoveryStep, type RecoveryStep } from "./owner/recovery-step";
import { adoptKeyring, insertSession } from "./owner/sessions";
import { createStopwatch } from "./stopwatch";
import { claimDirectory, findKeyring } from "./storage/claim";
import { holdDirectory } from "./storage/directory";
import { changePassword, type Keyring, openKeyring } from "./storage/keyring";
import { checkout, DirectoryError } from "./storage/private-directory";
import { openStorage, type Storage } from "./storage/storage";
import { openStudio, type Studio } from "./studio";

/** The model list is built once a day. */
const refreshMs = 24 * 60 * 60_000;
export const claimMs = 15 * 60_000;
/** Long enough to write the recovery key down. */
const recoveryMs = 15 * 60_000;
/**
 * Longer than a submission can take by its own limits, so locking never loses a paid task, and a new
 * password waits for its answer.
 */
const lockReplyMs = 160_000;
/** Longest wait for a reply to a submission when Siluet stops. */
const stopReplyMs = 20_000;
/** How long the key stays in memory for jobs after the owner has left. */
export const finishMs = 60 * 60_000;
/** Before that time is over, no submission starts any more. This is longer than one can take. */
export const lastSubmitMs = 3 * 60_000;

const catalogEvents: Record<Refreshed["result"], { level: "info" | "warning"; message: string }> = {
	updated: { level: "info", message: "Siluet has a newer model list." },
	unchanged: { level: "info", message: "The model list is up to date." },
	"needs-update": { level: "warning", message: "The newest model list needs a newer Siluet." },
	failed: { level: "warning", message: "Siluet could not check for a newer model list." },
};

/**
 * - `unclaimed`: there is no owner and no key.
 * - `locked`: the key is not in memory.
 * - `opening`: the password was right. A code or the recovery key is still to come.
 * - `open`: everything works.
 * - `finishing`: the owner has left. Jobs that were sent go on for a while, and no browser gets anything
 *   before it has signed in again.
 * - `locking`: nothing new starts, and the process ends once what is under way has ended.
 */
export type DoorState = "unclaimed" | "locked" | "opening" | "open" | "finishing" | "locking";

/** An open studio as `vite dev` keeps it while it loads the server again. */
export type Kept = { master: Buffer; present: string[] };

type Opened = {
	storage: Storage;
	access: OwnerAccess;
	master: Buffer;
	/** Until the owner has saved the recovery key. */
	recovery: RecoveryStep | null;
	/** A recovery key that may replace the one in use, shown only to the session that asked for it. */
	replacement: { step: RecoveryStep; session: string } | null;
	/** The session that replaced the recovery key last. */
	replacedBy: string | null;
};

const passwordUnsure =
	"Siluet could not finish, and locks now. Sign in with your new password first, and with the old one if that does not work.";
const recoveryUnsure =
	"Siluet could not finish, and locks now. Sign in with your new password first. If that does not work, start again from your recovery key.";
const recoveryKeyUnsure =
	"Siluet could not finish, and locks now. Keep this recovery key and any earlier one until you have made another in Settings → Security.";

/**
 * Decides when the studio is open. The master key is in memory only from the owner's password until
 * the last browser that gave it has signed out and the jobs it sent are finished. JavaScript cannot erase
 * the key for certain, so locking ends the process, and the launcher starts a locked one in its place.
 */
export async function openDoor({
	directory,
	origin,
	drivers,
	bundled = join(checkout, "catalog"),
	network,
	now = Date.now,
	disk,
	profile,
	catalogCheckedAt = 0,
	onCatalogCheck,
	onLocked,
	kept = null,
	keep,
}: {
	directory: string;
	origin: URL;
	drivers: readonly Driver[];
	/** The model list that came with Siluet. */
	bundled?: string;
	network?: Network;
	now?: () => number;
	disk?: Disk;
	/** Tests give a cheaper one. */
	profile?: ArgonProfile;
	/** When the process before this one asked for a newer model list. */
	catalogCheckedAt?: number;
	onCatalogCheck?: (at: number) => void;
	/** The studio is locked and closed. This process must end now. */
	onLocked: () => void;
	/** Only `vite dev` passes these two. */
	kept?: Kept | null;
	keep?: (kept: (() => Kept) | null) => void;
}) {
	const held = await holdDirectory(directory, { create: true });
	const shutdown = new AbortController();
	const attempts = createAttempts(now);
	const inOrder = oneAtATime();
	let state: DoorState;
	let keyring: Keyring | null;
	let opened: Opened | null = null;
	let studio: Studio | null = null;
	let claimToken: { digest: string; expires: number } | null = null;
	/** An opening that is under way. Who is there is looked at once it has ended. */
	let entering = 0;
	/** Since the last right password or code while opening, the last use while open, or the owner left. */
	const elapsed = createStopwatch(now);
	let ending: Promise<void> | undefined;
	let claimTimer: ReturnType<typeof setTimeout> | undefined;
	let catalogTimer: ReturnType<typeof setTimeout> | undefined;
	let watch: ReturnType<typeof setInterval> | undefined;
	/** Requests that were let in and have no answer yet. */
	const underWay = new Set<Promise<unknown>>();

	let catalog: Awaited<ReturnType<typeof openCatalog>>;
	try {
		keyring = await findKeyring(held);
		state = keyring ? "locked" : "unclaimed";
		catalog = await openCatalog({
			drivers,
			folder: join(held.path, "catalog"),
			bundled,
			fetch: createProviderFetch({ network, signal: shutdown.signal, maxBytes: fileLimit }),
		});
	} catch (error) {
		held.release();
		throw error;
	}

	/** The last refresh, if it ended while there was no database to record it. */
	let unrecorded: NewEvent | null = null;
	let refreshing: Promise<void> | undefined;
	async function refreshCatalog() {
		const refresh = await catalog.refresh();
		if (shutdown.signal.aborted) return;
		onCatalogCheck?.(now());
		const text = refresh.result === "failed" ? refresh.reason : undefined;
		const event = { ...catalogEvents[refresh.result], type: "catalog.refresh", detail: { text } };
		if (studio) studio.diagnostics.record(event);
		else unrecorded = event;
		refreshIn(refreshMs);
	}
	function refreshIn(ms: number) {
		catalogTimer = setTimeout(() => {
			refreshing = refreshCatalog();
			// `end` hears of a failure as well.
			refreshing.catch(() => {});
		}, ms).unref();
	}
	refreshIn(Math.min(refreshMs, Math.max(0, catalogCheckedAt + refreshMs - now())));

	const isLocking = () => state === "locking";
	const refuseLocking = () => {
		if (isLocking()) throw closed("locking");
	};
	/** Every change of state but the last. Nothing leads out of `locking`. */
	function become(next: "opening" | "open" | "finishing", since = 0) {
		refuseLocking();
		state = next;
		elapsed.restart(since);
	}
	/**
	 * How long the owner has been away. Below 0 while an open studio may still go unused. It looks at the
	 * clock itself, since anything can be the first to run after a sleep.
	 */
	function awayMs() {
		if (state === "finishing") return elapsed.read();
		return state === "open" && studio ? elapsed.read() - studio.lockAfter.minutes * 60_000 : -1;
	}
	/** Whether a submission that starts now gets its answer before the lock. */
	const maySubmit = () => awayMs() < finishMs - lastSubmitMs;
	/** A browser came in, so the time begins again for all. */
	function arrive() {
		if (state === "open") elapsed.restart();
	}

	/**
	 * The master key, if this is the owner's login, and the keyring it was checked against. Whoever calls
	 * this overwrites the key after use.
	 */
	async function unwrap(username: string, password: string) {
		const seen = keyring;
		const release = attempts.start("sign-in");
		const wrong = new AccessError("Check your username and password.", 403, "invalid-login");
		// These cannot be the owner's, so they are refused before the slow hash.
		if (!seen || !isUsername(username) || Buffer.byteLength(normalPassword(password)) > 1024)
			throw wrong;
		const master = await openKeyring(seen, { username, password }, profile).catch(
			(error: unknown) => {
				throw error instanceof SlotError && error.reason === "wrong" ? wrong : error;
			},
		);
		release();
		return { master, seen };
	}
	/** The password or recovery key was checked against this keyring, which may have changed since. */
	const requireSame = (seen: Keyring) => {
		if (seen !== keyring) throw staleProof();
	};

	/** As `unwrap`, with the words of the recovery key. Nobody can guess those, so tries are not counted. */
	async function unwrapWords(words: string) {
		if (isBackupCode(words)) throw backupCodeGiven();
		const seen = keyring;
		if (!seen) throw wrongRecoveryKey("wrong");
		// Nobody has shown a secret yet, so this does not say where the directory is.
		if (!seen.slots.recovery) throw new AccessError(setupUnfinished("its data directory"), 403);
		const master = await openKeyring(seen, { words }).catch((error: unknown) => {
			throw error instanceof SlotError ? wrongRecoveryKey(error.reason) : error;
		});
		return { master, seen };
	}

	/**
	 * Open the database with a master key that belongs to the keyring, before anybody is let in. This
	 * takes the key over. If it fails, the key was in memory for nothing, and the process ends.
	 */
	async function unlock(master: Buffer, revision: number, present?: string[]) {
		let storage: Storage | undefined;
		try {
			storage = await openStorage(held, Buffer.from(master));
			await storage.transaction((tx) => adoptKeyring(tx, revision));
			become("opening");
		} catch (error) {
			master.fill(0);
			lock();
			await storage?.close();
			throw error;
		}
		const access = createOwnerAccess(storage, {
			attempts,
			now,
			present,
			inTurn: inStep,
			onChange: judge,
			async checkPassword(username, password) {
				const { master: found, seen } = await unwrap(username, password);
				const same = timingSafeEqual(found, master);
				found.fill(0);
				if (!same) throw staleProof();
				requireSame(seen);
			},
		});
		opened = { storage, access, master, recovery: null, replacement: null, replacedBy: null };
		watch = setInterval(tick, 1000).unref();
		return opened;
	}

	/** Go as far as the owner has come: to the recovery key, or all the way. */
	async function advance() {
		refuseLocking();
		if (state === "opening") elapsed.restart();
		if (!opened?.access.present().length) return;
		if (studio) {
			if (state === "finishing") become("open");
			// Jobs may have been held back.
			return studio.wake();
		}
		if (!keyring?.slots.recovery) {
			// Everyone who signs in gets the whole time.
			opened.recovery ??= createRecoveryStep();
			opened.recovery.expires = now() + recoveryMs;
			return;
		}
		opened.recovery = null;
		const { storage, access, master } = opened;
		const { signal } = shutdown;
		// Known before anything else can happen, since `end` has to close it.
		studio = await openStudio({
			storage,
			access,
			catalog,
			drivers,
			network,
			now,
			disk,
			maySubmit,
			signal,
		}).catch((error: unknown) => {
			refuseLocking();
			throw error;
		});
		become("open");
		keep?.(() => ({ master: Buffer.from(master), present: access.present() }));
		if (unrecorded) studio.diagnostics.record(unrecorded);
		unrecorded = null;
	}

	/**
	 * Replace the keyring, for a new password or recovery key. From then on only `heir` goes on. First the
	 * submissions under way record their answer, so that a lock right after this loses no paid task. Other
	 * browsers can sign in and out meanwhile. `allow` can still refuse, and nothing has changed then.
	 * Without a sure end the studio locks, and the next opening ends the other sessions.
	 */
	async function changeKeyring(
		heir: Heir,
		{
			allow,
			write,
			unsure,
		}: {
			allow: () => unknown;
			write: (seen: Keyring, master: Buffer) => Promise<Keyring>;
			/** What the owner can do after an end that is not sure. */
			unsure: string;
		},
	) {
		const seen = keyring;
		const resume = await studio?.pauseSubmissions(lockReplyMs);
		try {
			return await inStep(async () => {
				if (!opened || !seen) throw staleProof();
				// Also when the studio has opened only since then.
				if (studio && !resume)
					throw new AccessError(
						"Siluet could not pause jobs. Nothing has changed. Try again.",
						503,
					);
				requireSame(seen);
				await allow();
				refuseLocking();
				try {
					const issued = await replaceKeyring(opened, heir, seen, write);
					arrive();
					await advance();
					refuseLocking();
					return issued;
				} catch (error) {
					if (error instanceof DirectoryError) throw error;
					lock();
					throw new AccessError(unsure, 409, "locking");
				}
			});
		} finally {
			resume?.();
		}
	}
	/**
	 * Only after a `DirectoryError` is the earlier keyring still in place for certain. Until then no other
	 * session gets anything, and after any other end none goes on.
	 */
	async function replaceKeyring(
		current: Opened,
		heir: Heir,
		seen: Keyring,
		write: (seen: Keyring, master: Buffer) => Promise<Keyring>,
	) {
		const { access, master } = current;
		const release = access.holdOthers(heir);
		const next = await write(seen, master).catch((error: unknown) => {
			const isInPlace = error instanceof DirectoryError;
			if (!isInPlace) lock();
			release(isInPlace);
			throw error;
		});
		keyring = next;
		current.replacement = null;
		release(false);
		return access.followKeyring(next.revision, heir).catch((cause: unknown) => {
			throw new Error("The database does not follow the new keyring.", { cause });
		});
	}
	/** The new recovery key that this session has to confirm. */
	function recoveryStep(session: string) {
		const { recovery, replacement } = opened ?? {};
		const step = recovery ?? (replacement?.session === session ? replacement.step : null);
		return step && now() < step.expires ? step : null;
	}
	const writePassword = (login: Login) => (seen: Keyring, master: Buffer) =>
		changePassword(held.path, seen, master, login, profile);

	/** Begin to finish once nobody is there any more, and lock when an opening was given up or has run out. */
	function judge() {
		if (!opened || entering || isLocking()) return;
		const { access, recovery } = opened;
		const isThere = access.present().length > 0;
		// The computer may have slept since the last one left.
		if (state === "open" && !isThere) become("finishing", Math.max(0, now() - access.leftAt()));
		if (state !== "opening") return;
		// The stopwatch goes on when the clock is set back.
		const isInTime = elapsed.read() < (isThere ? recoveryMs : proofMs);
		if (isInTime && (isThere ? recovery && now() < recovery.expires : access.waiting())) return;
		lock();
	}
	/** After the time that the owner chose, an unused studio asks every browser for the password again. */
	function leaveIdle() {
		if (state !== "open" || entering || !opened) return;
		const away = awayMs();
		if (away < 0) return;
		become("finishing", away);
		opened.replacement = null;
		opened.access.dismiss();
	}
	/** Lock once the owner's jobs are finished, or have had their time. */
	async function finish() {
		if (state !== "finishing" || entering) return;
		if (studio && awayMs() < finishMs) {
			const wasBusy = studio.isFinishingFiles();
			// If they cannot be read, the next look may tell.
			const left = await studio.jobs.atLeaving().catch(() => null);
			if (!left || left.running || (left.waiting && maySubmit())) return;
			// Somebody may have come back meanwhile.
			if (state !== "finishing" || entering || studio.isFinishingFiles()) return;
			// Somebody gave the right password or recovery key, and types what comes next.
			if (opened?.access.waiting()) return;
			// It may have brought back a job that was not counted yet.
			if (wasBusy) return finish();
		}
		lock();
	}

	/** What only the clock tells: who never came, whose session ran out, and which opening took too long. */
	async function tick() {
		if (entering || isLocking()) return;
		leaveIdle();
		const { replacement } = opened ?? {};
		if (opened && replacement && now() >= replacement.step.expires) opened.replacement = null;
		await opened?.access.sweep().catch(() => {});
		judge();
		await finish();
	}

	/** One step through the door, after the one before it. */
	function inStep<T>(work: () => Promise<T>) {
		return inOrder(async () => {
			// An opening may have run out since the last look.
			judge();
			entering++;
			try {
				refuseLocking();
				return await work();
			} finally {
				entering--;
				judge();
			}
		});
	}

	/**
	 * With the master key from `seen`, let a browser in. This opens the database if nobody has, and
	 * overwrites the key.
	 */
	async function enter<T>(
		master: Buffer,
		seen: Keyring,
		work: (access: OwnerAccess) => Promise<T>,
	) {
		try {
			return await inStep(async () => {
				requireSame(seen);
				const { access } = opened ?? (await unlock(Buffer.from(master), seen.revision));
				const result = await work(access);
				await advance();
				return result;
			});
		} finally {
			master.fill(0);
		}
	}

	/**
	 * Finish what is under way, while the port is still open, and close everything. Submissions wait
	 * `replyMs` for their answer. Every part runs, whatever becomes of the others.
	 */
	function end(replyMs: number) {
		ending ??= (async () => {
			state = "locking";
			shutdown.abort();
			clearInterval(watch);
			clearTimeout(claimTimer);
			clearTimeout(catalogTimer);
			keep?.(null);
			const failures: unknown[] = [];
			const part = async (work: () => unknown) => {
				try {
					await work();
				} catch (error) {
					failures.push(error);
				}
			};
			const { promise: tooLate, resolve } = Promise.withResolvers<void>();
			const timer = setTimeout(resolve, replyMs + 1000);
			const answered = async () => {
				while (underWay.size) await Promise.allSettled(underWay);
			};
			await Promise.all([
				part(() => Promise.race([answered(), tooLate])),
				part(() => refreshing),
				part(async () => {
					// A step under way may still open the database or the studio.
					await inOrder(async () => {});
					await studio?.close(replyMs);
				}),
			]);
			clearTimeout(timer);
			await part(() => opened?.storage.close());
			opened?.master.fill(0);
			await part(held.release);
			if (failures.length) throw failures[0];
		})();
		return ending;
	}
	function lock() {
		if (ending) return;
		void end(lockReplyMs)
			.catch(() => console.error("Siluet could not close its database."))
			.finally(onLocked);
	}

	const invalidClaim = () =>
		new AccessError("Check the claim token in your terminal.", 403, "invalid-claim");
	const isClaimToken = (value: string) =>
		claimToken !== null &&
		now() < claimToken.expires &&
		timingSafeEqual(Buffer.from(digestOf(value)), Buffer.from(claimToken.digest));
	function createClaimToken() {
		const token = randomToken();
		claimToken = { digest: digestOf(token), expires: now() + claimMs };
		return token;
	}
	function checkLogin(name: string, password: string): Login {
		const username = normalUsername(name);
		if (!isUsername(username))
			throw new AccessError("Use a username of 1–64 characters without control characters.", 400);
		requireGoodPassword(password, username);
		return { username, password };
	}

	if (kept && keyring) {
		// `vite dev` loaded the server again, so the owner is still there.
		const { master, present } = kept;
		const { revision } = keyring;
		await inStep(async () => {
			await unlock(master, revision, present);
			await advance();
		});
	}

	const door = {
		id: held.id,
		origin,
		get state() {
			return state;
		},
		get studio() {
			return studio;
		},
		/** The browsers, from the first right password until the end. */
		get access() {
			return opened?.access ?? null;
		},
		/** What the owner has to do before the studio opens. */
		get recovery() {
			return opened?.recovery ?? null;
		},
		get hasOwner() {
			return keyring !== null;
		},
		/** Until the studio has an owner, print where to set it up and a fresh token. */
		announceSetup() {
			if (state !== "unclaimed") return;
			console.info("Setup URL:", new URL("/setup", origin).href);
			console.info("Claim token:", createClaimToken());
			claimTimer = setTimeout(door.announceSetup, claimMs).unref();
		},
		createClaimToken,

		/** Let a request in. Locking waits for its answer. */
		async admit<T>(work: () => Promise<T>) {
			// The computer may have slept until this request.
			judge();
			leaveIdle();
			await finish();
			if (isLocking()) return work();
			const request = work();
			underWay.add(request);
			try {
				return await request;
			} finally {
				underWay.delete(request);
			}
		},

		async claim(token: string, name: string, password: string, key: string) {
			refuseLocking();
			const release = attempts.start("claim");
			if (!isClaimToken(token)) throw invalidClaim();
			release();
			const login = checkLogin(name, password);
			return inStep(async () => {
				if (keyring || !isClaimToken(token)) throw invalidClaim();
				const { master, filled, ...claimed } = await claimDirectory(
					held,
					login,
					async (tx) => {
						await tx.run(sql`INSERT INTO owner (singleton, username, created_at, keyring_revision)
							VALUES (1, ${login.username}, ${now()}, 1)`);
						return insertSession(tx, key, now());
					},
					profile,
				).catch(async (error: unknown) => {
					// If the keyring is there, the next process finishes this claim.
					if (await findKeyring(held).catch(() => true)) lock();
					throw error;
				});
				claimToken = null;
				keyring = claimed.keyring;
				const { access } = await unlock(master, keyring.revision);
				const issued = await access.admit(filled);
				await advance();
				return issued;
			});
		},
		/** Sign in one browser key. With an authenticator, this gives a proof to finish with a code. */
		async signIn(
			name: string,
			password: string,
			key: string,
			{ base = null, reopen = false }: { base?: string | null; reopen?: boolean } = {},
		) {
			refuseLocking();
			const { master, seen } = await unwrap(name, password);
			return enter(master, seen, async (access) => {
				const result = await access.signIn(key, base, { reopen });
				// Without its code, a password is no use of the studio.
				if (result.kind === "session") arrive();
				return result;
			});
		},
		completeSignIn(proof: string, key: string, code: string, base: string | null = null) {
			return inStep(async () => {
				if (!opened) throw staleProof();
				const issued = await opened.access.completeSignIn(proof, key, code, base);
				arrive();
				await advance();
				return issued;
			});
		},
		/** Begin with the recovery key in place of the password. Its proof leads to a new one. */
		async recover(words: string, key: string) {
			refuseLocking();
			const { master, seen } = await unwrapWords(words);
			return enter(master, seen, (access) => access.recovery.start(key));
		},
		giveRecoveryCode(proof: string, key: string, code: string) {
			return inStep(async () => {
				if (!opened) throw staleProof();
				const next = await opened.access.recovery.giveCode(proof, key, code);
				await advance();
				return next;
			});
		},
		/** The last step of a recovery. Only this browser goes on, and it is signed in. */
		async finishRecovery(proof: string, key: string, password: string) {
			refuseLocking();
			if (!opened) throw staleProof();
			const { recovery } = opened.access;
			const { username } = await recovery.allowed(proof, key);
			requireGoodPassword(password, username);
			const issued = await changeKeyring(
				{ key },
				{
					allow: () => recovery.allowed(proof, key),
					write: writePassword({ username, password }),
					unsure: recoveryUnsure,
				},
			);
			if (!issued) throw staleProof();
			return issued;
		},
		/** Also gives up a recovery. */
		cancelSignIn: (proof: string, key: string) => opened?.access.cancelSignIn(proof, key),
		/** A new bearer for this key's session. Null when it is over, or there never was one. */
		async resume(key: string, previous: unknown) {
			refuseLocking();
			if (state === "locked") throw closed("locked");
			const reason = state === "finishing" ? state : "locked";
			return opened ? opened.access.resume(key, previous, reason) : null;
		},
		async signOut(key: string, loginId: string) {
			refuseLocking();
			if (!opened) throw closed("locked");
			const { access } = opened;
			// In its turn, so that the answer knows whether the studio locks.
			const outcome = await inStep(() => access.signOut(key, loginId));
			await finish();
			return { outcome, locking: isLocking() };
		},
		/** Replace the password. Only this session goes on. */
		async changePassword(session: string, given: { password: string; code: string; next: string }) {
			const at = now();
			refuseLocking();
			if (!opened) throw closed("locked");
			const { security } = opened.access;
			const owner = await security.verify(given.password);
			requireGoodPassword(given.next, owner.username);
			await changeKeyring(
				{ session },
				{
					allow: () => security.giveCode(owner, session, given.code, at),
					write: writePassword({ username: owner.username, password: given.next }),
					unsure: passwordUnsure,
				},
			);
		},
		/** Make another recovery key for this session to confirm. The one in use works until then. */
		async renewRecoveryKey(session: string, given: { password: string; code: string }) {
			const at = now();
			refuseLocking();
			if (!opened) throw closed("locked");
			const { security } = opened.access;
			const owner = await security.verify(given.password);
			await inStep(async () => {
				if (!opened) throw closed("locked");
				await security.giveCode(owner, session, given.code, at);
				const step = createRecoveryStep();
				step.expires = now() + recoveryMs;
				opened.replacement = { step, session };
				opened.replacedBy = null;
			});
		},
		recoveryStep,
		keepRecoveryKey: (session: string) =>
			inStep(async () => {
				// The answer to its confirmation can have been lost on the way.
				if (opened?.replacedBy === session)
					throw new AccessError(
						"Your new recovery key is in use already, and the earlier one no longer works.",
						403,
					);
				if (opened?.replacement?.session === session) opened.replacement = null;
			}),
		/** Finish the recovery step with words from the copy that the owner made. */
		async confirmRecoveryKey(session: string, words: string[]) {
			const find = () => {
				const step = recoveryStep(session);
				if (!step) throw staleProof();
				return step;
			};
			const step = await inStep(async () => find());
			if (!step.matches(words)) return false;
			await changeKeyring(
				{ session },
				{
					async allow() {
						if (find() !== step || !(await opened?.access.isLive(session))) throw staleProof();
					},
					async write(seen, master) {
						const changed = await step.confirm(held.path, seen, master);
						// Before the next step, which may ask to keep the earlier key.
						if (opened) opened.replacedBy = session;
						return changed;
					},
					unsure: recoveryKeyUnsure,
				},
			);
			return true;
		},

		/** The owner did something, which an open studio waits for. */
		use() {
			if (state === "open" && awayMs() < 0) elapsed.restart();
		},
		/** Lock now, for every browser and without finishing any job. */
		lock,
		/** Look at the clock now, as the door does every second while its key is in memory. */
		tick,
		/** Close for a normal stop, or wait for a lock that is under way. */
		close: () => end(stopReplyMs),
	};
	return door;
}
export type Door = Awaited<ReturnType<typeof openDoor>>;
