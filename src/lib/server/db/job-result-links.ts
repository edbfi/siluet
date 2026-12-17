import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { layerOperation } from "../../shared/gallery/positioned-layers";
import { parseReferenceUrl } from "../../shared/image-studio/references";
import { isGeminiOmniFrame } from "../../shared/media-catalog/gemini-omni";
import { isGrokMedia } from "../../shared/media-catalog/toapis-grok-frames";
import {
	legacyToapisOrigin,
	type ToapisOrigin,
	toapisOrigin,
} from "../../shared/providers/toapis-origin";
import { originalLinkLifetimeMs } from "../services/jobs/result-window";
import { contractRecovery } from "../services/queue/contract";
import { distinctFrameOutput } from "../services/queue/contracts/frame-input";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { type ResultKeys as Keys, resultCrypto } from "./job-result-crypto";
import { availableReviewSignerIn } from "./review-signature";
import { statusCycle } from "./status-cycle";
import { toapisCredentialPrefix } from "./toapis-credential";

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
type Head = Limit & { observed_at: number; seal: string | null };
type Heads = Record<string, Head>;
type Failure = { deadline: number; end_at: number; covers_first: number };
type Stored = Slot & Head & { ciphertext: string | null };
export type ResultMetadata = Slot &
	Limit & {
		windowClosed?: true;
		revision?: string;
		state: "available" | "expired" | "unavailable" | Gap["state"];
	};
type Entry = [position: number, role: Slot["role"], digest: string, deadline: number];
// An inconsistent but signed window limits later admissions even after an
// upsert reconciles its heads. Existing authenticated deliveries keep their clocks.
type History = Entry[] | { entries: Entry[]; admitUntil: number };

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
	const start = job.submission_recorded_at ?? job.created_at;
	const cap = start + statusCycle.endMs[job.provider];
	// Layer status synthesizes expires_at for Save from the first delivery.
	// Jobs clocks each URL separately, including on a link-only read.
	const layerSave = job.provider === "poyo" && job.operation === layerOperation;
	// A failed write also records the local cap. Only a shorter result window proves expiry.
	const expiry = Math.min(
		layerSave ? Infinity : (job.expires_at ?? Infinity),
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
	if (Array.isArray(history) && (await headsMatch(db, id, heads))) return { history, keep };

	const entries = Array.isArray(history) ? history : history.entries;
	const admitUntil = Array.isArray(history) ? fallback : Math.min(history.admitUntil, fallback);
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
	return { history: { entries, admitUntil }, keep };
}

async function authorized(tx: InstallationTransaction, job: ImageJob, origin: Origin) {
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
		AND state='completed' AND expires_at IS ${job.expires_at}
		AND created_at=${job.created_at} AND submission_recorded_at IS ${job.submission_recorded_at}
		AND EXISTS (SELECT 1 FROM provider_credential WHERE provider=${job.provider}
		AND revision=${job.revision} AND ciphertext IS NOT NULL AND ${credential})`),
	);
}

async function writeWindow(tx: InstallationTransaction, id: string, w: Window) {
	await tx.run(sql`INSERT INTO job_result_window(job_id,origin,end_at,kind,cutoff,history,heads,gaps,seal)
		VALUES (${id},${w.origin},${w.end_at},${w.kind},${w.cutoff},${w.history},${w.heads},${w.gaps},${w.seal})
		ON CONFLICT(job_id) DO UPDATE SET end_at=excluded.end_at,kind=excluded.kind,
		cutoff=excluded.cutoff,history=excluded.history,heads=excluded.heads,gaps=excluded.gaps,seal=excluded.seal`);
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
	now: () => number,
) {
	const retry = new Error("Result link expired during write");
	const end = Math.min(window.end_at, window.cutoff ?? Infinity);
	let floor = 0;
	for (;;) {
		try {
			await tx.transaction(async (nested) => {
				const heads = { ...priorHeads };
				if (create) await writeWindow(nested, id, window);
				let earliest = Infinity;
				for (const row of rows) {
					const written = await writeLink(nested, id, row, Math.max(floor, now()));
					if (!written) continue;
					const { observed_at, deadline, kind } = row;
					heads[slotKey(row)] = { observed_at, deadline, kind, seal: written.seal };
					if (written.seal && priorHeads[slotKey(row)]?.deadline > deadline)
						earliest = Math.min(earliest, deadline);
				}
				window.heads = JSON.stringify(heads);
				window.seal = keys.sealHistory(historyData(window));
				await writeWindow(nested, id, window);
				if (failed) await nested.run(sql`DELETE FROM job_result_cutoff WHERE job_id=${id}`);
				floor = Math.max(floor, now());
				if (earliest <= floor && floor < end) throw retry;
				await clearExpired(nested, expiredForJob(id, end, floor));
			});
			return;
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
	keys: Keys,
	now: () => number,
) {
	const { job, observedAt, links } = observation;
	const end = lifetime(job, observedAt, { deadline: window.end_at, kind: window.kind });
	const history = Array.isArray(stored) ? stored : stored.entries;
	const admitUntil = Array.isArray(stored) ? Infinity : stored.admitUntil;
	const rows: Stored[] = [];
	for (const { position, role, url } of links) {
		if (
			!Number.isInteger(position) ||
			position < 1 ||
			position > 100 ||
			(role !== "primary" && role !== "alternate") ||
			!safeUrl(url)
		)
			continue;
		const digest = keys.digest(url);
		const known = history.filter((entry) => entry[2] === digest);
		// Track the link's own clock separately from a conservative local cutoff.
		const deadline = Math.min(end.deadline, ...known.map((entry) => entry[3]));
		for (const entry of known) entry[3] = deadline;
		if (!known.some((entry) => entry[0] === position && entry[1] === role)) {
			const count = history.filter((entry) => entry[0] === position && entry[1] === role).length;
			if (count < 32) history.push([position, role, digest, deadline]);
			else if (!known.length) window.cutoff = Math.min(window.cutoff ?? Infinity, deadline);
		}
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

export function resultLinkStore(installation: Installation, now: () => number = Date.now) {
	/** Call only for an authorized completed observation inside recordStatus's immediate transaction. */
	async function record(tx: InstallationTransaction, observation: ResultObservation) {
		const { job, observedAt, firstCompletion, origin } = observation;
		if (!(await authorized(tx, job, origin))) return;
		const prior = await readWindow(tx, job.id);
		if (prior && prior.origin !== origin) return;
		const failed = await readCutoff(tx, job.id);
		const end = limit(job, prior, failed, observation.expiresAt);
		// Retain only the earliest provider expiry in ordinary job history. Once
		// the encrypted window is swept a later read must not reopen it.
		if (end.kind === "expiry") {
			await tx.run(sql`UPDATE image_job SET link_expires_at=${end.deadline}
				WHERE id=${job.id} AND (link_expires_at IS NULL OR link_expires_at>${end.deadline})`);
		}
		const at = now();
		if (end.deadline <= at && !prior) return;
		using crypto = resultCrypto(installation);
		const keys = await crypto.forJob(job, origin).catch(() => null);
		const signed = keys && prior && prior.seal === keys.sealHistory(historyData(prior));
		const fallback = lifetime(job, job.submission_recorded_at ?? job.created_at, end).deadline;
		const window: Window = {
			origin,
			end_at: end.deadline,
			kind: end.kind,
			cutoff: prior?.cutoff ?? null,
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
				const priorHistory: History = signed ? JSON.parse(prior.history) : [];
				const heads: Heads = signed ? JSON.parse(prior.heads) : {};
				// An empty read reuses the signed heads unchanged. Check every slot
				// before using this history to grant a delivery its own clock.
				const { history, keep } =
					signed && observation.links.length
						? await checkAdmissions(tx, job.id, heads, priorHistory, fallback, keys)
						: { history: priorHistory, keep: new Set<string>() };
				// Retain the reason for each gap across partial Refreshes. Only an
				// identified file can replace it. A bad read never suppresses a live link.
				const priorGaps: Gap[] = signed ? JSON.parse(prior.gaps) : [];
				const gaps = new Map(priorGaps.map((gap) => [slotKey(gap), gap]));
				for (const { position, role, state } of observation.gaps ?? []) {
					gaps.set(slotKey({ position, role }), { position, role, state });
				}
				const rows = prepare(observation, window, history, keep, keys, now);
				for (const row of rows) gaps.delete(slotKey(row));
				window.gaps = JSON.stringify([...gaps.values()]);
				await writeBatch(tx, job.id, window, heads, rows, keys, !prior, Boolean(failed), now);
				return;
			} catch {
				// The savepoint preserves any earlier ciphertext and the outer status write.
			}
		}
		const cutoff = Math.min(window.cutoff ?? Infinity, lifetime(job, observedAt, end).deadline);
		await tx.run(sql`INSERT INTO job_result_cutoff(job_id,deadline,end_at,covers_first)
			VALUES (${job.id},${cutoff},${end.deadline},${firstCompletion ? 1 : 0})
			ON CONFLICT(job_id) DO UPDATE SET deadline=MIN(deadline,excluded.deadline),
			end_at=MIN(end_at,excluded.end_at)`);
		if (prior) {
			try {
				await tx.transaction((nested) =>
					clearExpired(nested, expiredForJob(job.id, cutoff, now())),
				);
			} catch {
				// No new ciphertext survived. Preserve the cutoff and let sweep retry cleanup.
			}
		}
	}

	async function read(
		db: Reader,
		crypto: ReturnType<typeof resultCrypto>,
		id: string,
		slot?: Slot,
		gaps?: ResultMetadata[],
	) {
		const job = await db.get<ResultJob>(
			sql`SELECT * FROM image_job WHERE id=${id} AND state='completed'`,
		);
		if (!job?.task_id) return [];
		const window = await readWindow(db, id);
		const failed = window ? await readCutoff(db, id) : undefined;
		const end = limit(job, window, failed);
		// Once the whole window closes, report one expiry for the job even
		// after cleanup has removed the individual positions.
		if (end.deadline <= now()) {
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
		const key = {
			provider: job.provider,
			model: job.model,
			operation: job.operation,
			route: "POST /v1/videos/generations",
		};
		const guarded = isGeminiOmniFrame(key) || isGrokMedia(key);
		const input = guarded ? contractRecovery(job.contract)?.frameInput : undefined;
		const distinct =
			input && input.key.model === job.model && input.key.operation === job.operation
				? distinctFrameOutput(
						await availableReviewSignerIn(db),
						id,
						input.key,
						input.proof,
						input.references,
					)
				: undefined;
		const intact = keys && window.seal === keys.sealHistory(historyData(window));
		const heads: Heads = intact ? JSON.parse(window.heads) : {};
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
			if (valid(deadline) && deadline <= now()) metadata.state = "expired";
			else if (
				valid(deadline) &&
				(!guarded || distinct) &&
				intact &&
				ciphertext &&
				heads[slotKey(row)]?.seal === row.seal &&
				keys.sealLink(linkData(row), ciphertext) === row.seal
			) {
				metadata.state = "available";
				// Randomized per write. Expose neither the seal nor a stable URL digest.
				metadata.revision = createHash("sha256").update(ciphertext).digest("hex").slice(0, 32);
			}
			return { metadata, keys, row, distinct };
		});
	}

	return {
		record,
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
			if (item?.metadata.state !== "available" || !item.keys || !item.row.ciphertext) return null;
			try {
				const url = item.keys.decrypt(linkData(item.row), item.row.ciphertext);
				return safeUrl(url) &&
					(!item.distinct || item.distinct(url)) &&
					now() < item.metadata.deadline
					? { ...item.metadata, url }
					: null;
			} catch {
				return null;
			}
		},
		sweep() {
			return installation.use((db) =>
				db.transaction(
					async (tx) => {
						const at = now();
						const closed = sql`SELECT job_id FROM job_result_window WHERE end_at<=${at}
							UNION SELECT job_id FROM job_result_cutoff WHERE end_at<=${at}`;
						await tx.run(sql`DELETE FROM job_result_link WHERE job_id IN (${closed})`);
						await tx.run(sql`DELETE FROM job_result_window WHERE job_id IN (${closed})`);
						await tx.run(sql`DELETE FROM job_result_cutoff WHERE end_at<=${at}`);
						await clearExpired(
							tx,
							sql`(deadline<=${at} OR job_id IN
							(SELECT job_id FROM job_result_window WHERE cutoff<=${at}
							 UNION SELECT job_id FROM job_result_cutoff WHERE deadline<=${at}))`,
						);
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
