import { sql } from "drizzle-orm";
import type { Activity } from "../../activity/activity";
import { readForm } from "../../composer/fields";
import { attachmentIds, findReserved } from "../../composer/values";
import type { Driver } from "../../core/driver";
import { isUnsent, type JobState, jobStates } from "../../core/job";
import { isObject, type JsonObject } from "../../core/json";
import { isSecureLink } from "../../core/link";
import type { ModelKey, ModelSpec } from "../../core/model";
import type { Estimate } from "../../core/price";
import type {
	JobAction,
	JobDetail,
	JobSummary,
	Page,
	SendReply,
	SendRequest,
} from "../../jobs/types";
import { isDate } from "../catalog/check";
import { filesOf } from "../gallery";
import type { ProviderKeys } from "../provider-keys";
import type { Connection, Storage, Transaction } from "../storage/storage";
import { attachmentsOf, isAttachmentId } from "./attachments";
import { catalogVersion, unreliablePrices } from "./price-check";
import { safeOptions } from "./private-text";
import { Refused } from "./refused";
import type { Requests } from "./requests";
import { changeJob, insertJob, type Job, list as listOf, readJob, readJobs } from "./table";
import type { Uploads } from "./uploads";
import { releaseClaim, type Worker } from "./worker";

export type Catalog = {
	find: (key: ModelKey) => ModelSpec | undefined;
	builtAt: () => string;
};

const maxJobs = 20;
const pageSize = 40;
const activitySize = 20;
const cancelled = "Cancelled.";
/** How long Activity shows a job that ended badly. */
const recentMs = 10 * 60_000;
/** A task can be given up once nothing was heard of it for ten minutes, or once it runs for an hour. */
const silentMs = 10 * 60_000;
const longMs = 60 * 60_000;

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isText = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= 300;

/** Check the shape of a request to send. The provider judges the options themselves. */
export function parseSend(value: unknown): SendRequest {
	const wrong = () =>
		new Refused(400, "This request could not be read. Reload the page and try again.");
	if (!isObject(value)) throw wrong();
	const { sendId, model, input, attachments, jobs, estimate, catalogBuiltAt, continues } = value;
	if (typeof sendId !== "string" || !uuid.test(sendId)) throw wrong();
	if (!isObject(model) || !isText(model.provider) || !isText(model.operation) || !isText(model.id))
		throw wrong();
	if (!isObject(input) || !isObject(estimate) || typeof estimate.known !== "boolean") throw wrong();
	if (!isDate(catalogBuiltAt)) throw wrong();
	if (!Array.isArray(attachments) || !attachments.every((id) => typeof id === "string"))
		throw wrong();
	if (continues !== undefined && !isText(continues)) throw wrong();
	if (!Number.isInteger(jobs) || Number(jobs) < 1 || Number(jobs) > maxJobs)
		throw new Refused(400, `Choose between 1 and ${maxJobs} jobs.`);
	const { provider, operation, id } = model as ModelKey;
	return {
		sendId,
		model: { provider, operation, id },
		input,
		attachments: attachments as string[],
		jobs: Number(jobs),
		estimate: estimate as Estimate,
		catalogBuiltAt,
		...(continues === undefined ? {} : { continues }),
	};
}

/** The estimate the user saw. Its text is the catalog's own, so nothing else can get in with it. */
function keptEstimate(estimate: Estimate, spec: ModelSpec): Estimate {
	if (estimate.known) {
		// The price may have changed since, so the page also says what kind of amount it showed.
		const { amount, currency, basis } = estimate;
		const isPrice =
			["credits", "USD"].includes(currency) && ["exact", "maximum", "list"].includes(basis);
		if (isPrice && Number.isFinite(amount) && amount >= 0)
			return { known: true, amount, currency, basis };
	}
	return { known: false, text: spec.price?.text ?? "" };
}

function actionsFor(job: Job, now: number): JobAction[] {
	if (job.claimedBy) return job.state === "continued" ? ["remove"] : [];
	switch (job.state) {
		case "uploading":
		case "waiting":
			return job.paused ? ["resume", "cancel"] : ["cancel"];
		case "submitting":
		case "saving":
			return [];
		case "running":
			return now - (job.answeredAt ?? job.sentAt ?? now) >= silentMs ||
				now - (job.sentAt ?? now) >= longMs
				? ["check", "remove"]
				: ["check"];
		case "needs-input":
			return ["check", "remove"];
		case "not-saved":
			return ["save", "remove"];
		case "uncertain":
			return job.referenceField ? ["check", "remove"] : ["remove"];
		default:
			return ["remove"];
	}
}

/** Jobs that need the owner come first, then those that ended badly, then those under way. */
const urgency: JobState[] = ["needs-input", "uncertain", "not-saved", "failed", "not-sent"];

export function createJobs({
	storage,
	drivers,
	catalog,
	keys,
	requests,
	uploads,
	worker,
	now,
}: {
	storage: Storage;
	drivers: readonly Driver[];
	catalog: Catalog;
	keys: Pick<ProviderKeys, "credential">;
	requests: Requests;
	uploads: Uploads;
	worker: Worker;
	now: () => number;
}) {
	const nameOf = (provider: string) => drivers.find(({ id }) => id === provider)?.name ?? provider;
	const replyTo = async (db: Pick<Connection, "all">, jobs: string[]): Promise<SendReply> => {
		const awaited = await db.all<{ id: string }>(sql`SELECT id FROM attachment
			WHERE state='awaited' AND id IN
				(SELECT attachment FROM job_attachment WHERE job IN (${listOf(jobs)}))`);
		return { jobs, ...(awaited.length ? { awaited: awaited.map(({ id }) => id) } : {}) };
	};
	const earlier = (sendId: string) =>
		storage.use(async (db) => {
			const row = await db.get<{ jobs: string }>(sql`SELECT jobs FROM send WHERE id=${sendId}`);
			return row ? replyTo(db, JSON.parse(row.jobs)) : null;
		});

	/** A file is here, still at the provider, or expected from the page. */
	async function useAttachment(tx: Transaction, id: string, provider: string, revision: number) {
		const known = await tx.get<{ state: string; sha256: string | null }>(
			sql`SELECT state, sha256 FROM attachment WHERE id=${id}`,
		);
		if (!known)
			return tx.run(
				sql`INSERT INTO attachment (id, state, used_at) VALUES (${id}, 'awaited', ${now()})`,
			);
		if (known.state === "removed" && !(await uploads.link(tx, provider, revision, known.sha256)))
			return tx.run(sql`UPDATE attachment SET state='awaited', released_at=NULL, used_at=${now()}
				WHERE id=${id}`);
		return tx.run(sql`UPDATE attachment SET used_at=${now()} WHERE id=${id}`);
	}

	/** Give the task of a job that needs input to the job that answers it. */
	async function claim(tx: Transaction, { continues, model, input }: SendRequest, job: string) {
		const parent = continues ? await readJob(tx, continues) : undefined;
		if (!parent?.next) throw new Refused(409, "That job no longer waits for input.");
		const { operation, input: asked } = parent.next;
		const same =
			parent.provider === model.provider &&
			operation === model.operation &&
			Object.entries(asked).every(
				([name, value]) => JSON.stringify(input[name]) === JSON.stringify(value),
			);
		if (!same) throw new Refused(409, "This request does not continue that job's task.");
		const claimed = { claimedBy: job, actAt: null };
		if (!(await changeJob(tx, parent.id, ["needs-input"], claimed)))
			throw new Refused(409, "That job no longer waits for input.");
	}

	async function send(request: SendRequest): Promise<SendReply> {
		const { sendId, model, input, jobs, continues } = request;
		const first = await earlier(sendId);
		if (first) return first;

		const spec = catalog.find(model);
		const driver = drivers.find(({ id }) => id === model.provider);
		if (!spec || !driver)
			throw new Refused(404, "This model is no longer available. Choose another.");
		const reserved = [
			...driver.reservedFields,
			...(spec.referenceField ? [spec.referenceField] : []),
		];
		const own = findReserved(input, reserved);
		if (own) throw new Refused(400, `Siluet sets ${own} itself. Remove it from the request.`);
		const files = [...new Set(attachmentIds(input).filter(isAttachmentId))];
		if (files.some((id) => !request.attachments.includes(id)))
			throw new Refused(400, "This request names a file that was not added.");
		if (files.length && !driver.upload) throw new Refused(409, `${driver.name} takes no files.`);
		if (continues && jobs !== 1) throw new Refused(400, "A task can be continued only once.");
		const credential = await keys.credential(driver.id);
		if (!credential) throw new Refused(409, `Add your ${driver.name} key in Settings first.`);

		const createdAt = now();
		const ids = Array.from({ length: jobs }, () => crypto.randomUUID());
		const inputs = new Map<string, JsonObject>(ids.map((id) => [id, input]));
		const reply = await requests.publish(inputs, (kept) =>
			storage.transaction(async (tx) => {
				const added = await tx.get(sql`INSERT INTO send VALUES (${sendId}, ${JSON.stringify(ids)})
					ON CONFLICT (id) DO NOTHING RETURNING id`);
				// The same press arrived twice at once, and the other one made the jobs.
				if (!added) return null;
				for (const id of files) await useAttachment(tx, id, driver.id, credential.revision);
				for (const [position, id] of ids.entries()) {
					await insertJob(tx, {
						id,
						send: sendId,
						position: position + 1,
						batchJobs: jobs,
						provider: driver.id,
						operation: spec.operation,
						model: spec.id,
						title: spec.title,
						output: spec.output,
						options: safeOptions(readForm(spec.input, reserved), input),
						estimate: keptEstimate(request.estimate, spec),
						catalogBuiltAt: request.catalogBuiltAt,
						referenceField: spec.referenceField ?? null,
						continues: continues ?? null,
						claimedBy: null,
						keyRevision: credential.revision,
						requestKept: kept ? 1 : 0,
						state: files.length ? "uploading" : "waiting",
						paused: 0,
						attempts: 0,
						message: null,
						notice: null,
						progress: null,
						task: null,
						next: null,
						charge: null,
						createdAt,
						sentAt: null,
						answeredAt: null,
						endedAt: null,
						actAt: createdAt,
						chargeAt: null,
					});
					for (const file of files)
						await tx.run(sql`INSERT INTO job_attachment VALUES (${id}, ${file})`);
				}
				if (continues) await claim(tx, request, ids[0] ?? "");
				return replyTo(tx, ids);
			}),
		);
		if (!reply) {
			for (const id of ids) requests.forget(id);
			await requests.sweep();
			return (await earlier(sendId)) ?? { jobs: [] };
		}
		worker.wake();
		return reply;
	}

	/** What pages show of these jobs, read together. */
	async function summarize(jobs: Job[]): Promise<JobSummary[]> {
		if (!jobs.length) return [];
		const ids = jobs.map(({ id }) => id);
		const { files, deadlines, transfers } = await storage.use(async (db) => ({
			files: await filesOf(db, ids),
			deadlines: new Map(
				(
					await db.all<{ job: string; at: number | null }>(sql`SELECT job, min(expires_at) AS at
						FROM result WHERE state='pending' AND job IN (${listOf(ids)}) GROUP BY job`)
				).map(({ job, at }) => [job, at]),
			),
			transfers: await readTransfers(db, jobs),
		}));
		return jobs.map((job) => {
			const upload = transfers.get(job.id);
			const saveBy = deadlines.get(job.id);
			const message = [job.message, job.notice].filter(Boolean).join(" ");
			return {
				...toActivity(job),
				...(upload ? { upload } : {}),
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
		});
	}
	const toActivity = (job: Job) => ({
		job: job.id,
		title: job.title,
		provider: nameOf(job.provider),
		state: job.state,
		...(job.paused ? { paused: true as const } : {}),
		...(job.progress === null ? {} : { progress: job.progress }),
	});
	async function readTransfers(db: Parameters<typeof attachmentsOf>[0], jobs: Job[]) {
		const transfers = new Map<string, NonNullable<ReturnType<Uploads["progress"]>>>();
		for (const { id, provider, state } of jobs) {
			if (state !== "uploading") continue;
			const transfer = uploads.progress(provider, await attachmentsOf(db, id));
			if (transfer) transfers.set(id, transfer);
		}
		return transfers;
	}

	const actions: Record<JobAction, (job: Job) => Promise<boolean>> = {
		cancel: async (job) => {
			const stopped = await storage.transaction(async (tx) => {
				const ended = { state: "not-sent", message: cancelled, paused: 0 } as const;
				const changes = { ...ended, actAt: null, endedAt: now() };
				if (!(await changeJob(tx, job.id, ["uploading", "waiting"], changes))) return false;
				await releaseClaim(tx, job, now());
				return true;
			});
			if (stopped) requests.forget(job.id);
			return stopped;
		},
		resume: async (job) => {
			const credential = await keys.credential(job.provider);
			if (!credential)
				throw new Refused(409, `Add your ${nameOf(job.provider)} key in Settings first.`);
			const { revision: keyRevision } = credential;
			const changes = { paused: 0, attempts: 0, message: null, keyRevision, actAt: now() };
			return storage.use((db) => changeJob(db, job.id, ["uploading", "waiting"], changes));
		},
		check: (job) => storage.use((db) => changeJob(db, job.id, [job.state], { actAt: now() })),
		save: (job) =>
			storage.transaction(async (tx) => {
				const changes = { paused: 0, attempts: 0, actAt: now() };
				if (!(await changeJob(tx, job.id, ["not-saved"], changes))) return false;
				await tx.run(sql`UPDATE result SET state='pending' WHERE job=${job.id} AND state='gone'`);
				return true;
			}),
		remove: async (job) => {
			const removed = await storage.transaction(async (tx) => {
				// Never while a request is on its way, or its outcome would have nowhere to go.
				const row = await tx.get(sql`DELETE FROM job WHERE id=${job.id} AND state=${job.state}
					AND claimed_by IS ${job.claimedBy} RETURNING id`);
				if (!row) return false;
				await tx.run(sql`DELETE FROM result WHERE job=${job.id}`);
				await tx.run(sql`DELETE FROM job_attachment WHERE job=${job.id}`);
				await tx.run(sql`UPDATE asset SET job=NULL WHERE job=${job.id}`);
				return true;
			});
			if (!removed) return false;
			worker.drop(job.id);
			requests.forget(job.id);
			await requests.sweep();
			return true;
		},
	};

	return {
		send,
		/** Newest first. */
		async list(cursor?: string): Promise<Page<JobSummary>> {
			const before = cursor && /^\d{1,15}$/.test(cursor) ? Number(cursor) : null;
			const rows = await storage.use((db) =>
				readJobs(
					db,
					sql`(${before} IS NULL OR seq<${before}) ORDER BY seq DESC LIMIT ${pageSize + 1}`,
				),
			);
			const items = await summarize(rows.slice(0, pageSize));
			const last = rows[pageSize - 1];
			return rows.length > pageSize && last ? { items, next: String(last.seq) } : { items };
		},
		async detail(id: string): Promise<JobDetail | null> {
			const found = await storage.use(async (db) => {
				const job = await readJob(db, id);
				if (!job) return null;
				const sealed = await db.all<{ position: number; sealed: string; expiresAt: number | null }>(
					sql`SELECT position, sealed, expires_at AS expiresAt FROM result WHERE job=${id}
						AND state<>'gone' AND (expires_at IS NULL OR expires_at>${now()}) ORDER BY position`,
				);
				const related = await readJobs(
					db,
					sql`id=${job.continues} OR continues=${id} ORDER BY seq`,
				);
				return { job, sealed, related };
			});
			if (!found) return null;
			const { job, sealed, related } = found;
			const [summary] = await summarize([job]);
			const input = await requests.readKept(job);
			const links = sealed.flatMap(({ position, sealed, expiresAt }) => {
				const opened = storage.secrets.open("result-link", [id, position], sealed);
				if (!opened) return [];
				const { url } = JSON.parse(opened) as { url: string };
				return isSecureLink(url) ? [{ url, ...(expiresAt ? { expiresAt } : {}) }] : [];
			});
			return {
				...(summary as JobSummary),
				...(input ? { input } : {}),
				options: job.options,
				links,
				...(job.next && job.state === "needs-input" && !job.claimedBy ? { next: job.next } : {}),
				related: related.map(({ id }) => id),
			};
		},
		/** The models, by key, whose estimates cannot be trusted until the next catalog. */
		unreliablePrices: (catalogBuiltAt: string) =>
			storage.use((db) => unreliablePrices(db, catalogBuiltAt)),
		async act(id: string, name: string): Promise<void> {
			const action = Object.hasOwn(actions, name) ? (name as JobAction) : null;
			const job = await storage.use((db) => readJob(db, id));
			if (!job || !action) throw new Refused(404, "This job is no longer here.");
			if (!actionsFor(job, now()).includes(action) || !(await actions[action](job)))
				throw new Refused(409, "The job has moved on, so this is no longer possible.");
			worker.wake();
		},
		async activity(): Promise<Activity> {
			const ended: JobState[] = ["done", "continued", "failed", "not-sent"];
			const open = jobStates.filter((state) => !ended.includes(state));
			const builtAt = catalog.builtAt();
			const jobs = await storage.use(async (db) => {
				const rows = await readJobs(
					db,
					sql`state IN (${listOf(open)}) OR (state IN ('failed','not-sent')
						AND ended_at>${now() - recentMs} AND message IS NOT ${cancelled}) ORDER BY created_at, position`,
				);
				const rank = (job: Job) => {
					if (job.paused && isUnsent(job.state)) return 0;
					const at = urgency.indexOf(job.state);
					return at < 0 ? urgency.length : at;
				};
				const items = rows.filter(({ claimedBy }) => !claimedBy).sort((a, b) => rank(a) - rank(b));
				const shown = items.slice(0, activitySize);
				const charging = await db.all<{ id: string }>(
					sql`SELECT id FROM job WHERE charge_at IS NOT NULL ORDER BY seq`,
				);
				return {
					shown,
					charging: charging.map(({ id }) => id),
					catalog: catalogVersion(builtAt, await unreliablePrices(db, builtAt)),
					more: items.length - shown.length,
					transfers: await readTransfers(db, shown),
				};
			});
			const items = jobs.shown.map((job) => {
				const upload = jobs.transfers.get(job.id);
				return { ...toActivity(job), ...(upload ? { upload } : {}) };
			});
			return { items, more: jobs.more, charging: jobs.charging, catalog: jobs.catalog };
		},
	};
}
export type Jobs = ReturnType<typeof createJobs>;
