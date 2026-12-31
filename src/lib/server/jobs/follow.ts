import { sql } from "drizzle-orm";
import { type Driver, ProviderError, type TaskState } from "../../core/driver";
import type { ProviderKeys } from "../provider-keys";
import type { Storage } from "../storage/storage";
import { chargeChanges, latestCharge } from "./charges";
import type { Journal } from "./journal";
import { checkPrice } from "./price-check";
import { type Quote, withheld } from "./quote";
import type { Requests } from "./requests";
import { sealLinks } from "./result-links";
import type { StatusRequests } from "./status-requests";
import { changeJob, type Job, readJob } from "./table";
import { checkGap, hour, minute, second } from "./timing";

/** How long an uncertain job is looked up by its reference. */
const lookupMs = hour;
/** How long a task may go on asking for an answer it was sent. */
const lingerMs = 15 * minute;

/** The task at the provider, from its ID until the links to its files are stored. */
export function createFollowing({
	storage,
	keys,
	requests,
	journal,
	quote,
	status,
	now,
	signal,
}: {
	storage: Storage;
	keys: Pick<ProviderKeys, "credential">;
	requests: Requests;
	journal: Journal;
	quote: Quote;
	status: StatusRequests;
	now: () => number;
	signal: AbortSignal;
}) {
	const { change, note } = journal;

	const silence = (driver: Driver) =>
		`${driver.name} has not answered about this task. Siluet keeps asking.`;

	async function check(job: Job, driver: Driver) {
		const gap = checkGap(now() - (job.sentAt ?? job.createdAt));
		const credential = await keys.credential(driver.id);
		if (!credential || !job.task) {
			const message = `Siluet has no ${driver.name} key. Add one in Settings to follow this task.`;
			return void (await change(job, { actAt: now() + 30 * second, message }));
		}
		if (!(await status.mayCheck(driver, job))) return;
		let task: TaskState;
		try {
			const context = status.contextFor(driver, credential.key, job);
			task = await driver.status(context, job.operation, job.task);
		} catch (error) {
			if (signal.aborted) return;
			await status.slowDown(driver, error);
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
		// Never the time of an earlier answer, since a sealed message is told apart by it.
		const answeredAt = Math.max(now(), (job.answeredAt ?? 0) + 1);
		const words = await quote(job, task.message, key, answeredAt);
		const seen = {
			answeredAt,
			progress: task.progress ?? null,
			...(task.charge?.state === "settled" ? { charge: latestCharge(job, task.charge) } : {}),
		};
		if (task.state === "finished") return finished(job, driver, task, words, answeredAt);
		if (task.state === "failed") {
			const reason = task.message
				? `${driver.name} reported a failure. ${withheld}`
				: `${driver.name} reported a failure without a reason.`;
			await change(job, {
				...seen,
				...chargeChanges(job, task.charge, now()),
				state: "failed",
				message: await words.store("message", (text) => text ?? reason),
				actAt: null,
				endedAt: now(),
			});
			note(job, "job.check", `A task at ${driver.name} failed.`, "warning", {
				task: job.task ?? undefined,
				text: words.text,
			});
			return forgetTask(job);
		}
		if (task.state === "needs-input" && !isLingering(job, task.operation)) {
			const { operation, input, label } = task;
			const next = { operation, input };
			return void (await change(job, {
				...seen,
				state: "needs-input",
				message: await words.store("message", (text) => text ?? label),
				next,
				actAt: now() + 30 * second,
			}));
		}
		const message = await words.store("message", (text) => text ?? null);
		await change(job, { ...seen, state: "running", message, next: null, actAt: now() + gap });
	}

	/**
	 * For a moment after a task got what it asked for, it still asks. If it goes on asking, the answer
	 * never arrived, and the owner can give it again.
	 */
	const isLingering = (job: Job, asksFor: string) =>
		job.operation === asksFor && now() - (job.sentAt ?? job.createdAt) < lingerMs;

	/** Every link is stored in the transaction that records the end, before any file is fetched. */
	async function finished(
		job: Job,
		driver: Driver,
		{ files, notice, charge }: Extract<TaskState, { state: "finished" }>,
		words: Awaited<ReturnType<Quote>>,
		answeredAt: number,
	) {
		const empty = files.length ? null : `${driver.name} returned no file.`;
		const at = now();
		const cost = chargeChanges(job, charge, at);
		const said = await words.store(
			"notice",
			(text) => [empty, notice, text].filter(Boolean).join(" ") || null,
		);
		await storage.transaction(async (tx) => {
			const moved = await changeJob(tx, job.id, [job.state], {
				...cost,
				state: files.length ? "saving" : "done",
				message: null,
				notice: said,
				progress: null,
				next: null,
				attempts: 0,
				answeredAt,
				// Only an answer after the end tells `save.ts` that links were renewed.
				endedAt: Math.max(at, answeredAt),
				actAt: files.length ? at : null,
			});
			if (!moved) return;
			if (cost.chargeAt === null) await checkPrice(tx, job, cost.charge);
			for (const [position, { expiresAt, ...links }] of files.entries()) {
				const sealed = sealLinks(storage, job.id, position, links);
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
		if (!(await status.mayCheck(driver, job))) return;
		let task: string | null = null;
		try {
			const context = status.contextFor(driver, credential.key, job);
			task = await driver.find(context, job.operation, job.id);
		} catch (error) {
			if (signal.aborted) return;
			await status.slowDown(driver, error);
		}
		if (!task) return void (await change(job, again));
		await change(job, { state: "running", task, message: null, actAt: now() });
		note(job, "job.submit", `Found the task of an uncertain request at ${driver.name}.`, "info", {
			task,
		});
	}

	/**
	 * Ask for the links of a finished task again, when stored ones do not open. This never runs the
	 * task again. Null when they were replaced, have to wait or are not wanted now, and otherwise why
	 * not: `passing` when asking again later can help without the owner.
	 */
	async function renewLinks(job: Job, driver: Driver, stop: AbortSignal) {
		const { name } = driver;
		const refuse = (reason: string, passing = false) => ({
			passing,
			message: `Siluet cannot open the links to the files that are not saved, because its key file was replaced. ${reason}`,
		});
		const credential = await keys.credential(driver.id);
		if (!credential)
			return refuse(`Add your ${name} key in Settings, then choose Save now to get new links.`);
		const none = refuse(
			`${name} gave no new links to these files. Check that your key is from the same account, then choose Save now to ask again.`,
		);
		if (!job.task) return none;
		if (!(await status.mayCheck(driver, job))) return null;
		let task: TaskState;
		try {
			const context = status.contextFor(driver, credential.key, job);
			task = await driver.status(context, job.operation, job.task);
		} catch (error) {
			await status.slowDown(driver, error);
			if (stop.aborted) return null;
			note(job, "job.save", `Siluet could not ask ${name} for new links.`, "warning");
			const reason = error instanceof ProviderError ? error.reason : "unavailable";
			if (reason === "refused") return none;
			return reason === "unauthorized"
				? refuse(
						`${name} did not accept your key. Check it in Settings, then choose Save now to get new links.`,
					)
				: refuse(`${name} has not answered. Choose Save now to ask again.`, true);
		}
		const files = task.state === "finished" ? task.files : [];
		const renewed = await storage.transaction(async (tx) => {
			const known = await tx.all<{ state: string }>(
				sql`SELECT state FROM result WHERE job=${job.id}`,
			);
			// With another number of files, nobody can tell which is which.
			if (files.length !== known.length) return false;
			// Also for saved files, so the details link to every file, and for those that were gone.
			for (const [position, { expiresAt, ...links }] of files.entries())
				await tx.run(sql`UPDATE result SET sealed=${sealLinks(storage, job.id, position, links)},
					expires_at=${expiresAt?.getTime() ?? null}, state=iif(state='gone', 'pending', state)
					WHERE job=${job.id} AND position=${position}`);
			// These can be in another order. An answer after the end tells `save.ts` to look out for the
			// files that are already saved, so it is after the end even if the clock was set back.
			const isPartlySaved = known.some(({ state }) => state === "saved");
			const answeredAt = Math.max(now(), (job.endedAt ?? 0) + 1);
			return changeJob(tx, job.id, [job.state], {
				state: "saving",
				message: null,
				...(isPartlySaved ? { answeredAt } : {}),
			});
		});
		if (stop.aborted) return null;
		if (renewed) note(job, "job.save", `${name} gave new links to the files.`);
		else note(job, "job.save", `${name} gave no new links to the files.`, "warning");
		return renewed ? null : none;
	}

	return { check, lookUp, renewLinks };
}
export type Following = ReturnType<typeof createFollowing>;
