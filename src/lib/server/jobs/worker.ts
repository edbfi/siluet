import { sql } from "drizzle-orm";
import {
	type Charge,
	type Driver,
	type DriverContext,
	ProviderError,
	type Submitted,
	type TaskState,
} from "../../core/driver";
import { isObject, type Json, type JsonObject } from "../../core/json";
import type { Diagnostics } from "../diagnostics";
import { DiskFull } from "../disk";
import type { Gallery } from "../gallery";
import { DownloadError } from "../net/download";
import type { Network } from "../net/network";
import { createProviderFetch } from "../net/provider-fetch";
import type { ProviderKeys } from "../provider-keys";
import { holdStarts, returnStart, takeStart } from "../rate-limits";
import type { Storage, Transaction } from "../storage/storage";
import { type Attachments, attachmentsOf } from "./attachments";
import { checkPrice } from "./price-check";
import { textsIn, withoutRequest } from "./private-text";
import type { Requests } from "./requests";
import { type Changes, changeJob, type Job, list, readJob, readJobs } from "./table";
import { FileGone, Later, type Uploads } from "./uploads";
import { FileError } from "./write-file";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;

/** How long the page has to deliver a file that a job waits for. */
const arrivalMs = 10 * minute;
/** Failed tries before an upload waits for the owner. */
const uploadTries = 5;
/** Files saved at the same time. */
const maxSaving = 3;
/** How long an uncertain job is looked up by its reference. */
const lookupMs = hour;
/** How long a task may go on asking for an answer it was sent. */
const lingerMs = 15 * minute;
/** How long a charge may take to appear. */
const chargeMs = 24 * hour;
/** Assumed for a result link when the provider does not say. */
const unstatedLinkMs = 24 * hour;
const housekeepingMs = 5 * minute;
/** Longest wait for a reply to a submission when Siluet stops. */
const closeMs = 20 * second;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** The older a task is, the less often it is looked at: every 2 seconds at first, then every 30. */
const checkGap = (age: number) => clamp(age / 10, 2 * second, 30 * second);
const chargeGap = (age: number) => clamp(age / 5, 30 * second, 30 * minute);
const backoff = (attempts: number, longest: number) =>
	Math.min(longest, 2 * second * 2 ** Math.min(attempts, 20));

/** The request with links in place of attached files. */
function withLinks(value: Json, links: Map<string, string>): Json {
	if (typeof value === "string") return links.get(value) ?? value;
	if (Array.isArray(value)) return value.map((entry) => withLinks(entry, links));
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([name, entry]) => [name, withLinks(entry, links)]),
	);
}

/** Let go of the task that an unsent or refused job wanted to continue. */
export async function releaseClaim(tx: Transaction, job: Job, now: number) {
	if (job.continues)
		await tx.run(sql`UPDATE job SET claimed_by=NULL, act_at=${now}
			WHERE id=${job.continues} AND claimed_by=${job.id} AND state='needs-input'`);
}
/** The job that asked for input is over: only the one that answered follows the task from now on. */
const closeParent = (tx: Transaction, job: Job, now: number) =>
	job.continues
		? changeJob(
				tx,
				job.continues,
				["needs-input"],
				{ state: "continued", message: null, charge: null, actAt: null, endedAt: now },
				job.id,
			)
		: false;

type Dependencies = {
	storage: Storage;
	drivers: readonly Driver[];
	keys: Pick<ProviderKeys, "credential">;
	requests: Requests;
	attachments: Attachments;
	uploads: Uploads;
	gallery: Gallery;
	diagnostics: Diagnostics;
	network?: Network;
	now: () => number;
	/** Aborts when Siluet stops. Submissions get longer, since a lost reply cannot be repeated. */
	signal: AbortSignal;
};

/**
 * Moves every job from Send to Gallery. What to do next is always in the database, so a restart goes on
 * where this process stopped. A request that may cost money leaves at most once.
 */
export function createWorker({
	storage,
	drivers,
	keys,
	requests,
	attachments,
	uploads,
	gallery,
	diagnostics,
	network,
	now,
	signal,
}: Dependencies) {
	const driverOf = (job: Job) => drivers.find(({ id }) => id === job.provider);
	const change = (job: Job, changes: Changes) =>
		storage.use((db) => changeJob(db, job.id, [job.state], changes));
	const contextFor = (driver: Driver, key: string, job: Job, stop: AbortSignal): DriverContext => ({
		key,
		signal: stop,
		fetch: createProviderFetch({
			network,
			signal: stop,
			onExchange: (exchange) => diagnostics.recordExchange(driver, exchange, job.id),
		}),
	});
	const note = (
		job: Job,
		type: string,
		message: string,
		level: "info" | "warning" = "info",
		detail: { ms?: number; code?: string; task?: string; text?: string } = {},
	) => diagnostics.record({ level, type, message, provider: job.provider, job: job.id, detail });

	/**
	 * A job with every earlier one whose task its request names, since a provider can repeat their
	 * prompts as well. Null when one of their requests is gone.
	 */
	async function sourcesOf(job: Job) {
		const inputs: JsonObject[] = [];
		// Read again, as the owner may have stopped saving prompts since.
		const current = await storage.use((db) => readJob(db, job.id));
		const jobs = new Map([[job.id, current]]);
		for (const source of jobs.values()) {
			const input = source && (await requests.read(source));
			if (!input) return null;
			inputs.push(input);
			const names = textsIn(input).filter((text) => text.length <= 200);
			const earlier = await storage.use((db) =>
				readJobs(db, sql`provider=${job.provider} AND task IN (${list([...names, ""])})`),
			);
			for (const found of earlier) if (!jobs.has(found.id)) jobs.set(found.id, found);
			// The owner may have removed the job that this one continues.
			const { continues } = source;
			if (continues && !jobs.has(continues))
				jobs.set(continues, await storage.use((db) => readJob(db, continues)));
		}
		return { jobs: [...jobs.values()].flatMap((source) => source ?? []), inputs };
	}
	/**
	 * The provider's words, if they can be shown to hold nothing from the request. Whoever stores them
	 * asks for them and stores them in one `requests.inTurn`.
	 */
	async function quote(
		job: Job,
		text: string | undefined,
		key: string,
	): Promise<{ text?: string; logged?: string }> {
		const sources = text ? await sourcesOf(job) : null;
		if (!text || !sources) return {};
		const { jobs, inputs } = sources;
		const safe = jobs.flatMap(({ options }) => options.flatMap(({ value }) => value));
		const compare = (strict: boolean) =>
			withoutRequest(text, { inputs }, { key, safe, strict }) ?? undefined;
		return {
			text: compare(jobs.some(({ requestKept }) => !requestKept)),
			// Diagnostics promise to hold no prompt, whatever the setting.
			logged: compare(true),
		};
	}
	const withheld = "Its message is left out because it may repeat your prompt.";

	/** Take a start for a status check, or put the job off until one is free. */
	async function mayCheck(driver: Driver, job: Job, field: "actAt" | "chargeAt" = "actAt") {
		return storage.transaction(async (tx) => {
			const lane = { provider: driver.id, kind: "status" } as const;
			const start = await takeStart(tx, lane, driver.limits.status, now());
			if (!start.taken) await changeJob(tx, job.id, [job.state], { [field]: start.retryAt });
			return start.taken;
		});
	}
	const slowDown = (driver: Driver, error: unknown) =>
		error instanceof ProviderError && error.reason === "throttled"
			? storage.transaction((tx) =>
					holdStarts(
						tx,
						{ provider: driver.id, kind: "status" },
						now() + (error.retryAfterMs ?? driver.limits.status.perMs),
					),
				)
			: undefined;

	// ── Before anything is sent ────────────────────────────────────────────────────────────────────

	async function giveUpUnsent(job: Job, message: string) {
		await storage.transaction(async (tx) => {
			const ended = { state: "not-sent", message, paused: 0, actAt: null, endedAt: now() } as const;
			if (await changeJob(tx, job.id, ["uploading", "waiting"], ended))
				await releaseClaim(tx, job, now());
		});
		requests.forget(job.id);
	}
	const pause = (job: Job, message: string) => change(job, { paused: 1, actAt: null, message });

	/** What an unsent job needs to go on, or null after noting why it cannot. */
	async function ready(job: Job, driver: Driver) {
		const input = await requests.read(job);
		if (!input) {
			await giveUpUnsent(
				job,
				"Siluet restarted before this was sent, and its prompt was not saved.",
			);
			return null;
		}
		const credential = await keys.credential(driver.id);
		if (credential?.revision === job.keyRevision) return { input, credential };
		await pause(
			job,
			credential
				? `The ${driver.name} key changed after you sent this. Continue with the current key, or cancel.`
				: `Siluet has no ${driver.name} key. Add one in Settings, then continue.`,
		);
		return null;
	}

	async function upload(job: Job, driver: Driver) {
		const go = await ready(job, driver);
		if (!go) return;
		const files = await storage.use((db) => attachmentsOf(db, job.id));
		const outcomes = await Promise.allSettled(
			files
				.filter(({ state }) => state !== "awaited")
				.map((file) => uploads.ensure(driver, go.credential, file, job.id)),
		);
		const errors: unknown[] = outcomes.flatMap((o) => (o.status === "rejected" ? [o.reason] : []));
		if (signal.aborted) return;
		if (errors.some((error) => error instanceof FileGone))
			return giveUpUnsent(job, "A file of this request is no longer here. Add it again and send.");
		const failed = errors.find((error) => !(error instanceof Later));
		if (failed instanceof ProviderError)
			return requests.inTurn(() => uploadFailed(job, driver, failed, go.credential.key));
		if (failed) throw failed;
		const later = errors.filter((error) => error instanceof Later).map(({ at }) => at);
		if (later.length) return void (await change(job, { actAt: Math.min(...later) }));

		const awaited = files.filter(({ state }) => state === "awaited");
		if (!awaited.length)
			return void (await change(job, {
				state: "waiting",
				attempts: 0,
				message: null,
				actAt: now(),
			}));
		const arriving = awaited.some(({ id }) => attachments.isReceiving(id));
		// It may have arrived while the others were uploaded.
		const current = await storage.use((db) => attachmentsOf(db, job.id));
		const isMissing = current.some(({ state }) => state === "awaited");
		if (now() >= job.createdAt + arrivalMs && !arriving && isMissing)
			return giveUpUnsent(job, "A file did not reach Siluet. Add it again and send.");
		await storage.transaction(async (tx) => {
			// It may have arrived since the files were read. Otherwise its arrival brings this forward.
			const missing = (await attachmentsOf(tx, job.id)).some(({ state }) => state === "awaited");
			const later = Math.max(job.createdAt + arrivalMs, now() + 30 * second);
			await changeJob(tx, job.id, [job.state], { actAt: missing ? later : now() });
		});
	}

	async function uploadFailed(job: Job, driver: Driver, error: ProviderError, key: string) {
		const { text, logged } = await quote(job, error.message, key);
		const attempts = job.attempts + 1;
		note(job, "job.upload", `${driver.name} did not take a file.`, "warning", { text: logged });
		if (error.reason === "throttled") return void (await change(job, { actAt: now() + second }));
		const reason = `${driver.name} did not take a file${text ? `: ${text}` : "."}`;
		if (error.reason !== "unavailable" || attempts >= uploadTries)
			return void (await storage.use((db) =>
				changeJob(db, job.id, [job.state], { paused: 1, attempts, actAt: null, message: reason }),
			));
		await change(job, { attempts, actAt: now() + backoff(attempts, minute), message: reason });
	}

	// ── The one request that may cost money ────────────────────────────────────────────────────────

	const inFlight = new AbortController();

	/** Record a state that must not be lost, however long the disk refuses it. */
	async function recordSurely(work: () => Promise<unknown>) {
		for (;;)
			try {
				return void (await work());
			} catch (error) {
				if (closed) throw error;
				await Bun.sleep(second);
			}
	}

	async function submit(job: Job, driver: Driver) {
		const go = await ready(job, driver);
		if (!go) return;
		const { key, revision } = go.credential;
		const lane = { provider: driver.id, kind: "submit" } as const;
		const claimed = await storage.transaction(async (tx) => {
			const files = await attachmentsOf(tx, job.id);
			const links = new Map<string, string>();
			for (const { id, sha256 } of files) {
				const link = await uploads.link(tx, driver.id, revision, sha256);
				if (link) links.set(id, link);
			}
			if (links.size < files.length) {
				await changeJob(tx, job.id, ["waiting"], { state: "uploading", actAt: now() });
				return null;
			}
			// The owner may have changed the key, paused or cancelled since the job was read.
			const current =
				await tx.get(sql`SELECT 1 FROM job JOIN provider_key ON provider_key.provider=job.provider
				WHERE job.id=${job.id} AND job.state='waiting' AND job.paused=0
					AND provider_key.revision=${revision} AND job.key_revision=${revision}`);
			if (!current) {
				await changeJob(tx, job.id, ["waiting"], { actAt: now() });
				return null;
			}
			const start = await takeStart(tx, lane, driver.limits.submit, now());
			if (!start.taken) {
				await changeJob(tx, job.id, ["waiting"], { actAt: start.retryAt });
				return null;
			}
			await changeJob(tx, job.id, ["waiting"], {
				state: "submitting",
				message: null,
				actAt: null,
				sentAt: now(),
			});
			return { links, start: start.start };
		});
		if (!claimed || stopping || signal.aborted) {
			// Nothing left yet, so the job simply goes back.
			if (claimed)
				await recordSurely(() =>
					storage.transaction(async (tx) => {
						await returnStart(tx, claimed.start);
						await changeJob(tx, job.id, ["submitting"], {
							state: "waiting",
							sentAt: null,
							actAt: now(),
						});
					}),
				);
			return;
		}

		let requestsMade = 0;
		let unsent = false;
		const context = contextFor(driver, key, job, inFlight.signal);
		const once: DriverContext["fetch"] = async (url, init) => {
			if (requestsMade++) throw new Error("A submission is a single request.");
			try {
				return await context.fetch(url, init);
			} catch (error) {
				unsent = error instanceof Error && "unsent" in error && error.unsent === true;
				throw error;
			}
		};
		const began = performance.now();
		let outcome: Submitted;
		try {
			outcome = await driver.submit(
				{ ...context, fetch: once },
				{
					operation: job.operation,
					model: job.model,
					input: withLinks(go.input, claimed.links) as JsonObject,
					...(job.referenceField
						? { reference: { field: job.referenceField, value: job.id } }
						: {}),
				},
			);
		} catch {
			outcome = { outcome: "unknown", message: "" };
		}
		const ms = Math.round(performance.now() - began);
		const record = () => submitted(job, driver, outcome, { unsent, start: claimed.start, key, ms });
		// A task's ID has no words to compare, so it is stored without waiting.
		// Each try takes its own turn, so a disk that refuses it holds up nothing else.
		await recordSurely(outcome.outcome === "accepted" ? record : () => requests.inTurn(record));
	}

	async function submitted(
		job: Job,
		driver: Driver,
		outcome: Submitted,
		{ unsent, start, key, ms }: { unsent: boolean; start: number; key: string; ms: number },
	) {
		const { name } = driver;
		const settle = (changes: Changes, also?: (tx: Transaction) => unknown) =>
			storage.transaction(async (tx) => {
				await changeJob(tx, job.id, ["submitting"], changes);
				await also?.(tx);
			});
		if (outcome.outcome === "accepted") {
			const { task } = outcome;
			await settle(
				{ state: "running", task, attempts: 0, answeredAt: now(), actAt: now() + checkGap(0) },
				(tx) => closeParent(tx, job, now()),
			);
			return note(job, "job.submit", `${name} accepted the request.`, "info", { ms, task });
		}
		const { text, logged } = await quote(job, outcome.message, key);
		if (outcome.outcome === "refused") {
			const { retryAfterMs } = outcome;
			const code = await quote(job, outcome.code, key);
			const facts = { ms, code: code.logged, text: logged };
			note(job, "job.submit", `${name} refused the request.`, "warning", facts);
			if (retryAfterMs !== undefined) {
				const until = now() + retryAfterMs;
				return settle(
					{
						state: "waiting",
						sentAt: null,
						actAt: until,
						message: `${name} is taking no more requests for now. Siluet sends this as soon as it can.`,
					},
					(tx) => holdStarts(tx, { provider: driver.id, kind: "submit" }, until),
				);
			}
			const shown = code.text && /^[\w.:-]{1,80}$/.test(code.text) ? ` (${code.text})` : "";
			await settle(
				{
					state: "failed",
					actAt: null,
					endedAt: now(),
					message: text ?? `${name} refused the request${shown}. ${withheld}`,
				},
				(tx) => releaseClaim(tx, job, now()),
			);
			return requests.forget(job.id);
		}
		if (unsent) {
			const attempts = job.attempts + 1;
			note(job, "job.submit", `${name} could not be reached. Nothing was sent.`, "warning", { ms });
			return settle(
				{
					state: "waiting",
					sentAt: null,
					attempts,
					actAt: now() + backoff(attempts, minute),
					message: `${name} could not be reached. Nothing was sent yet, and Siluet keeps trying.`,
				},
				(tx) => returnStart(tx, start),
			);
		}
		note(job, "job.submit", `The answer of ${name} was lost.`, "warning", { ms, text: logged });
		await storage.transaction((tx) => loseReply(tx, job));
	}

	/** Nobody knows whether the request arrived. It is never sent again. */
	async function loseReply(tx: Transaction, job: Job) {
		const parent = job.continues ? await readJob(tx, job.continues) : undefined;
		if (parent?.task && (await closeParent(tx, job, now()))) {
			await changeJob(tx, job.id, ["submitting"], {
				state: "running",
				task: parent.task,
				actAt: now() + checkGap(0),
				message:
					"The answer to this was lost. Siluet follows the task it continues and will not send it again.",
			});
			return;
		}
		const canFind = !!job.referenceField && !!driverOf(job)?.find;
		await changeJob(tx, job.id, ["submitting"], {
			state: "uncertain",
			message: null,
			actAt: canFind ? now() + checkGap(0) : null,
		});
	}

	// ── The task at the provider ───────────────────────────────────────────────────────────────────

	const silence = (driver: Driver) =>
		`${driver.name} has not answered about this task. Siluet keeps asking.`;

	async function check(job: Job, driver: Driver) {
		const gap = checkGap(now() - (job.sentAt ?? job.createdAt));
		const credential = await keys.credential(driver.id);
		if (!credential || !job.task) {
			const message = `Siluet has no ${driver.name} key. Add one in Settings to follow this task.`;
			return void (await change(job, { actAt: now() + 30 * second, message }));
		}
		if (!(await mayCheck(driver, job))) return;
		let task: TaskState;
		try {
			const context = contextFor(driver, credential.key, job, signal);
			task = await driver.status(context, job.operation, job.task);
		} catch (error) {
			if (signal.aborted) return;
			await slowDown(driver, error);
			const message =
				error instanceof ProviderError && error.reason === "unauthorized"
					? `${driver.name} did not accept your key. Check it in Settings to follow this task.`
					: silence(driver);
			// Once for each silence, however long it lasts.
			if (message !== job.message)
				note(job, "job.check", `Siluet could not check a task at ${driver.name}.`, "warning");
			return void (await change(job, { actAt: now() + gap, message }));
		}
		if (task.state === "missing") {
			const message = `${driver.name} does not know this task right now. Siluet keeps asking.`;
			return void (await change(job, { actAt: now() + 30 * second, message }));
		}
		const answer = task;
		await requests.inTurn(() => answered(job, driver, answer, credential.key));
	}

	async function answered(
		job: Job,
		driver: Driver,
		task: Exclude<TaskState, { state: "missing" }>,
		key: string,
	) {
		const gap = checkGap(now() - (job.sentAt ?? job.createdAt));
		const { text, logged } = await quote(job, task.message, key);
		const message = text ?? null;
		const seen = {
			answeredAt: now(),
			progress: task.progress ?? null,
			message,
			...(task.charge?.state === "settled" ? { charge: latest(job, task.charge) } : {}),
		};
		if (task.state === "finished") return finished(job, driver, task, message);
		if (task.state === "failed") {
			const reason = task.message ? `${driver.name} reported a failure. ${withheld}` : undefined;
			await change(job, {
				...seen,
				...following(job, task.charge),
				state: "failed",
				message: text ?? reason ?? `${driver.name} reported a failure without a reason.`,
				actAt: null,
				endedAt: now(),
			});
			note(job, "job.check", `A task at ${driver.name} failed.`, "warning", {
				task: job.task ?? undefined,
				text: logged,
			});
			return forgetTask(job);
		}
		if (task.state === "needs-input" && !isLingering(job, task.operation)) {
			const { operation, input, label } = task;
			const next = { operation, input };
			return void (await change(job, {
				...seen,
				state: "needs-input",
				message: message ?? label,
				next,
				actAt: now() + 30 * second,
			}));
		}
		await change(job, { ...seen, state: "running", next: null, actAt: now() + gap });
	}

	/**
	 * For a moment after a task got what it asked for, it still asks. If it goes on asking, the answer
	 * never arrived, and the owner can give it again.
	 */
	const isLingering = (job: Job, asksFor: string) =>
		job.operation === asksFor && now() - (job.sentAt ?? job.createdAt) < lingerMs;

	/**
	 * A settled charge stays known when a later reply leaves it out, or gives it in another currency than
	 * the estimate's.
	 */
	function latest({ charge: known, estimate }: Job, charge: Charge = { state: "pending" }) {
		if (known?.state !== "settled") return charge;
		if (charge.state !== "settled") return known;
		const comparable = ({ currency }: typeof known) =>
			estimate.known && currency === estimate.currency;
		return comparable(known) && !comparable(charge) ? known : charge;
	}
	/** A charge that is not final yet is asked for again later, apart from the job itself. */
	function following(job: Job, reported: Charge | undefined) {
		const charge = latest(job, reported);
		const isPending = (reported ?? charge).state === "pending";
		return { charge, chargeAt: isPending ? now() + chargeGap(0) : null };
	}

	/** Every link is stored in the transaction that records the end, before any file is fetched. */
	async function finished(
		job: Job,
		driver: Driver,
		{ files, notice, charge }: Extract<TaskState, { state: "finished" }>,
		message: string | null,
	) {
		const empty = files.length ? null : `${driver.name} returned no file.`;
		const cost = following(job, charge);
		await storage.transaction(async (tx) => {
			const moved = await changeJob(tx, job.id, [job.state], {
				...cost,
				state: files.length ? "saving" : "done",
				message: null,
				notice: [empty, notice, message].filter(Boolean).join(" ") || null,
				progress: null,
				next: null,
				attempts: 0,
				answeredAt: now(),
				endedAt: now(),
				actAt: files.length ? now() : null,
			});
			if (!moved) return;
			if (cost.chargeAt === null) await checkPrice(tx, job, cost.charge);
			for (const [position, { url, fallbackUrl, expiresAt }] of files.entries()) {
				const links = JSON.stringify({ url, fallbackUrl });
				const sealed = storage.secrets.seal("result-link", [job.id, position], links);
				await tx.run(sql`INSERT INTO result VALUES
					(${job.id}, ${position}, ${sealed}, ${expiresAt?.getTime() ?? null}, 'pending', NULL)`);
			}
		});
		await forgetTask(job);
	}
	/** The task is over, for this job and for those it continues. */
	async function forgetTask(job: Job) {
		for (let over: Job | undefined = job; over; ) {
			requests.forget(over.id);
			const { continues }: Job = over;
			over = continues ? await storage.use((db) => readJob(db, continues)) : undefined;
		}
	}

	/** Look for an uncertain job's task by the reference that was sent with it. */
	async function lookUp(job: Job, driver: Driver) {
		const credential = await keys.credential(driver.id);
		if (!driver.find || !job.referenceField) return void (await change(job, { actAt: null }));
		const age = now() - (job.sentAt ?? job.createdAt);
		const again = { actAt: age < lookupMs ? now() + checkGap(age) : null };
		if (!credential) return void (await change(job, again));
		if (!(await mayCheck(driver, job))) return;
		let task: string | null = null;
		try {
			const context = contextFor(driver, credential.key, job, signal);
			task = await driver.find(context, job.operation, job.id);
		} catch (error) {
			if (signal.aborted) return;
			await slowDown(driver, error);
		}
		if (!task) return void (await change(job, again));
		await change(job, { state: "running", task, message: null, actAt: now() });
		note(job, "job.submit", `Found the task of an uncertain request at ${driver.name}.`, "info", {
			task,
		});
	}

	async function followCharge(job: Job, driver: Driver) {
		const age = now() - (job.endedAt ?? 0);
		const again = () =>
			storage.use((db) =>
				db.run(sql`UPDATE job SET charge_at=${now() + chargeGap(age)}
					WHERE id=${job.id} AND charge_at IS NOT NULL`),
			);
		const end = (last: Charge) =>
			storage.transaction(async (tx) => {
				const charge = latest(job, last);
				const row = await tx.get(sql`UPDATE job SET charge=${JSON.stringify(charge)}, charge_at=NULL
					WHERE id=${job.id} AND charge_at IS NOT NULL RETURNING id`);
				if (row) await checkPrice(tx, job, charge);
			});
		if (age >= chargeMs || !job.task) return end({ state: "unavailable" });
		const credential = await keys.credential(driver.id);
		if (!credential) return void (await again());
		if (!(await mayCheck(driver, job, "chargeAt"))) return;
		try {
			const context = contextFor(driver, credential.key, job, signal);
			const { charge } = await driver.status(context, job.operation, job.task);
			if (charge && charge.state !== "pending") await end(charge);
			else await again();
		} catch (error) {
			if (signal.aborted) return;
			await slowDown(driver, error);
			await again();
		}
	}

	// ── The files ──────────────────────────────────────────────────────────────────────────────────

	type Pending = { position: number; sealed: string; expiresAt: number | null };

	const saysGone = (error: unknown) =>
		error instanceof DownloadError && [401, 403, 404, 410].includes(error.status ?? 0);
	/** Whether the provider has really deleted the file. An early "not found" can still pass. */
	const isGone = (error: unknown, job: Job, { expiresAt }: Pending) =>
		saysGone(error) && now() >= (expiresAt ?? (job.endedAt ?? 0) + unstatedLinkMs);

	async function saveFile(job: Job, { position, sealed }: Pending, stop: AbortSignal) {
		const opened = storage.secrets.open("result-link", [job.id, position], sealed);
		if (!opened) throw new Error("A result link could not be read.");
		const { url, fallbackUrl } = JSON.parse(opened) as { url: string; fallbackUrl?: string };
		try {
			return await gallery.save({ job, position, url }, stop);
		} catch (error) {
			if (!fallbackUrl || stop.aborted || error instanceof DiskFull) throw error;
			return await gallery.save({ job, position, url: fallbackUrl }, stop).catch((second) => {
				// The file is gone only when both addresses say so.
				throw saysGone(second) ? error : second;
			});
		}
	}

	function whyNotSaved(error: unknown) {
		if (error instanceof DiskFull) return error.message;
		if (error instanceof FileError && error.reason === "too-large")
			return "A file is larger than 2 GB. You can open its link in the details.";
		if (error instanceof DownloadError || error instanceof FileError)
			return "A file could not be downloaded.";
		return "A file could not be written.";
	}

	async function save(job: Job, stop: AbortSignal) {
		const pending = await storage.use((db) =>
			db.all<Pending>(sql`SELECT position, sealed, expires_at AS expiresAt FROM result
				WHERE job=${job.id} AND state='pending' ORDER BY position`),
		);
		let failure: unknown;
		for (const file of pending) {
			const began = performance.now();
			try {
				const { size } = await saveFile(job, file, stop);
				const ms = Math.round(performance.now() - began);
				note(
					job,
					"job.save",
					`Saved file ${file.position + 1} (${(size / 1e6).toFixed(1)} MB).`,
					"info",
					{
						ms,
					},
				);
			} catch (error) {
				if (stop.aborted) return;
				if (isGone(error, job, file))
					await storage.use((db) =>
						db.run(
							sql`UPDATE result SET state='gone' WHERE job=${job.id} AND position=${file.position}`,
						),
					);
				else failure = error;
				const code =
					error instanceof DownloadError || error instanceof FileError ? error.reason : "";
				note(job, "job.save", `File ${file.position + 1} could not be saved.`, "warning", { code });
			}
		}
		if (failure) {
			const attempts = job.attempts + 1;
			// Space can be freed at any time.
			const wait = failure instanceof DiskFull ? 30 * second : backoff(attempts, 5 * minute);
			const message = whyNotSaved(failure);
			return void (await change(job, {
				state: "not-saved",
				attempts,
				message,
				actAt: now() + wait,
			}));
		}
		await storage.transaction(async (tx) => {
			const left = await tx.all<{ state: string }>(
				sql`SELECT state FROM result WHERE job=${job.id} AND state<>'saved'`,
			);
			// The owner asked for a deleted file again while this ran, so it goes round once more.
			if (left.some(({ state }) => state === "pending"))
				return changeJob(tx, job.id, [job.state], { actAt: now() });
			const [files, them] = left.length === 1 ? ["a file", "it"] : [`${left.length} files`, "them"];
			const deleted = `The provider deleted ${files} before Siluet could save ${them}.`;
			return changeJob(
				tx,
				job.id,
				[job.state],
				left.length
					? { state: "not-saved", paused: 1, actAt: null, message: deleted }
					: { state: "done", attempts: 0, message: null, actAt: null },
			);
		});
	}

	// ── The loop ───────────────────────────────────────────────────────────────────────────────────

	type Work = { stop: AbortController; saving: boolean; done: Promise<void> };
	const busy = new Map<string, Work>();
	/** Jobs whose step failed for a reason nobody foresaw, and when each may go on. */
	const held = new Map<string, number>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let turning: Promise<void> | undefined;
	let again = false;
	let stopping = false;
	let closed = false;
	let housekeepingAt = 0;

	async function step(job: Job, forCharge: boolean, stop: AbortSignal) {
		const driver = driverOf(job);
		if (!driver) return void held.set(job.id, now() + hour);
		if (forCharge) return followCharge(job, driver);
		switch (job.state) {
			case "uploading":
				return upload(job, driver);
			case "waiting":
				return submit(job, driver);
			case "running":
			case "needs-input":
				return check(job, driver);
			case "uncertain":
				return lookUp(job, driver);
			case "saving":
			case "not-saved":
				return save(job, stop);
		}
	}

	function begin(key: string, job: Job, forCharge: boolean) {
		const stop = new AbortController();
		const done = step(job, forCharge, AbortSignal.any([signal, stop.signal]))
			.catch(() => {
				if (stopping) return;
				held.set(key, now() + 30 * second);
				diagnostics.record({
					level: "error",
					type: "job.step",
					message: `Siluet could not go on with a job (${job.state}). It tries again.`,
					provider: job.provider,
					job: job.id,
				});
			})
			.finally(() => {
				busy.delete(key);
				wake();
			});
		busy.set(key, { stop, saving: !forCharge && isSaving(job), done });
	}
	const isSaving = ({ state }: Job) => state === "saving" || state === "not-saved";

	async function turn() {
		const time = now();
		for (const [key, until] of held) if (until <= time) held.delete(key);
		const due = await storage.use(async (db) => [
			// Files first, since their links run out. Then in the order they were sent.
			...(
				await readJobs(
					db,
					sql`act_at<=${time} AND paused=0 AND claimed_by IS NULL
					ORDER BY state NOT IN ('saving','not-saved'), created_at, position`,
				)
			).map((job) => ({ key: job.id, job, forCharge: false })),
			...(await readJobs(db, sql`charge_at<=${time} ORDER BY charge_at`)).map((job) => ({
				key: `${job.id} charge`,
				job,
				forCharge: true,
			})),
		]);
		for (const { key, job, forCharge } of due) {
			if (stopping) return;
			if (busy.has(key) || held.has(key)) continue;
			const saving = [...busy.values()].filter((work) => work.saving).length;
			if (!forCharge && isSaving(job) && saving >= maxSaving) continue;
			begin(key, job, forCharge);
		}
		if (time >= housekeepingAt) {
			housekeepingAt = time + housekeepingMs;
			await Promise.all([
				attachments.sweep(),
				uploads.sweep(),
				requests.sweep(),
				diagnostics.prune(),
			]);
		}
		const next = await storage.use((db) =>
			db.get<{ at: number | null }>(sql`SELECT min(at) AS at FROM (
				SELECT min(act_at) AS at FROM job WHERE act_at>${time} AND paused=0
				UNION ALL SELECT min(charge_at) FROM job WHERE charge_at>${time})`),
		);
		const soonest = Math.min(next?.at ?? housekeepingAt, housekeepingAt, ...held.values());
		clearTimeout(timer);
		if (!stopping) timer = setTimeout(wake, clamp(soonest - now(), 50, housekeepingMs)).unref();
	}

	/** Look for work now. Turns never overlap. */
	function wake() {
		if (stopping) return;
		if (turning) {
			again = true;
			return;
		}
		turning = turn()
			.catch(() => {
				clearTimeout(timer);
				if (!stopping) timer = setTimeout(wake, 5 * second).unref();
			})
			.finally(() => {
				turning = undefined;
				if (!again) return;
				again = false;
				wake();
			});
	}

	return {
		/** Settle what the last process left behind, then begin. */
		async start() {
			await requests.sweep();
			await storage.transaction(async (tx) => {
				for (const job of await readJobs(tx, sql`state='submitting'`)) await loseReply(tx, job);
			});
			const unsent = await storage.use((db) =>
				readJobs(db, sql`state IN ('uploading','waiting') AND request_kept=0`),
			);
			for (const job of unsent)
				await giveUpUnsent(
					job,
					"Siluet restarted before this was sent, and its prompt was not saved.",
				);
			void gallery.completePreviews().catch(() => {});
			wake();
		},
		wake,
		/** Stop working on a job that was removed. */
		drop(id: string) {
			busy.get(id)?.stop.abort();
			busy.get(`${id} charge`)?.stop.abort();
			held.delete(id);
		},
		/** Do everything that is due at the current time. */
		async settled() {
			wake();
			for (;;) {
				if (turning) await turning;
				else if (busy.size) await Promise.race([...busy.values()].map(({ done }) => done));
				else return;
			}
		},
		/** Finish what is running. A submission may still wait a while for its reply. */
		async close() {
			stopping = true;
			clearTimeout(timer);
			await turning;
			const running = Promise.all([...busy.values()].map(({ done }) => done));
			const { promise: tooLate, resolve } = Promise.withResolvers<void>();
			const timers = [
				setTimeout(() => inFlight.abort(), closeMs),
				setTimeout(resolve, closeMs + second),
			];
			await Promise.race([running, tooLate]);
			for (const late of timers) clearTimeout(late);
			closed = true;
		},
	};
}
export type Worker = ReturnType<typeof createWorker>;
