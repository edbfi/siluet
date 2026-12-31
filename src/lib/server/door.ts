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
import { createOwnerAccess, type OwnerAccess, proofMs } from "./owner/access";
import { createAttempts } from "./owner/attempts";
import {
	digestOf,
	normalPassword,
	normalUsername,
	randomToken,
	requireGoodPassword,
} from "./owner/credentials";
import { AccessError, closed, staleProof } from "./owner/errors";
import { createRecoveryStep, type RecoveryStep } from "./owner/recovery-step";
import { adoptKeyring, insertSession } from "./owner/sessions";
import { claimDirectory, findKeyring } from "./storage/claim";
import { holdDirectory } from "./storage/directory";
import { type Keyring, openKeyring } from "./storage/keyring";
import { checkout } from "./storage/private-directory";
import { openStorage, type Storage } from "./storage/storage";
import { openStudio, type Studio } from "./studio";

/** The model list is built once a day. */
const refreshMs = 24 * 60 * 60_000;
export const claimMs = 15 * 60_000;
/** Long enough to write the recovery key down. */
const recoveryMs = 15 * 60_000;
/** Longer than a submission can take by its own limits, so locking never loses a paid task. */
const lockReplyMs = 160_000;
/** Longest wait for a reply to a submission when Siluet stops. */
const stopReplyMs = 20_000;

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
 * - `locking`: nothing new starts, and the process ends once what is under way has ended.
 */
export type DoorState = "unclaimed" | "locked" | "opening" | "open" | "locking";

/** An open studio as `vite dev` keeps it while it loads the server again. */
export type Kept = { master: Buffer; present: string[] };

type Opened = {
	storage: Storage;
	access: OwnerAccess;
	master: Buffer;
	/** Until the owner has saved the recovery key. */
	recovery: RecoveryStep | null;
};

/**
 * Decides when the studio is open. The master key is in memory only from the owner's password until
 * the last browser that gave it has signed out. JavaScript cannot erase it for certain, so locking
 * ends the process, and the launcher starts a locked one in its place.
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
		}, ms).unref();
	}
	refreshIn(Math.min(refreshMs, Math.max(0, catalogCheckedAt + refreshMs - now())));

	const isLocking = () => state === "locking";
	const refuseLocking = () => {
		if (isLocking()) throw closed("locking");
	};

	/** The master key, if this is the owner's login. Whoever calls this overwrites it after use. */
	async function unwrap(username: string, password: string) {
		const seen = keyring;
		const release = attempts.start("sign-in");
		const wrong = new AccessError("Check your username and password.", 403, "invalid-login");
		// Too long to be a password, so it is refused before the slow hash.
		if (!seen || Buffer.byteLength(normalPassword(password)) > 1024) throw wrong;
		const master = await openKeyring(seen, { username, password }, profile).catch(
			(error: unknown) => {
				throw error instanceof SlotError && error.reason === "wrong" ? wrong : error;
			},
		);
		release();
		// The password changed while this one was checked.
		if (seen !== keyring) {
			master.fill(0);
			throw staleProof();
		}
		return master;
	}

	/** Open the database with a master key that belongs to the keyring, before anybody is let in. */
	async function unlock(master: Buffer, revision: number, present?: string[]) {
		const storage = await openStorage(held, Buffer.from(master));
		try {
			await storage.transaction((tx) => adoptKeyring(tx, revision));
		} catch (error) {
			await storage.close();
			throw error;
		}
		const access = createOwnerAccess(storage, {
			attempts,
			now,
			present,
			onChange: judge,
			async checkPassword(username, password) {
				const found = await unwrap(username, password);
				const same = timingSafeEqual(found, master);
				found.fill(0);
				if (!same) throw staleProof();
			},
		});
		opened = { storage, access, master, recovery: null };
		state = "opening";
		watch = setInterval(judge, 1000).unref();
		return opened;
	}

	/** Go as far as the owner has come: to the recovery key, or all the way. */
	async function advance() {
		if (!opened || studio || isLocking() || !opened.access.present().length) return;
		if (!keyring?.slots.recovery) {
			// Everyone who signs in gets the whole time.
			opened.recovery ??= createRecoveryStep();
			opened.recovery.expires = now() + recoveryMs;
			return;
		}
		opened.recovery = null;
		const { storage, access, master } = opened;
		const open = await openStudio({ storage, access, catalog, drivers, network, now, disk });
		if (isLocking()) return void (await open.close(0));
		studio = open;
		state = "open";
		clearInterval(watch);
		keep?.(() => ({ master: Buffer.from(master), present: access.present() }));
		if (unrecorded) studio.diagnostics.record(unrecorded);
		unrecorded = null;
	}

	/** Lock once nobody is there any more, or an opening has run out. */
	function judge() {
		if (!opened || entering || isLocking()) return;
		const { access, recovery } = opened;
		if (access.present().length) {
			if (state === "open" || (recovery && now() < recovery.expires)) return;
		} else if (state === "opening" && access.waiting()) return;
		lock();
	}

	/** One step through the door, after the one before it. */
	function inStep<T>(work: () => Promise<T>) {
		return inOrder(async () => {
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
	 * Finish what is under way, while the port is still open, and close everything. Submissions wait
	 * `replyMs` for their answer.
	 */
	function end(replyMs: number) {
		ending ??= (async () => {
			state = "locking";
			shutdown.abort();
			clearInterval(watch);
			clearTimeout(claimTimer);
			clearTimeout(catalogTimer);
			keep?.(null);
			studio?.stop();
			const { promise: tooLate, resolve } = Promise.withResolvers<void>();
			const timer = setTimeout(resolve, replyMs + 1000);
			const answered = async () => {
				while (underWay.size) await Promise.allSettled(underWay);
			};
			await Promise.all([Promise.race([answered(), tooLate]), studio?.close(replyMs), refreshing]);
			clearTimeout(timer);
			await opened?.storage.close();
			opened?.master.fill(0);
			held.release();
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
		if (!username || Array.from(username).length > 64 || /\p{Cc}/u.test(username))
			throw new AccessError("Use a username of 1–64 characters without control characters.", 400);
		requireGoodPassword(password, username);
		return { username, password };
	}

	if (kept && keyring) {
		// `vite dev` loaded the server again, so the owner is still there.
		await unlock(kept.master, keyring.revision, kept.present);
		await advance();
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
				);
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
			const master = await unwrap(name, password);
			return inStep(async () => {
				try {
					const { access } = opened ?? (await unlock(Buffer.from(master), keyring?.revision ?? 0));
					const result = await access.signIn(key, base, { reopen });
					await advance();
					return result;
				} finally {
					master.fill(0);
					// The database did not open, but its key was in memory.
					if (!opened) lock();
				}
			});
		},
		completeSignIn(proof: string, key: string, code: string, base: string | null = null) {
			return inStep(async () => {
				if (!opened) throw staleProof();
				const issued = await opened.access.completeSignIn(proof, key, code, base);
				await advance();
				return issued;
			});
		},
		cancelSignIn: (proof: string, key: string) => opened?.access.cancelSignIn(proof, key),
		/** A new bearer for this key's session. Null when it is over, or there never was one. */
		async resume(key: string, previous: unknown) {
			refuseLocking();
			if (state === "locked") throw closed("locked");
			return opened ? opened.access.resume(key, previous) : null;
		},
		async signOut(key: string, loginId: string) {
			refuseLocking();
			if (!opened) throw closed("locked");
			const outcome = await opened.access.signOut(key, loginId);
			return { outcome, locking: isLocking() };
		},
		/** Finish the recovery step with words from the copy that the owner made. */
		confirmRecoveryKey(session: string, words: string[]) {
			return inStep(async () => {
				if (!opened?.recovery || !keyring) throw staleProof();
				const { storage, master, recovery } = opened;
				const changed = await recovery.confirm(held.path, keyring, master, words);
				if (!changed) return false;
				keyring = changed;
				await storage.transaction((tx) => adoptKeyring(tx, changed.revision, session));
				await advance();
				return true;
			});
		},

		/** Look at the clock now, as the door does every second while it opens. */
		judge,
		/** Close for a normal stop, or wait for a lock that is under way. */
		close: () => end(stopReplyMs),
	};
	return door;
}
export type Door = Awaited<ReturnType<typeof openDoor>>;
