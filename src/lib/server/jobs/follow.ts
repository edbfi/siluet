import { sql } from "drizzle-orm";
import type { Driver, TaskState } from "../../core/driver";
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
	requests,
	journal,
	quote,
	status,
	now,
}: {
	storage: Storage;
	requests: Pick<Requests, "inTurn" | "forget">;
	journal: Journal;
	quote: Quote;
	status: StatusRequests;
	now: () => number;
}) {
	const { change, note } = journal;

	const silence = (driver: Driver) =>
		`${driver.name} has not answered about this task. Siluet keeps asking.`;

	async function check(job: Job, driver: Driver) {
		const gap = checkGap(now() - (job.sentAt ?? job.createdAt));
		const id = job.task;
		if (!id) throw new Error("Cannot follow a job without a task ID.");
		const reply = await status(job, driver, "task", (context) =>
			driver.status(context, job.operation, id),
		);
		if (!reply) return;
		if (reply.outcome === "no-key") {
			const message = `Siluet has no ${driver.name} key. Add one in Settings to follow this task.`;
			return void (await change(job, { actAt: now() + 30 * second, message }));
		}
		if (reply.outcome !== "answered") {
			const message =
				reply.outcome === "unauthorized"
					? `${driver.name} did not accept your key. Check it in Settings to follow this task.`
					: silence(driver);
			// Once for each silence, however long it lasts.
			if (message !== job.message)
				note(job, "job.check", `Siluet could not check a task at ${driver.name}.`, "warning");
			return void (await change(job, { actAt: now() + gap, message }));
		}
		const { answer: task, key } = reply;
		if (task.state === "missing") {
			const message = `${driver.name} does not know this task right now. Siluet keeps asking.`;
			return void (await change(job, { actAt: now() + 30 * second, message }));
		}
		await requests.inTurn(() => answered(job, driver, task, key));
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
				endedAt: at,
				actAt: files.length ? at : null,
			});
			if (!moved) return;
			if (cost.chargeAt === null) await checkPrice(tx, job, cost.charge);
			for (const [position, { expiresAt, ...links }] of files.entries()) {
				const sealed = sealLinks(storage, job.id, position, links);
				await tx.run(sql`INSERT INTO result VALUES
					(${job.id}, ${position}, ${sealed}, ${expiresAt?.getTime() ?? null}, 'pending')`);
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
		const find = driver.find?.bind(driver);
		if (!find || !job.referenceField) return void (await change(job, { actAt: null }));
		const age = now() - (job.sentAt ?? job.createdAt);
		const again = { actAt: age < lookupMs ? now() + checkGap(age) : null };
		const reply = await status(job, driver, "task", (context) =>
			find(context, job.operation, job.id),
		);
		if (!reply) return;
		if (reply.outcome !== "answered" || !reply.answer) return void (await change(job, again));
		const task = reply.answer;
		await change(job, { state: "running", task, message: null, actAt: now() });
		note(job, "job.submit", `Found the task of an uncertain request at ${driver.name}.`, "info", {
			task,
		});
	}

	return { check, lookUp };
}
