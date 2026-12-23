import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { isExtMediaJob, isExtMixedJob } from "#lib/shared/media-catalog/seedance-ext.ts";
import { layerOperation } from "../../shared/gallery/positioned-layers";
import { parseReferenceUrl } from "../../shared/image-studio/references";
import { isWan26Generation, wanMediaAddress } from "../../shared/media-catalog/toapis-wan26";
import {
	legacyToapisOrigin,
	type ToapisOrigin,
	toapisOrigin,
} from "../../shared/providers/toapis-origin";
import { originalLinkLifetimeMs } from "../services/jobs/result-window";
import { contractRecovery } from "../services/queue/contract";
import { distinctFrameOutput, requiresInputProof } from "../services/queue/contracts/frame-input";
import { mediaFile } from "../services/queue/contracts/media-file";
import { needsMediaProof } from "../services/queue/contracts/media-input";
import {
	protectsPoyoInput,
	sendsSubjectClip,
	videoInputGuard,
} from "../services/queue/contracts/poyo-input";
import { isExtensionClaim } from "../services/queue/contracts/seedance-extension";
import { sharedClosed } from "../services/queue/contracts/shared-video-binding";
import { sharedDistinctOutput } from "../services/queue/contracts/shared-video-claim";
import { isSharedOriginal } from "../services/queue/review-signature";
import { authorizedExtensionOutput } from "./extension-read";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { type ResultKeys as Keys, resultCrypto } from "./job-result-crypto";
import { type AddressHistory, type Entry, rememberAddress } from "./job-result-history";
import { PairObservationCancelled, pairRecorder, permitsPair } from "./job-result-pair";
import { availableReviewSignerIn } from "./review-signature";
import { extensionEnabled } from "./runtime-installation";
import { pairStoragePresent } from "./set-retry";
import { statusCycle } from "./status-cycle";
import { toapisCredentialPrefix } from "./toapis-credential";
import {
	hasFailedWanExclusions,
	holdWanRedirects,
	revokeWanDisclosures,
	sweepWanDisclosures,
	wanCutoffSaved,
	wanDisclosureHeld,
	wanExclusionFailed,
} from "./wan-disclosures";

export { watchWanDisclosures } from "./wan-disclosures";

const poyoOrigin = "https://api.poyo.ai";
type Origin = typeof poyoOrigin | ToapisOrigin;
type Slot = { position: number; role: "primary" | "alternate" };
export type ResultLink = Slot & { url: string };
type Gap = Slot & { state: "failed" | "invalid" | "missing" };
export type ResultObservation = {
	/** The row RETURNING * after the reservation succeeded, including any recovered task. */
	job: ImageJob;
	origin: Origin;
	observedAt: number;
	/** Expiry from a separate link-only read, or the pre-update job. */
	expiresAt?: number | null;
	/** True only if this job had never committed completion before the read. */
	firstCompletion: boolean;
	links: readonly ResultLink[];
	gaps?: readonly Gap[];
	/** The read dropped a backup link that was a submitted clip or sound. */
	returnedBackup?: true;
};
type Reader = Pick<InstallationTransaction, "get" | "all">;
type Limit = { deadline: number; kind: "expiry" | "retention" };
type Window = {
	origin: Origin;
	end_at: number;
	kind: Limit["kind"];
	cutoff: number | null;
	history: string;
	heads: string;
	gaps: string;
	seal: string | null;
};
type Head = Limit & { observed_at: number; seal: string | null; revision?: string };
type Heads = Record<string, Head>;
type Failure = { deadline: number; end_at: number; covers_first: number };
type Stored = Slot & Head & { ciphertext: string | null };
export type ResultMetadata = Slot &
	Limit & {
		windowClosed?: true;
		revision?: string;
		state: "available" | "expired" | "unavailable" | Gap["state"];
	};
// An inconsistent but signed window limits later admissions even after an
// upsert reconciles its heads. Existing authenticated deliveries keep their clocks.
type History = Entry[] | AddressHistory;
const historyFields = (history: History): AddressHistory =>
	Array.isArray(history) ? { entries: history } : history;

const videoKey = ({ provider, model, operation }: ImageJob) => ({
	provider,
	model,
	operation,
	route: "POST /v1/videos/generations",
});
/** Jobs whose Save records every address that led to an input. */
export const tracksRedirects = (job: ImageJob) =>
	isExtensionClaim(job) ||
	isSharedOriginal(job.id) ||
	protectsPoyoInput(job) ||
	isExtMediaJob(job) ||
	needsMediaProof(job) ||
	isWan26Generation(videoKey(job));

// A text request without audio sends nothing a result could lead back to. Save has authenticated
// the binding or contract before it asks.
const noInputs = (job: ImageJob) => {
	if (job.operation !== "text-to-video") return false;
	if (!isSharedOriginal(job.id))
		return /^(wan1\.[0-9a-f]{64}\.-\.-\.)?[0-9a-f]{64}$/.test(job.binding ?? "");
	return !!job.contract?.includes('"inputTags":[]');
};
/** Jobs whose Save answers to the exclusions it records. The others never need the link store. */
const checksExclusions = (job: ImageJob) => tracksRedirects(job) && !noInputs(job);

/**
 * Whether the job's links are closed for good, so Retry download has nothing to offer. HappyWan
 * originals and extensions keep their own Retry rules.
 */
export const linksClosed = (job: ResultJob) =>
	job.link_expires_at === 0 &&
	checksExclusions(job) &&
	!isSharedOriginal(job.id) &&
	!isExtensionClaim(job);

async function redirectGuard(db: Reader, job: ImageJob) {
	if (isSharedOriginal(job.id))
		return { distinctOutput: sharedDistinctOutput(job, await availableReviewSignerIn(db)) };
	// Even a mismatched model or operation can carry a protected ID or binding.
	return videoInputGuard(job, tracksRedirects(job) ? await availableReviewSignerIn(db) : undefined);
}

function distinctLinks(
	links: readonly ResultLink[],
	distinct: ((value: unknown) => boolean) | undefined,
) {
	if (!distinct) return [];
	const accepted: ResultLink[] = [];
	for (const link of links) {
		if (distinct(link.url)) accepted.push(link);
		else if (link.role === "primary") return [];
	}
	return accepted;
}

/** Whether a stored history names a redirect, or has a shape Siluet never writes. */
function recordsRedirects(stored: string) {
	try {
		const { entries, redirects = [] } = historyFields(JSON.parse(stored));
		return !Array.isArray(entries) || !Array.isArray(redirects) || redirects.length > 0;
	} catch {
		return true;
	}
}

/** Jobs that name a returned clip or sound by its file, whatever its signature. */
export const comparesFiles = (job: ImageJob) =>
	isExtMixedJob(job) || needsMediaProof(job) || sendsSubjectClip(job);

// They also exclude a redirector whatever its signature. Every other operation keeps the query.
const redirectDigest = (keys: Keys, url: string, job?: ImageJob) =>
	keys.digest(job && comparesFiles(job) ? mediaFile(new URL(url)) : wanMediaAddress(new URL(url)));

/** Remember that this primary's backup was withheld, within the usual bound. */
function noteBackup(history: AddressHistory, keys: Keys, primary: string, job: ImageJob) {
	const noted = new Set(history.returnedWith).add(redirectDigest(keys, primary, job));
	return { returnedWith: [...noted].slice(-32) };
}

function blocked(history: History, keys: Keys, url: string, job: ImageJob) {
	return !Array.isArray(history) && history.redirects?.includes(redirectDigest(keys, url, job));
}

const valid = (value: number) => Number.isSafeInteger(value) && value >= 0;
const safeUrl = (url: string) =>
	url.length <= 8192 &&
	/^https:\/\//i.test(url) &&
	url.isWellFormed() &&
	parseReferenceUrl(url)?.url === url;

type ResultJob = ImageJob & { link_expires_at?: number | null };
function limit(
	job: ResultJob,
	prior?: Window,
	failed?: Failure,
	observedExpiry?: number | null,
): Limit {
	const closedShared = isSharedOriginal(job.id) && sharedClosed(job);
	// closeWanLinks uses zero for a local cutoff. ToAPIs expiry timestamps are positive.
	if (job.link_expires_at === 0 && tracksRedirects(job)) return { deadline: 0, kind: "retention" };
	const start = job.submission_recorded_at ?? job.created_at;
	const cap = start + statusCycle.endMs[job.provider];
	// Layer status synthesizes expires_at for Save from the first delivery.
	// Jobs clocks each URL separately, including on a link-only read.
	const layerSave = job.provider === "poyo" && job.operation === layerOperation;
	// A failed write also records the local cap. Only a shorter result window proves expiry.
	const expiry = Math.min(
		// A pair Save can honor a supported clip that Jobs rejects for changing
		// position. Its expiry must not shorten previously retained Jobs links.
		layerSave || closedShared ? Infinity : (job.expires_at ?? Infinity),
		job.link_expires_at ?? Infinity,
		layerSave ? Infinity : (observedExpiry ?? Infinity),
		failed && failed.end_at < cap ? failed.end_at : Infinity,
	);
	if (
		!valid(start) ||
		(job.link_expires_at != null && !valid(job.link_expires_at)) ||
		(observedExpiry != null && !valid(observedExpiry)) ||
		!valid(cap) ||
		(job.expires_at !== null && !valid(job.expires_at)) ||
		(failed && !valid(failed.end_at)) ||
		(prior && !valid(prior.end_at))
	)
		return { deadline: 0, kind: "retention" };
	const current: Limit =
		expiry <= cap ? { deadline: expiry, kind: "expiry" } : { deadline: cap, kind: "retention" };
	return prior && prior.end_at <= current.deadline
		? { deadline: prior.end_at, kind: prior.kind }
		: current;
}

function lifetime(job: ImageJob, observedAt: number, end: Limit): Limit {
	const deadline = observedAt + originalLinkLifetimeMs;
	if (!valid(observedAt) || !valid(deadline)) return { deadline: 0, kind: "retention" };
	return job.provider === "poyo" && deadline <= end.deadline ? { deadline, kind: "expiry" } : end;
}

function retained(limit: Limit, cutoff: number): Limit {
	return cutoff < limit.deadline ? { deadline: cutoff, kind: "retention" } : limit;
}

const revisionOf = (ciphertext: string) =>
	createHash("sha256").update(ciphertext).digest("hex").slice(0, 32);
const slotKey = ({ position, role }: Slot) => `${position}:${role}`;
const historyData = (w: Window) => [w.end_at, w.kind, w.cutoff, w.history, w.heads, w.gaps];
const linkData = (row: Slot & Limit & { observed_at: number }) => [
	row.position,
	row.role,
	row.observed_at,
	row.deadline,
	row.kind,
];
const readWindow = (db: Reader, id: string) =>
	db.get<Window>(sql`SELECT * FROM job_result_window WHERE job_id=${id}`);

const readCutoff = (db: Reader, id: string) =>
	db.get<Failure>(sql`SELECT * FROM job_result_cutoff WHERE job_id=${id}`);

// A valid signature can belong to an older window. Check its complete set of
// signed heads even after a keyless sweep has removed expired ciphertext.
async function headsMatch(db: Reader, id: string, heads: Heads) {
	const rows = await db.all<Slot & Head>(sql`SELECT position,role,observed_at,deadline,kind,seal
		FROM job_result_link WHERE job_id=${id}`);
	return (
		rows.length === Object.keys(heads).length &&
		rows.every((row) => {
			const head = heads[slotKey(row)];
			return (
				head?.observed_at === row.observed_at &&
				head.deadline === row.deadline &&
				head.kind === row.kind &&
				head.seal === row.seal
			);
		})
	);
}

async function checkAdmissions(
	db: Reader,
	id: string,
	heads: Heads,
	history: History,
	fallback: number,
	keys: Keys,
) {
	const keep = new Set<string>();
	const prior = historyFields(history);
	if (prior.admitUntil === undefined && (await headsMatch(db, id, heads))) return { history, keep };

	const admitUntil = Math.min(prior.admitUntil ?? Infinity, fallback);
	// A Refresh can also return an intact sibling. Do not trade it for
	// a delivery that the damaged history would cut short.
	const longer = await db.all<Stored>(sql`SELECT * FROM job_result_link
		WHERE job_id=${id} AND deadline>${admitUntil} AND ciphertext IS NOT NULL`);
	for (const row of longer) {
		if (
			heads[slotKey(row)]?.seal === row.seal &&
			row.ciphertext &&
			keys.sealLink(linkData(row), row.ciphertext) === row.seal
		)
			keep.add(slotKey(row));
	}
	return { history: { ...prior, admitUntil }, keep };
}

async function authorized(
	tx: InstallationTransaction,
	job: ImageJob,
	origin: Origin,
	pair: boolean,
) {
	if (job.state !== "completed" || !job.task_id) return false;
	if (
		job.provider === "poyo"
			? origin !== poyoOrigin
			: origin !== toapisOrigin && origin !== legacyToapisOrigin
	)
		return false;
	const credential =
		origin === toapisOrigin
			? sql`instr(ciphertext,${toapisCredentialPrefix})=1`
			: origin === legacyToapisOrigin
				? sql`instr(ciphertext,':')=0`
				: sql`1`;
	return Boolean(
		await tx.get(sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
		AND state='completed' ${pair ? sql`` : sql`AND NOT ${pairStoragePresent}`} AND expires_at IS ${job.expires_at}
		AND created_at=${job.created_at} AND submission_recorded_at IS ${job.submission_recorded_at}
		AND EXISTS (SELECT 1 FROM provider_credential WHERE provider=${job.provider}
		AND revision=${job.revision} AND ciphertext IS NOT NULL AND ${credential})`),
	);
}

// Keep the earliest provider expiry even after sweeping the encrypted window.
async function retainExpiry(tx: InstallationTransaction, id: string, end: Limit) {
	if (end.kind === "expiry") {
		await tx.run(sql`UPDATE image_job SET link_expires_at=${end.deadline}
			WHERE id=${id} AND (link_expires_at IS NULL OR link_expires_at>${end.deadline})`);
	}
}

async function writeWindow(tx: InstallationTransaction, id: string, w: Window) {
	await tx.run(sql`INSERT INTO job_result_window(job_id,origin,end_at,kind,cutoff,history,heads,gaps,seal)
		VALUES (${id},${w.origin},${w.end_at},${w.kind},${w.cutoff},${w.history},${w.heads},${w.gaps},${w.seal})
		ON CONFLICT(job_id) DO UPDATE SET end_at=excluded.end_at,kind=excluded.kind,
		cutoff=excluded.cutoff,history=excluded.history,heads=excluded.heads,gaps=excluded.gaps,seal=excluded.seal`);
}

// An ignored upsert can resolve successfully without storing the new cutoff.
// Verify it before releasing any independent cutoff or clearing ciphertext.
async function sealWindow(tx: InstallationTransaction, id: string, window: Window, keys: Keys) {
	window.seal = keys.sealHistory(historyData(window));
	await writeWindow(tx, id, window);
	const stored = await readWindow(tx, id);
	if (
		!stored ||
		stored.origin !== window.origin ||
		stored.seal !== window.seal ||
		keys.sealHistory(historyData(stored)) !== window.seal
	)
		throw Error("Result window not saved");
}

async function writeLink(tx: InstallationTransaction, id: string, row: Stored, at: number) {
	// Preparing and writing a set can straddle expiry. Never replace a live
	// sibling delivery with a repeat whose first clock has already run out.
	const ciphertext = row.deadline > at ? row.ciphertext : null;
	return tx.get<{
		seal: string | null;
	}>(sql`INSERT INTO job_result_link(job_id,position,role,observed_at,deadline,kind,ciphertext,seal)
		VALUES (${id},${row.position},${row.role},${row.observed_at},${row.deadline},${row.kind},${ciphertext},${ciphertext ? row.seal : null})
		ON CONFLICT(job_id,position,role) DO UPDATE SET observed_at=excluded.observed_at,
		deadline=excluded.deadline,kind=excluded.kind,ciphertext=excluded.ciphertext,seal=excluded.seal
		WHERE observed_at<=excluded.observed_at
			AND (excluded.ciphertext IS NOT NULL OR ciphertext IS NULL OR deadline<=${at})
		RETURNING seal`);
}

// Keep the keyed seal until the job window ends. Even two replacements
// observed in the same millisecond must remain distinguishable after cleanup.
async function clearExpired(tx: InstallationTransaction, expired: SQL) {
	await tx.run(sql`UPDATE job_result_link SET ciphertext=NULL
        WHERE ciphertext IS NOT NULL AND ${expired}`);
}

const expiredForJob = (id: string, end: number, at: number) =>
	sql`(job_id=${id} AND (deadline<=${at} OR ${end}<=${at}))`;

// If a repeat expires after its upsert, roll back just the link savepoint.
// Reapply the set with that deadline passed so writeLink keeps the previous
// delivery and its signed head. Each retry excludes at least one more deadline.
async function writeBatch(
	tx: InstallationTransaction,
	id: string,
	window: Window,
	priorHeads: Heads,
	rows: Stored[],
	keys: Keys,
	create: boolean,
	failed: boolean,
	pair: boolean,
	dropAlternates: readonly number[],
	now: () => number,
) {
	const retry = new Error("Result link expired during write");
	const end = Math.min(window.end_at, window.cutoff ?? Infinity);
	let floor = 0;
	for (;;) {
		try {
			return await tx.transaction(async (nested) => {
				const heads = { ...priorHeads };
				if (create) await writeWindow(nested, id, window);
				let earliest = Infinity;
				for (const row of rows) {
					const written = await writeLink(nested, id, row, Math.max(floor, now()));
					if (!written && pair) throw Error("Pair link not saved");
					if (!written) continue;
					const { observed_at, deadline, kind } = row;
					heads[slotKey(row)] = {
						observed_at,
						deadline,
						kind,
						seal: written.seal,
						...(written.seal && row.revision && { revision: row.revision }),
					};
					if (written.seal && priorHeads[slotKey(row)]?.deadline > deadline)
						earliest = Math.min(earliest, deadline);
				}
				for (const position of dropAlternates) {
					const removed = await nested.get(
						sql`DELETE FROM job_result_link WHERE job_id=${id} AND position=${position} AND role='alternate' RETURNING position`,
					);
					if (!removed) throw Error("Pair alternate not removed");
					delete heads[slotKey({ position, role: "alternate" })];
				}
				window.heads = JSON.stringify(heads);
				await sealWindow(nested, id, window, keys);
				if (failed) await nested.run(sql`DELETE FROM job_result_cutoff WHERE job_id=${id}`);
				floor = Math.max(floor, now());
				if (earliest <= floor && floor < end) throw retry;
				await clearExpired(nested, expiredForJob(id, end, floor));
				return heads;
			});
		} catch (error) {
			if (error !== retry) throw error;
		}
	}
}

// A URL's clock follows it across positions and roles. Never discard a digest:
// once a slot reaches capacity, bound all untracked deliveries for this job.
function prepare(
	observation: ResultObservation,
	window: Window,
	stored: History,
	keep: Set<string>,
	pair: boolean,
	keys: Keys,
	now: () => number,
) {
	const { job, observedAt, links } = observation;
	const end = lifetime(job, observedAt, { deadline: window.end_at, kind: window.kind });
	const history = historyFields(stored);
	const { admitUntil = Infinity } = history;
	// An overflow only makes future observations ambiguous. The pair decoder
	// already checked that this reply's candidates are distinct.
	const exhausted = history.exhausted === true;
	const rows: Stored[] = [];
	for (const { position, role, url } of links) {
		if (
			!Number.isInteger(position) ||
			position < 1 ||
			position > 100 ||
			(role !== "primary" && role !== "alternate") ||
			!safeUrl(url) ||
			blocked(stored, keys, url, job)
		)
			continue;
		const address = rememberAddress(
			history,
			{ position, role, url },
			end.deadline,
			keys,
			pair ? "pair" : "ordinary",
			exhausted,
		);
		if (!address) continue;
		const { deadline } = address;
		if (address.untracked) window.cutoff = Math.min(window.cutoff ?? Infinity, deadline);
		if (keep.has(slotKey({ position, role }))) continue;
		const kind = deadline < end.deadline ? "expiry" : end.kind;
		const bound = retained({ deadline, kind }, Math.min(admitUntil, window.cutoff ?? Infinity));
		const row = { position, role, observed_at: observedAt, ...bound };
		const fields = linkData(row);
		const ciphertext = row.deadline > now() ? keys.encrypt(fields, url) : null;
		rows.push({ ...row, ciphertext, seal: ciphertext ? keys.sealLink(fields, ciphertext) : null });
	}
	window.history = JSON.stringify(stored);
	return rows;
}

async function excludeRedirects(
	tx: InstallationTransaction,
	installation: Installation,
	job: ImageJob,
	urls: readonly string[],
	closeItem: boolean,
	returnedInput: boolean,
	primary: string | undefined,
) {
	// Save can learn of a redirect after the job row changed. The window
	// authenticates the original task and binding for this denial-only write.
	const window = await readWindow(tx, job.id);
	if (!window) throw Error("Missing redirect history");
	using crypto = resultCrypto(installation);
	const keys = await crypto.forJob(job, window.origin);
	if (!keys || window.seal !== keys.sealHistory(historyData(window))) {
		// Ignore a stale report only if this window belongs to a different task.
		const other = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${job.id}
			AND state='completed' AND task_id IS NOT ${job.task_id}`);
		const current = other && (await crypto.forJob(other, window.origin));
		if (current && window.seal === current.sealHistory(historyData(window))) return;
		throw Error("Unavailable redirect history");
	}
	// A failed report may concern a different URL whose address is no longer
	// available. Persist the whole-job cutoff before sealing this next report.
	// An extension has exactly one item. A primary input redirect disqualifies
	// every alternate for it, including replacements returned on later Refreshes.
	if (closeItem || wanExclusionFailed(installation, job.id)) window.cutoff = 0;
	const history = historyFields(JSON.parse(window.history));
	const redirects = new Set(history.redirects);
	const returned = new Set(history.returned);
	for (const url of urls) {
		const digest = redirectDigest(keys, url, job);
		redirects.add(digest);
		if (returnedInput) returned.add(digest);
	}
	if (redirects.size > 32) throw Error("Full redirect history");
	// Drop any matching ciphertext and change its signed head. Restoring
	// an earlier window alone must not undo the exclusion on Refresh.
	const heads: Heads = JSON.parse(window.heads);
	const rows = await tx.all<Stored>(sql`SELECT * FROM job_result_link
		WHERE job_id=${job.id} AND ciphertext IS NOT NULL`);
	for (const row of rows) {
		if (!row.ciphertext) continue;
		if (window.cutoff !== 0) {
			const url = keys.decrypt(linkData(row), row.ciphertext);
			if (!redirects.has(redirectDigest(keys, url, job))) continue;
		}
		await tx.run(sql`UPDATE job_result_link SET ciphertext=NULL,seal=NULL
			WHERE job_id=${job.id} AND position=${row.position} AND role=${row.role}`);
		heads[slotKey(row)].seal = null;
		delete heads[slotKey(row)].revision;
	}
	window.heads = JSON.stringify(heads);
	window.history = JSON.stringify({
		...history,
		redirects: [...redirects],
		...(returned.size && { returned: [...returned] }),
		...(returnedInput && primary && noteBackup(history, keys, primary, job)),
	});
	await sealWindow(tx, job.id, window, keys);
}

// Save has already stopped before following a redirect into an input. Record the
// whole path, including any intermediate URL a later status read might advertise.
export async function blockWanRedirects(
	installation: Installation,
	job: ImageJob,
	urls: readonly string[],
	role: Slot["role"] = "primary",
	returnedInput = false,
	/** The primary whose backup led there. */
	primary?: string,
): Promise<void> {
	if (!urls.length || !tracksRedirects(job)) return;
	// A disclosure may already be queued on the installation connection.
	const finish = holdWanRedirects(installation, job.id);
	try {
		await persistWanRedirects(
			installation,
			job,
			urls,
			role === "primary" && isExtensionClaim(job),
			returnedInput,
			primary,
		);
	} catch {
		finish(limit(job).deadline);
		throw Error("Could not save result link exclusions.");
	}
	finish();
}

async function persistWanRedirects(
	installation: Installation,
	job: ImageJob,
	urls: readonly string[],
	closeItem: boolean,
	returnedInput: boolean,
	primary: string | undefined,
) {
	await installation.use(async (db) => {
		try {
			await db.transaction(
				(tx) => excludeRedirects(tx, installation, job, urls, closeItem, returnedInput, primary),
				{ behavior: "immediate" },
			);
		} catch {
			// Restoring the original binding must not reopen an observed redirect.
			// The stable job ID can close disclosure even if its proof is damaged.
			await closeWanLinks(db, sql`id=${job.id}`, limit(job).deadline);
			wanCutoffSaved(installation);
		}
	});
}

/**
 * The addresses Save must refuse because they led to an input, from the signed history Jobs reads,
 * by the operation's own comparison. A history that cannot be authenticated gives no answer, so
 * nothing is saved. Neither does a job whose links Jobs closed because an exclusion was lost or
 * could not be stored, even when only this session knows it. That closure is stored now if it can
 * be, so a restart keeps it. Without the installation key it throws, and the try can be repeated.
 *
 * A missing window counts as clean here, because cleanup closes the links of any job whose
 * exclusions it removes. Jobs is stricter: the next status read closes such a job, unless its links
 * expired or its first write is known to have failed. A single row lost or restored outside Siluet
 * is not covered.
 */
export async function redirectExclusions(installation: Installation, job: ResultJob) {
	const none = {
		excludes: () => false,
		returned: () => false,
		recorded: false,
		returnedBackup: () => false,
	};
	if (!checksExclusions(job)) return none;
	const { window, closed } = await installation.use(async (db) => {
		const unstored = wanExclusionFailed(installation, job.id);
		if (unstored)
			await closeWanLinks(db, sql`id=${job.id}`, limit(job).deadline)
				.then(() => wanCutoffSaved(installation))
				.catch(() => {});
		const window = await readWindow(db, job.id);
		const cutoff = await readCutoff(db, job.id);
		// Storing an exclusion can close the job's links after the caller read its row.
		const row = await db.get<{ end: number | null }>(
			sql`SELECT link_expires_at AS end FROM image_job WHERE id=${job.id}`,
		);
		return {
			window,
			closed: unstored || window?.cutoff === 0 || cutoff?.deadline === 0 || row?.end === 0,
		};
	});
	if (closed) return;
	if (!window) return none;
	using crypto = resultCrypto(installation);
	const keys = await crypto.forJob(job, window.origin);
	if (!keys) throw Error("Installation key unavailable.");
	if (window.seal !== keys.sealHistory(historyData(window))) return;
	const history = historyFields(JSON.parse(window.history));
	return {
		excludes: (url: string) => !!blocked(history, keys, url, job),
		returned: (url: string) => !!history.returned?.includes(redirectDigest(keys, url, job)),
		recorded: !!history.redirects?.length,
		returnedBackup: (primary: string) =>
			!!history.returnedWith?.includes(redirectDigest(keys, primary, job)),
	};
}

async function closeWanLinks(db: Pick<Reader, "get">, current: SQL, end: number) {
	try {
		const saved =
			await db.get(sql`INSERT INTO job_result_cutoff(job_id,deadline,end_at,covers_first)
		SELECT id,0,${end},0 FROM image_job WHERE ${current}
		ON CONFLICT(job_id) DO UPDATE SET deadline=0,end_at=MIN(end_at,excluded.end_at) RETURNING job_id`);
		if (!saved) throw Error("Redirect cutoff not saved");
	} catch {
		await closeJobLinks(db, current);
	}
}

// An existing job can still be updated when no new row fits.
async function closeJobLinks(db: Pick<Reader, "get">, current: SQL) {
	const saved = await db.get(
		sql`UPDATE image_job SET link_expires_at=0 WHERE ${current} RETURNING id`,
	);
	if (!saved) throw Error("Link cutoff not saved");
}

export function resultLinkStore(
	installation: Installation,
	now: () => number = Date.now,
	offlinePair?: () => boolean,
) {
	function drainExclusions(db: Reader) {
		return sweepWanDisclosures(installation, async (id, end) => {
			const current = sql`id=${id} AND state='completed'`;
			// A job that is gone has no links left to close.
			if (await db.get(sql`SELECT 1 FROM image_job WHERE ${current}`))
				await closeWanLinks(db, current, end);
		});
	}

	/**
	 * Cleanup is about to remove these histories. Close for good the links of each job whose record
	 * holds an exclusion, stands in for one or is damaged, and keep none of its addresses. Any other
	 * job can still be saved from a renewed link. Returns the jobs whose record must stay: `refused`
	 * could not be closed yet, and `unread` cannot be judged without the installation key.
	 */
	async function keepExclusions(tx: InstallationTransaction, ending: SQL) {
		const refused: string[] = [];
		const unread: string[] = [];
		// What names the operation and seals its history. A closed job needs nothing more.
		const jobs = await tx.all<ImageJob>(sql`SELECT id,provider,revision,operation,model,business_id,
			task_id,binding,contract,video_terms,save_outcome,created_at,submission_recorded_at
			FROM image_job WHERE id IN (${ending}) AND link_expires_at IS NOT 0`);
		using crypto = resultCrypto(installation);
		for (const job of jobs) {
			if (!checksExclusions(job) || sharedClosed(job)) continue;
			const window = await readWindow(tx, job.id);
			const cutoff = await readCutoff(tx, job.id);
			let excluded = window?.cutoff === 0 || cutoff?.deadline === 0;
			if (window && !excluded) {
				const keys = await crypto.forJob(job, window.origin);
				excluded =
					recordsRedirects(window.history) ||
					(!!keys && window.seal !== keys.sealHistory(historyData(window)));
				if (!excluded && !keys) unread.push(job.id);
			}
			if (!excluded) continue;
			// One refused row must not keep its siblings from being cleaned.
			await tx
				.transaction((nested) => closeJobLinks(nested, sql`id=${job.id}`))
				.catch(() => refused.push(job.id));
		}
		return { refused, unread };
	}

	/** Call only for an authorized completed observation inside recordStatus's immediate transaction. */
	async function record(tx: InstallationTransaction, observation: ResultObservation) {
		const { job } = observation;
		if (sharedClosed(job)) return;
		await writeResult(tx, observation, false, now);
	}

	async function writeResult(
		tx: InstallationTransaction,
		observation: ResultObservation,
		pair: boolean,
		clock: () => number,
	) {
		const { job, observedAt, firstCompletion, origin } = observation;
		const extension = isExtensionClaim(job);
		const distinct = extension
			? await authorizedExtensionOutput(tx, job, "links", extensionEnabled(installation))
			: undefined;
		if (extension && !distinct) return;
		if (!(await authorized(tx, job, origin, pair))) return;
		const prior = await readWindow(tx, job.id);
		if (prior && prior.origin !== origin) return;
		let delivery = observation;
		if (distinct && observation.links.length) {
			const links = distinctLinks(observation.links, distinct);
			// Never shorten the existing window for a rejected result. An initial
			// rejection still establishes a signed, empty history.
			if (!links.length && !firstCompletion) return;
			delivery = { ...observation, links };
		}
		const failed = await readCutoff(tx, job.id);
		const end = limit(job, prior, failed, observation.expiresAt);
		// A pair Refresh must pass position history and retained-role checks
		// before even a failed write may shorten the prior window.
		if (pair && firstCompletion && prior) return;
		const pairRefresh = pair && !firstCompletion;
		let admitted = !pairRefresh;
		// A pair window or its failure cutoff independently bounds disclosure.
		// Once swept, a missing pair history can never be recreated by Refresh.
		const keepExpiry = async () => {
			try {
				await retainExpiry(tx, job.id, end);
			} catch (error) {
				if (!pair) throw error;
			}
		};
		if (admitted) await keepExpiry();
		const at = clock();
		if (end.deadline <= at && !prior) return;
		using crypto = resultCrypto(installation);
		const keys = await crypto.forJob(job, origin).catch(() => null);
		const signed = keys && prior && prior.seal === keys.sealHistory(historyData(prior));
		// A damaged redirect history might have contained an exclusion. Only exact
		// legacy text claims had no media and keep the ordinary submission bound.
		const fallback =
			extension || isSharedOriginal(job.id) || videoInputGuard(job, undefined)
				? 0
				: lifetime(job, job.submission_recorded_at ?? job.created_at, end).deadline;
		// Even a failed first write may have seen both addresses. A cutoff
		// cannot establish their positions. Never rebuild a pair window from
		// a later response or displace surviving authenticated siblings.
		if (pair && ((!prior && !firstCompletion) || (!signed && (failed || (prior && keys))))) return;
		const window: Window = {
			origin,
			end_at: end.deadline,
			kind: end.kind,
			// Once storage recovers, carry a failed runtime exclusion across restart.
			cutoff: wanExclusionFailed(installation, job.id) ? 0 : (prior?.cutoff ?? null),
			history: "[]",
			heads: "{}",
			gaps: "[]",
			seal: null,
		};
		if (failed) window.cutoff = Math.min(failed.deadline, window.cutoff ?? Infinity);
		// After a restart a missing history is ambiguous. Only a first completion
		// or a bound recorded on that first completion accounts for an absent window.
		if (prior ? keys && !signed : !firstCompletion && !failed?.covers_first) {
			window.cutoff = Math.min(fallback, window.cutoff ?? Infinity);
		}
		if (keys) {
			try {
				const priorHistory: History = signed
					? JSON.parse(prior.history)
					: pair
						? { entries: [], firstObservedAt: observedAt }
						: [];
				const primary =
					observation.returnedBackup && observation.links.find((link) => link.role === "primary");
				const noted: History =
					primary && safeUrl(primary.url)
						? {
								...historyFields(priorHistory),
								...noteBackup(historyFields(priorHistory), keys, primary.url, job),
							}
						: priorHistory;
				const heads: Heads = signed ? JSON.parse(prior.heads) : {};
				if (
					pair &&
					(Array.isArray(priorHistory) ||
						priorHistory.firstObservedAt === undefined ||
						!valid(priorHistory.firstObservedAt) ||
						priorHistory.firstObservedAt > observedAt ||
						!(await headsMatch(tx, job.id, heads)))
				)
					return;
				// An empty read reuses the signed heads unchanged. Check every slot
				// before using this history to grant a delivery its own clock.
				const { history, keep } =
					signed && !pair && observation.links.length
						? await checkAdmissions(tx, job.id, heads, noted, fallback, keys)
						: { history: noted, keep: new Set<string>() };
				// Retain the reason for each gap across partial Refreshes. Only an
				// identified file can replace it. A bad read never suppresses a live link.
				const priorGaps: Gap[] = signed ? JSON.parse(prior.gaps) : [];
				const gaps = new Map(priorGaps.map((gap) => [slotKey(gap), gap]));
				for (const { position, role, state } of observation.gaps ?? []) {
					const slot = slotKey({ position, role });
					if (pair && state === "missing" && gaps.has(slot)) continue;
					gaps.set(slot, { position, role, state });
				}
				const guard =
					!pair && !extension && observation.links.length && (await redirectGuard(tx, job));
				if (guard)
					delivery = {
						...observation,
						links: distinctLinks(observation.links, guard.distinctOutput),
					};
				// A failed write may have seen an unrecorded address. Keep the
				// known positions so their deadlines can still be shortened.
				if (pair && failed) historyFields(history).exhausted = true;
				const exhausted = historyFields(history).exhausted;
				const rows = prepare(delivery, window, history, keep, pair, keys, clock);
				const dropAlternates: number[] = [];
				// The decoder compares the current response. A partial response
				// can also collide with the opposite role retained from an earlier read.
				if (pair && signed) {
					// A temporary disclosure hold can hide a retained primary. Do not
					// treat that as evidence that its alternate is distinct.
					if (wanDisclosureHeld(installation, job.id)) return;
					for (const row of [...rows]) {
						const primary = row.role === "primary";
						if (primary && !row.ciphertext) continue;
						const role = primary ? "alternate" : "primary";
						const position = row.position;
						if (rows.some((r) => r.position === position && r.role === role)) continue;
						const [other] = await read(tx, crypto, job.id, { position, role }, undefined, clock);
						if (wanDisclosureHeld(installation, job.id)) return;
						const candidate = delivery.links.find((link) => slotKey(link) === slotKey(row));
						if (
							!other?.url ||
							!candidate ||
							redirectDigest(keys, other.url) !== redirectDigest(keys, candidate.url)
						)
							continue;
						if (primary) dropAlternates.push(position);
						else rows.splice(rows.indexOf(row), 1);
					}
					if (pairRefresh && !rows.length) {
						// Remember overflow even when nothing was admitted. Keep all
						// prior heads, deadlines and gaps, including the address clocks.
						if (!exhausted && historyFields(history).exhausted) {
							const full = { ...JSON.parse(prior.history), exhausted: true };
							await tx.transaction((nested) =>
								sealWindow(nested, job.id, { ...prior, history: JSON.stringify(full) }, keys),
							);
						}
						return;
					}
					admitted = true;
				}
				for (const row of rows) {
					gaps.delete(slotKey(row));
					if ((!pair && !extension && !guard) || !row.ciphertext) continue;
					// Refresh still advances the observation clock and uses a fresh nonce.
					// Keep the signed disclosure revision only for an identical live link.
					row.revision = revisionOf(row.ciphertext);
					if (!signed || !heads[slotKey(row)]?.seal) continue;
					const [previous] = await read(tx, crypto, job.id, row, undefined, clock);
					if (
						previous?.url &&
						previous.metadata.deadline === row.deadline &&
						previous.metadata.kind === row.kind &&
						previous.url === keys.decrypt(linkData(row), row.ciphertext)
					)
						row.revision = previous.metadata.revision;
				}
				window.gaps = JSON.stringify([...gaps.values()]);
				const saved = await writeBatch(
					tx,
					job.id,
					window,
					heads,
					rows,
					keys,
					!prior,
					Boolean(failed),
					pair,
					dropAlternates,
					clock,
				);
				// Revoke while the write still owns the connection, before any new
				// disclosure can read the replacement. A rollback just closes the view.
				if (
					!signed ||
					prior.end_at !== window.end_at ||
					prior.cutoff !== window.cutoff ||
					prior.kind !== window.kind
				) {
					revokeWanDisclosures(installation, job.id);
				} else {
					revokeWanDisclosures(installation, job.id, (slot) => {
						const key = slotKey(slot);
						const before = heads[key];
						const after = saved[key];
						return (before?.revision ?? before?.seal) !== (after?.revision ?? after?.seal);
					});
				}
				// ToAPIs pair links share the task window. A replacement within
				// that window needs no new cleanup timer.
				return !prior || prior.end_at !== window.end_at || prior.cutoff !== window.cutoff;
			} catch (error) {
				if (error instanceof PairObservationCancelled) {
					admitted = false;
					throw error;
				}
				// The savepoint preserves any earlier ciphertext and the outer status write.
			} finally {
				if (pairRefresh && admitted) await keepExpiry();
			}
		}
		revokeWanDisclosures(installation, job.id);
		const failureEnd = admitted ? end : limit(job, prior, failed);
		const cutoff = Math.min(
			window.cutoff ?? Infinity,
			lifetime(job, observedAt, failureEnd).deadline,
		);
		try {
			const saved =
				await tx.get(sql`INSERT INTO job_result_cutoff(job_id,deadline,end_at,covers_first)
			VALUES (${job.id},${cutoff},${failureEnd.deadline},${firstCompletion ? 1 : 0})
			ON CONFLICT(job_id) DO UPDATE SET deadline=MIN(deadline,excluded.deadline),
			end_at=MIN(end_at,excluded.end_at) RETURNING job_id`);
			if (pair && !saved) throw Error("Pair cutoff not saved");
		} catch (error) {
			if (!pair) throw error;
			try {
				await closeJobLinks(tx, sql`id=${job.id}`);
				return true;
			} catch (failure) {
				// Without a first window, completion itself prevents Refresh
				// from admitting links. A retained window needs a durable cutoff.
				if (prior || !firstCompletion) throw failure;
				return;
			}
		}
		if (prior) {
			try {
				await tx.transaction((nested) =>
					clearExpired(nested, expiredForJob(job.id, cutoff, clock())),
				);
			} catch (error) {
				if (error instanceof PairObservationCancelled) throw error;
				// No new ciphertext survived. Preserve the cutoff and let sweep retry cleanup.
			}
		}
		return !failed || cutoff < failed.deadline || failureEnd.deadline < failed.end_at;
	}

	async function read(
		db: Reader,
		crypto: ReturnType<typeof resultCrypto>,
		id: string,
		slot?: Slot,
		gaps?: ResultMetadata[],
		clock = now,
	) {
		const job = await db.get<ResultJob & { pair_storage: number }>(
			sql`SELECT *, ${pairStoragePresent} AS pair_storage FROM image_job WHERE id=${id} AND state='completed'`,
		);
		if (!job?.task_id) return [];
		const pair = sharedClosed(job);
		if (pair ? !(await permitsPair(db, job, offlinePair)) : job.pair_storage) return [];
		const extension = isExtensionClaim(job);
		const extensionOutput = extension
			? await authorizedExtensionOutput(db, job, "disclose", extensionEnabled(installation))
			: undefined;
		if (extension && !extensionOutput) return [];
		const window = await readWindow(db, id);
		if (pair && window && window.origin !== toapisOrigin) return [];
		const failed = window ? await readCutoff(db, id) : undefined;
		const end = limit(job, window, failed);
		// Once the whole window closes, report one expiry for the job even
		// after cleanup has removed the individual positions.
		const openedAt = clock();
		if (pair && !valid(openedAt)) return [];
		if (end.deadline <= openedAt) {
			gaps?.push({ position: 1, role: "primary", state: "expired", windowClosed: true, ...end });
			return [];
		}
		if (!window) return [];
		const filter = slot ? sql`AND position=${slot.position} AND role=${slot.role}` : sql``;
		const rows = await db.all<Stored>(sql`SELECT * FROM job_result_link WHERE job_id=${id}
			${filter} ORDER BY position,role`);
		const keys = await crypto.forJob(job, window.origin).catch(() => null);
		// The link store has its own encryption key. Recheck the input binding even
		// when a link was admitted before a change to the Review signer.
		const key = videoKey(job);
		const redirects = pair
			? undefined
			: extensionOutput
				? { distinctOutput: extensionOutput }
				: await redirectGuard(db, job);
		const guarded = !pair && (!!redirects || requiresInputProof(key));
		const input = guarded && !redirects ? contractRecovery(job.contract)?.frameInput : undefined;
		const distinct =
			input && input.key.model === job.model && input.key.operation === job.operation
				? distinctFrameOutput(
						await availableReviewSignerIn(db),
						id,
						input.key,
						input.proof,
						input.references,
					)
				: redirects?.distinctOutput;
		const intact = keys && window.seal === keys.sealHistory(historyData(window));
		const heads: Heads = intact ? JSON.parse(window.heads) : {};
		const history: History = intact && (redirects || pair) ? JSON.parse(window.history) : [];
		// The requested slot can predate a sibling. Keep the clock sample
		// that validated every signed head through the final disclosure check.
		let pairAt = pair ? openedAt : undefined;
		if (pair && intact) {
			const at = clock();
			if (
				Array.isArray(history) ||
				history.firstObservedAt === undefined ||
				!valid(history.firstObservedAt) ||
				history.firstObservedAt > at ||
				!offlinePair?.() ||
				at < openedAt ||
				!valid(at) ||
				Object.values(heads).some((head) => head.observed_at > at)
			)
				return [];
			pairAt = at;
		}
		const cutoff = Math.min(window.cutoff ?? Infinity, failed?.deadline ?? Infinity);
		if (gaps && intact) {
			const present = new Set(rows.map(slotKey));
			for (const gap of JSON.parse(window.gaps) as Gap[]) {
				if (!present.has(slotKey(gap))) gaps.push({ ...gap, ...end });
			}
		}
		return rows.map((row) => {
			const { position, role, ciphertext } = row;
			const bounded = lifetime(job, row.observed_at, end);
			const { deadline, kind } = retained(bounded.deadline < row.deadline ? bounded : row, cutoff);
			const metadata: ResultMetadata = { position, role, deadline, kind, state: "unavailable" };
			if (valid(deadline) && deadline <= (pairAt ?? clock())) metadata.state = "expired";
			else if (
				valid(deadline) &&
				!wanDisclosureHeld(installation, id) &&
				(!guarded || distinct) &&
				intact &&
				ciphertext &&
				heads[slotKey(row)]?.seal === row.seal &&
				keys.sealLink(linkData(row), ciphertext) === row.seal
			) {
				// Only explicit disclosure and redirect checks need the plaintext.
				let url: string | undefined;
				if (slot || redirects || pair) {
					try {
						url = keys.decrypt(linkData(row), ciphertext);
						if (!safeUrl(url) || (distinct && !distinct(url)) || blocked(history, keys, url, job))
							return { metadata };
					} catch {
						return { metadata };
					}
				}
				metadata.state = "available";
				// Expose neither the seal nor a stable URL digest.
				metadata.revision = heads[slotKey(row)].revision ?? revisionOf(ciphertext);
				return {
					metadata,
					url: slot ? url : undefined,
					redirects: pair || !!redirects,
					pairAt,
				};
			}
			return { metadata };
		});
	}

	return {
		record,
		recordPair: pairRecorder(offlinePair, now, writeResult),
		async metadata(db: Reader, ids: readonly string[]) {
			using crypto = resultCrypto(installation);
			const byId = new Map<string, ResultMetadata[]>();
			for (const id of ids) {
				const gaps: ResultMetadata[] = [];
				const files = (await read(db, crypto, id, undefined, gaps)).map((item) => item.metadata);
				byId.set(
					id,
					files.concat(gaps).sort((a, b) => a.position - b.position),
				);
			}
			return byId;
		},
		/** The caller authenticates the owner in this transaction before disclosure. */
		async disclose(tx: InstallationTransaction, id: string, slot: Slot) {
			using crypto = resultCrypto(installation);
			const item = (await read(tx, crypto, id, slot))[0];
			const at = item?.url ? now() : 0;
			return item?.url &&
				item.metadata.state === "available" &&
				(item.pairAt === undefined || (valid(at) && at >= item.pairAt && offlinePair?.())) &&
				at < item.metadata.deadline &&
				!wanDisclosureHeld(installation, id)
				? {
						...item.metadata,
						url: item.url,
						...(item.redirects && { watch: true as const }),
						...(item.pairAt !== undefined && { pairAt: at }),
					}
				: null;
		},
		async drainWanExclusions() {
			if (!hasFailedWanExclusions(installation)) return;
			await installation.use(drainExclusions);
			if (hasFailedWanExclusions(installation))
				throw Error("Could not save result link exclusions.");
		},
		/** Returns the jobs whose history waits for the installation key, however long that takes. */
		sweep() {
			return installation.use(async (db) => {
				// Commit exclusions independently, even if ordinary cleanup fails.
				if (hasFailedWanExclusions(installation)) await drainExclusions(db);
				return db.transaction(
					async (tx) => {
						const at = now();
						const closed = sql`SELECT job_id FROM job_result_window WHERE end_at<=${at}
							UNION SELECT job_id FROM job_result_cutoff WHERE end_at<=${at}`;
						const { refused, unread } = await keepExclusions(tx, closed);
						const cleaned = sql`job_id NOT IN
							(SELECT value FROM json_each(${JSON.stringify([...refused, ...unread])}))`;
						await tx.run(sql`DELETE FROM job_result_link WHERE job_id IN (${closed})`);
						await tx.run(
							sql`DELETE FROM job_result_window WHERE job_id IN (${closed}) AND ${cleaned}`,
						);
						await tx.run(sql`DELETE FROM job_result_cutoff WHERE end_at<=${at} AND ${cleaned}`);
						await clearExpired(
							tx,
							sql`(deadline<=${at} OR job_id IN
							(SELECT job_id FROM job_result_window WHERE cutoff<=${at}
							 UNION SELECT job_id FROM job_result_cutoff WHERE deadline<=${at})
							 OR EXISTS (SELECT 1 FROM image_job j
								 WHERE j.id=job_result_link.job_id AND j.link_expires_at<=${at}))`,
						);
						return unread;
					},
					{ behavior: "immediate" },
				);
			});
		},
	};
}
