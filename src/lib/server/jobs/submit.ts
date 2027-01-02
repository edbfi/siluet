import { sql } from "drizzle-orm";
import type { Driver, DriverContext, Submitted } from "../../core/driver";
import { isObject, type Json, type JsonObject } from "../../core/json";
import type { Diagnostics } from "../diagnostics";
import { driverContext } from "../driver-context";
import type { Network } from "../net/network";
import { holdStarts, returnStart, takeStart } from "../rate-limits";
import type { Storage, Transaction } from "../storage/storage";
import { attachmentsOf } from "./attachments";
import { closeParent, releaseClaim } from "./claims";
import type { Journal } from "./journal";
import type { Preparation } from "./prepare";
import { type Quote, withheld } from "./quote";
import type { Requests } from "./requests";
import { type Changes, changeJob, type Job, readJob } from "./table";
import { backoff, checkGap, minute, second } from "./timing";
import type { Uploads } from "./uploads";

/** The request with links in place of attached files. */
function withLinks(value: Json, links: Map<string, string>): Json {
	if (typeof value === "string") return links.get(value) ?? value;
	if (Array.isArray(value)) return value.map((entry) => withLinks(entry, links));
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([name, entry]) => [name, withLinks(entry, links)]),
	);
}

/** The one request of a job that may cost money. It is never repeated while its outcome is unknown. */
export function createSubmission({
	storage,
	requests,
	uploads,
	diagnostics,
	network,
	journal,
	quote,
	preparation,
	now,
	maySubmit,
	signal,
	replies,
	closed,
}: {
	storage: Storage;
	requests: Pick<Requests, "inTurn" | "forget">;
	uploads: Pick<Uploads, "link">;
	diagnostics: Diagnostics;
	network?: Network;
	journal: Journal;
	quote: Quote;
	preparation: Preparation;
	now: () => number;
	/** Whether there is time left to wait for the answer. */
	maySubmit: () => boolean;
	/** Aborts when Siluet stops, after which nothing more is sent. */
	signal: AbortSignal;
	/** Aborts when Siluet stops waiting for a reply, which is later, since a lost one cannot be repeated. */
	replies: AbortSignal;
	/** Aborts when nothing can be recorded any more. */
	closed: AbortSignal;
}) {
	const { note } = journal;

	/** Record a state that must not be lost, however long the disk refuses it. */
	async function recordSurely(work: () => Promise<unknown>) {
		for (;;)
			try {
				return void (await work());
			} catch (error) {
				if (closed.aborted) throw error;
				await Bun.sleep(second);
			}
	}

	async function submit(job: Job, driver: Driver) {
		const go = await preparation.ready(job, driver);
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
		// The preparation can have taken long, or the computer slept.
		if (!claimed || signal.aborted || !maySubmit()) {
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
		const context = driverContext(driver, {
			key,
			signal: replies,
			network,
			diagnostics,
			job: job.id,
		});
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
		const words = await quote(job, outcome.message, key);
		if (outcome.outcome === "refused") {
			const { retryAfterMs } = outcome;
			const { text: code } = await quote(job, outcome.code, key);
			const facts = { ms, code, text: words.text };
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
			const shown = code && /^[\w.:-]{1,80}$/.test(code) ? ` (${code})` : "";
			const message = await words.store(
				"message",
				(text) => text ?? `${name} refused the request${shown}. ${withheld}`,
			);
			await settle(
				{
					state: "failed",
					actAt: null,
					endedAt: now(),
					message,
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
		note(job, "job.submit", `The answer of ${name} was lost.`, "warning", { ms, text: words.text });
		await storage.transaction((tx) => loseReply(tx, job, driver));
	}

	/** Nobody knows whether the request arrived. It is never sent again. */
	async function loseReply(tx: Transaction, job: Job, driver: Driver | undefined) {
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
		const canFind = !!job.referenceField && !!driver?.find;
		await changeJob(tx, job.id, ["submitting"], {
			state: "uncertain",
			message: null,
			actAt: canFind ? now() + checkGap(0) : null,
		});
	}

	return { submit, loseReply };
}
