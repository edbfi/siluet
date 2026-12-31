import { type Driver, ProviderError } from "../../core/driver";
import type { ProviderKeys } from "../provider-keys";
import type { Storage } from "../storage/storage";
import { type Attachments, attachmentsOf } from "./attachments";
import { releaseClaim } from "./claims";
import type { Journal } from "./journal";
import type { Quote } from "./quote";
import type { Requests } from "./requests";
import { changeJob, type Job } from "./table";
import { backoff, minute, second } from "./timing";
import { FileGone, Later, type Uploads } from "./uploads";

/** How long the page has to deliver a file that a job waits for. */
const arrivalMs = 10 * minute;
/** Failed tries before an upload waits for the owner. */
const uploadTries = 5;

/** Before anything is sent: whether a job can go on, and its files at the provider. */
export function createPreparation({
	storage,
	keys,
	requests,
	attachments,
	uploads,
	journal,
	quote,
	now,
	signal,
}: {
	storage: Storage;
	keys: Pick<ProviderKeys, "credential">;
	requests: Requests;
	attachments: Attachments;
	uploads: Uploads;
	journal: Journal;
	quote: Quote;
	now: () => number;
	signal: AbortSignal;
}) {
	const { change, note } = journal;

	async function giveUpUnsent(job: Job, message: string) {
		await storage.transaction(async (tx) => {
			const ended = { state: "not-sent", message, paused: 0, actAt: null, endedAt: now() } as const;
			if (await changeJob(tx, job.id, ["uploading", "waiting"], ended))
				await releaseClaim(tx, job, now());
		});
		requests.forget(job.id);
	}
	/** Give up a job whose request was held only in memory before a restart, or cannot be read. */
	const giveUpForgotten = (job: Job) =>
		giveUpUnsent(
			job,
			job.requestKept
				? "This was not sent, because its saved prompt cannot be read."
				: "Siluet restarted before this was sent, and its prompt is no longer here.",
		);
	const pause = (job: Job, message: string) => change(job, { paused: 1, actAt: null, message });

	/** What an unsent job needs to go on, or null after noting why it cannot. */
	async function ready(job: Job, driver: Driver) {
		const input = await requests.readToSend(job);
		if (!input) {
			await giveUpForgotten(job);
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
		const words = await quote(job, error.message, key);
		const attempts = job.attempts + 1;
		note(job, "job.upload", `${driver.name} did not take a file.`, "warning", { text: words.text });
		if (error.reason === "throttled") return void (await change(job, { actAt: now() + second }));
		const reason = await words.store(
			"message",
			(text) => `${driver.name} did not take a file${text ? `: ${text}` : "."}`,
		);
		if (error.reason !== "unavailable" || attempts >= uploadTries)
			return void (await change(job, { paused: 1, attempts, actAt: null, message: reason }));
		await change(job, { attempts, actAt: now() + backoff(attempts, minute), message: reason });
	}

	return { giveUpForgotten, ready, upload };
}
export type Preparation = ReturnType<typeof createPreparation>;
