import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type {
	Activity,
	ActivityItem,
	JobDetail,
	JobSummary,
	OpenJob,
	Page,
} from "../../core/contract";
import { isUnsent, type JobState, jobStates } from "../../core/job";
import { isSecureLink } from "../../core/link";
import { promptLine } from "../../core/prompt-line";
import { filesOf } from "../gallery";
import type { Connection, Storage } from "../storage/storage";
import { actionsFor, cancelled } from "./actions";
import { attachmentsOf } from "./attachments";
import type { KeyRefusals } from "./key-refusals";
import { catalogVersion, unreliablePrices } from "./price-check";
import type { Requests } from "./requests";
import { openLinks } from "./result-links";
import { type Job, list as listOf, readJob, readJobs } from "./table";
import { lastSubmitMs, minute } from "./timing";
import type { Uploads } from "./uploads";

const pageSize = 40;
const activitySize = 20;
/** How long Activity shows a job that ended badly. */
const recentMs = 10 * minute;
/** Jobs that need the owner come first, then those that ended badly, then those under way. */
const urgency: JobState[] = ["needs-input", "uncertain", "not-saved", "failed", "not-sent"];

const ended: JobState[] = ["done", "continued", "failed", "not-sent"];
const open = jobStates.filter((state) => !ended.includes(state));

function rank({ state, paused }: Job) {
	if (paused) return 0;
	const at = urgency.indexOf(state);
	return at < 0 ? urgency.length : at;
}
/** Jobs under way or in need of the owner, and those that `also` adds, most urgent first. */
async function readOpen(db: Connection, also = sql`0`) {
	const rows = await readJobs(
		db,
		sql`state IN (${listOf(open)}) OR (${also}) ORDER BY created_at, position`,
	);
	return rows.filter(({ claimedBy }) => !claimedBy).sort((a, b) => rank(a) - rank(b));
}

/** What pages show of jobs. Nothing here changes one. */
export function createViews({
	storage,
	nameOf,
	catalogBuiltAt,
	requests,
	refusals,
	uploads,
	now,
}: {
	storage: Storage;
	nameOf: (provider: string) => string;
	catalogBuiltAt: () => string;
	requests: Requests;
	refusals: KeyRefusals;
	uploads: Uploads;
	now: () => number;
}) {
	// With a key, since a short message could be guessed from a plain hash.
	const detailsKey = randomBytes(32);
	const digest = (shown: unknown) =>
		createHmac("sha256", detailsKey).update(JSON.stringify(shown)).digest("base64url");

	/** The results whose links still work. */
	const stillOpen = () => sql`state<>'gone' AND (expires_at IS NULL OR expires_at>${now()})`;

	/** What pages show of these jobs, read together. */
	async function summarize(db: Connection, jobs: Job[]): Promise<JobSummary[]> {
		if (!jobs.length) return [];
		const ids = jobs.map(({ id }) => id);
		const files = await filesOf(db, ids);
		const rows = await db.all<{ job: string; saveBy: number | null; links: string }>(
			sql`SELECT job, min(iif(state='pending', expires_at, NULL)) AS saveBy,
				group_concat(sealed) AS links FROM result
				WHERE ${stillOpen()} AND job IN (${listOf(ids)}) GROUP BY job`,
		);
		const results = new Map(rows.map((row) => [row.job, row]));
		const transfers = await readTransfers(db, jobs);
		return (await requests.withMessages(db, jobs)).map((job) => {
			const upload = transfers.get(job.id);
			const { saveBy, links } = results.get(job.id) ?? {};
			const message = [job.message, job.notice].filter(Boolean).join(" ");
			const shown = {
				job: job.id,
				title: job.title,
				provider: nameOf(job.provider),
				state: job.state,
				...(job.paused ? { paused: true as const } : {}),
				model: { provider: job.provider, operation: job.operation, id: job.model },
				output: job.output,
				createdAt: job.createdAt,
				batch: { id: job.send, position: job.position, jobs: job.batchJobs },
				...(job.task ? { task: job.task } : {}),
				files: files.get(job.id) ?? [],
				...(saveBy ? { saveBy } : {}),
				estimate: job.estimate,
				...(job.continues ? { continues: true as const } : {}),
				...(job.charge ? { charge: job.charge } : {}),
				...(message ? { message } : {}),
				actions: actionsFor(job, now()),
			};
			return {
				...shown,
				// Without the progress, which Activity gives anyway. The job's own page also shows its
				// links, what it waits for and its prompt, until prompts are no longer saved.
				details: digest([shown, links, job.next, job.requestKept]),
				...(job.progress === null ? {} : { progress: job.progress }),
				...(upload ? { upload } : {}),
			};
		});
	}
	/** With the prompts' first lines, which only these lists may hold. */
	async function named(summaries: JobSummary[]): Promise<JobSummary[]> {
		const lines = await requests.lines(summaries.map(({ job }) => job));
		return summaries.map((summary) => {
			const line = lines.get(summary.job);
			return line ? { ...summary, promptLine: line } : summary;
		});
	}
	/** Only what Activity may hold. */
	const toActivity = (summary: JobSummary): ActivityItem => {
		const { job, title, provider, state, paused, progress, upload, details } = summary;
		return { job, title, provider, state, paused, progress, upload, details };
	};
	const toOpenJob = (summary: JobSummary): OpenJob => {
		const { promptLine, message, createdAt, batch } = summary;
		return { ...toActivity(summary), promptLine, message, createdAt, batch };
	};
	async function readTransfers(db: Connection, jobs: Job[]) {
		const transfers = new Map<string, NonNullable<ReturnType<Uploads["progress"]>>>();
		for (const { id, provider, state } of jobs) {
			if (state !== "uploading") continue;
			const transfer = uploads.progress(provider, await attachmentsOf(db, id));
			if (transfer) transfers.set(id, transfer);
		}
		return transfers;
	}

	return {
		/** Newest first. */
		async list(cursor?: string): Promise<Page<JobSummary>> {
			const before = cursor && /^\d{1,15}$/.test(cursor) ? Number(cursor) : null;
			const { rows, items } = await storage.use(async (db) => {
				const rows = await readJobs(
					db,
					sql`(${before} IS NULL OR seq<${before}) ORDER BY seq DESC LIMIT ${pageSize + 1}`,
				);
				return { rows, items: await summarize(db, rows.slice(0, pageSize)) };
			});
			const last = rows[pageSize - 1];
			const page = { items: await named(items) };
			return rows.length > pageSize && last ? { ...page, next: String(last.seq) } : page;
		},
		async detail(id: string): Promise<JobDetail | null> {
			const found = await storage.use(async (db) => {
				const job = await readJob(db, id);
				if (!job) return null;
				const sealed = await db.all<{ position: number; sealed: string; expiresAt: number | null }>(
					sql`SELECT position, sealed, expires_at AS expiresAt FROM result WHERE job=${id}
						AND ${stillOpen()} ORDER BY position`,
				);
				const related = await readJobs(
					db,
					sql`id=${job.continues} OR continues=${id} ORDER BY seq`,
				);
				const [summary] = await summarize(db, [job]);
				return { job, summary, sealed, related };
			});
			if (!found) return null;
			const { job, summary, sealed, related } = found;
			const input = await requests.readKept(job);
			const line = input && promptLine(input);
			const links = sealed.flatMap(({ position, sealed, expiresAt }) => {
				const url = openLinks(storage, id, position, sealed)?.url;
				return url && isSecureLink(url) ? [{ url, ...(expiresAt ? { expiresAt } : {}) }] : [];
			});
			return {
				...(summary as JobSummary),
				...(input ? { input } : {}),
				...(line ? { promptLine: line } : {}),
				options: job.options,
				links,
				...(job.next && job.state === "needs-input" && !job.claimedBy ? { next: job.next } : {}),
				related: related.map(({ id }) => id),
			};
		},
		/** The models, by key, whose estimates cannot be trusted until the next catalog. */
		unreliablePrices: (builtAt: string) => storage.use((db) => unreliablePrices(db, builtAt)),
		/** The jobs that are not over, for Home. */
		async unfinished(limit: number): Promise<{ items: OpenJob[]; more: number }> {
			const { items, more } = await storage.use(async (db) => {
				const jobs = await readOpen(db);
				const items = await summarize(db, jobs.slice(0, limit));
				return { items, more: jobs.length - items.length };
			});
			return { items: (await named(items)).map(toOpenJob), more };
		},
		/** What becomes of open jobs when the owner leaves and Siluet locks after this time. */
		async atLeaving(ms: number) {
			type Open = Pick<Job, "id" | "state" | "paused" | "requestKept" | "keyRevision" | "actAt"> & {
				awaitsFile: number;
				/** The revision of the provider's key, if there is one. */
				key: number | null;
			};
			const jobs = await storage.use((db) =>
				db.all<Open>(
					sql`SELECT id, state, paused, request_kept AS requestKept, key_revision AS keyRevision,
						act_at AS actAt, state='uploading' AND id IN (SELECT job FROM job_attachment
							JOIN attachment ON attachment.id=attachment WHERE attachment.state='awaited') AS awaitsFile,
						(SELECT revision FROM provider_key
							WHERE provider_key.provider=job.provider AND sealed IS NOT NULL) AS key
						FROM job
						WHERE state IN ('uploading','waiting','submitting','running','saving','not-saved')
							-- Siluet still looks for its task, for an hour at most.
							OR (state='uncertain' AND act_at IS NOT NULL)`,
				),
			);
			const isInTime = ({ state, actAt }: Open) => {
				const left = isUnsent(state) ? ms - lastSubmitMs : ms;
				return left > 0 && (actAt ?? 0) <= now() + left;
			};
			const hasKey = ({ id, state, key, keyRevision }: Open) => {
				if (state === "saving" || state === "not-saved") return true;
				if (key === null) return false;
				return isUnsent(state) ? key === keyRevision : !refusals.needsKey(id, key);
			};
			/** Siluet can finish it without the owner. */
			const goesOn = (job: Open) =>
				job.state === "submitting" ||
				(!job.paused && !job.awaitsFile && hasKey(job) && isInTime(job));
			const isLost = ({ state, requestKept, awaitsFile }: Open) =>
				awaitsFile || (!requestKept && isUnsent(state));
			const count = (which: (job: Open) => unknown) => jobs.filter(which).length;
			return {
				/** Jobs that Siluet can finish without the owner: at the provider, and still to be sent. */
				running: count((job) => goesOn(job) && !isUnsent(job.state)),
				waiting: count((job) => goesOn(job) && isUnsent(job.state)),
				/** Those of them whose request is on its way, so nobody can say yet what becomes of it. */
				sending: count(({ state }) => state === "submitting"),
				/**
				 * Jobs that a lock ends as Not sent. Only memory has the prompt, or a file is still on its way
				 * from the page.
				 */
				lost: count(isLost),
				/** The lost ones that Siluet cannot finish first. */
				stuck: count((job) => isLost(job) && !goesOn(job)),
				/** Others that it cannot finish first, such as for want of a key. They wait for a sign-in. */
				later: count((job) => !isLost(job) && !job.paused && !goesOn(job)),
			};
		},
		async activity(): Promise<Activity> {
			const builtAt = catalogBuiltAt();
			// Read before the jobs, so a deletion meanwhile is told by the next answer.
			const deletion = requests.deletion();
			return storage.use(async (db) => {
				const items = await readOpen(
					db,
					sql`state IN ('failed','not-sent') AND ended_at>${now() - recentMs}
						AND message IS NOT ${cancelled}`,
				);
				const shown = items.slice(0, activitySize);
				const charging = await db.all<{ id: string }>(
					sql`SELECT id FROM job WHERE charge_at IS NOT NULL ORDER BY seq`,
				);
				const files = await db.get<{ last: number | null; all: number; ofJobs: number }>(
					sql`SELECT max(seq) AS last, count(*) AS "all", count(job) AS ofJobs FROM asset
						WHERE missing=0`,
				);
				return {
					items: (await summarize(db, shown)).map(toActivity),
					files: [files?.last, files?.all, files?.ofJobs].join(),
					charging: charging.map(({ id }) => id),
					catalog: catalogVersion(builtAt, await unreliablePrices(db, builtAt)),
					more: items.length - shown.length,
					deletion,
				};
			});
		},
	};
}
