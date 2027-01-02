import { sql } from "drizzle-orm";
import { isObject, type JsonObject } from "../../core/json";
import { promptLine } from "../../core/prompt-line";
import { oneAtATime } from "../one-at-a-time";
import { readPreference, writePreference } from "../preferences";
import { openRequestFiles } from "../storage/request-files";
import { list } from "../storage/sql";
import type { Connection, Storage } from "../storage/storage";
import type { Job } from "./table";

/** What a page shows in place of a job's stored text, which leaves out what may quote a request. */
export type Message = {
	column: "message" | "notice";
	/** The stored text and answer it belongs to. Once the job has others, this message is over. */
	stored: string | null;
	answeredAt: number | null;
	shown: string;
	/** Every job whose request it may quote. It is kept only as long as all their requests are. */
	jobs: string[];
};

/**
 * What the owner asked for, apart from the database because deleted text stays readable in its file.
 * With "Save prompts" on, each job has a sealed file, and another one for a message that may quote it.
 * With it off, requests exist in memory only.
 */
export async function createRequests(storage: Storage) {
	const files = await openRequestFiles(storage.directory, storage.secrets);
	const memory = new Map<string, JsonObject>();
	let deletion = crypto.randomUUID();

	// One at a time, so nothing is written after the setting that forbids it.
	const inTurn = oneAtATime();
	const invalidate = () => {
		deletion = crypto.randomUUID();
	};
	// Reconcile once at open. Only a failed deletion needs another pass over the folder.
	let needsSweep = true;
	function retryLater() {
		needsSweep = true;
	}

	// Rebuilt from the sealed messages at open. Neither quoted words nor their sources need
	// a database index, and deleting a batch of requests need not open every message.
	const quotedBy = new Map<string, Set<string>>();
	const sources = new Map<string, string[]>();
	function index(job: string, message: Message | null) {
		for (const source of sources.get(job) ?? []) {
			const jobs = quotedBy.get(source);
			jobs?.delete(job);
			if (!jobs?.size) quotedBy.delete(source);
		}
		sources.delete(job);
		if (!message) return;
		sources.set(job, message.jobs);
		for (const source of message.jobs) {
			const jobs = quotedBy.get(source) ?? new Set<string>();
			jobs.add(job);
			quotedBy.set(source, jobs);
		}
	}

	/** Null when it is lost for good. Fails when it may be readable later. */
	async function openRequest(job: string) {
		const text = await files.read("request", job);
		try {
			const input: unknown = JSON.parse(text ?? "null");
			return isObject(input) ? input : null;
		} catch {
			return null;
		}
	}
	/** Null also when it cannot be read now, so pages treat its job as one that was not saved. */
	const readRequest = (job: string) => openRequest(job).catch(() => null);

	/** The jobs whose requests are saved, all of them or those that meet a condition. */
	async function keptJobs(db: Pick<Connection, "all">, where = sql`1`) {
		const rows = await db.all<{ id: string }>(
			sql`SELECT id FROM job WHERE request_kept=1 AND ${where}`,
		);
		return new Set(rows.map(({ id }) => id));
	}
	async function readMessage(job: string) {
		const text = await files.read("message", job).catch(() => null);
		return text === null ? null : (JSON.parse(text) as Message);
	}
	const isAllowed = ({ jobs }: Message, kept: Set<string>) => jobs.every((job) => kept.has(job));

	/** Delete every file that no job wants. The database says which, so a failure is tried again. */
	async function sweep() {
		needsSweep = true;
		const seen = new Set<string>();
		const done = await files.keepOnly(
			() => storage.use((db) => keptJobs(db)),
			async (job, kept) => {
				const message = kept.has(job) ? await readMessage(job) : null;
				if (!message || !isAllowed(message, kept)) return false;
				seen.add(job);
				index(job, message);
				return true;
			},
		);
		if (done) for (const job of sources.keys()) if (!seen.has(job)) index(job, null);
		needsSweep = !done;
		return done;
	}

	async function erase(jobs: string[]) {
		const messages = new Set(jobs);
		for (const id of jobs) for (const job of quotedBy.get(id) ?? []) messages.add(job);
		for (const job of messages) {
			await files.remove("message", job);
			index(job, null);
		}
		for (const job of jobs) await files.remove("request", job);
		await files.flush();
	}

	return {
		/**
		 * Run `work` while "Save prompts" cannot change, so a provider's words are stored under the
		 * setting they were compared under.
		 */
		inTurn,
		/** A failure or a duplicate Send (null) leaves no job for these new requests. */
		publish: <T>(
			inputs: Map<string, JsonObject>,
			record: (kept: boolean, sizes: Map<string, number>) => Promise<T>,
		) =>
			inTurn(async () => {
				const kept = await storage.use((db) => readPreference(db, "savePrompts"));
				const sizes = new Map<string, number>();
				let recorded = false;
				try {
					for (const [job, input] of inputs)
						if (kept) sizes.set(job, await files.write("request", job, JSON.stringify(input)));
						else memory.set(job, input);
					if (kept) await files.flush();
					const result = await record(kept, sizes);
					recorded = result !== null;
					return result;
				} finally {
					if (!recorded)
						for (const job of inputs.keys()) {
							memory.delete(job);
							if (kept) await files.remove("request", job).catch(retryLater);
						}
				}
			}),
		/** The request of a job that is still under way, or null when it is gone. */
		async read({ id, requestKept }: Pick<Job, "id" | "requestKept">) {
			// Looked for in memory again, since it moves there when the owner stops saving prompts.
			return (
				memory.get(id) ?? (requestKept ? await readRequest(id) : null) ?? memory.get(id) ?? null
			);
		},
		/** The request of a job that is still to be sent. Null only when the job has to be given up. */
		readToSend: async ({ id, requestKept }: Pick<Job, "id" | "requestKept">) =>
			memory.get(id) ?? (requestKept ? await openRequest(id) : null) ?? memory.get(id) ?? null,
		/** The request the owner chose to keep. */
		readKept: async ({ id, requestKept }: Pick<Job, "id" | "requestKept">) =>
			requestKept ? readRequest(id) : null,
		/** The first line of each saved prompt, by job, for pages that name jobs. */
		async lines(jobs: readonly string[]) {
			const lines = new Map<string, string>();
			if (!jobs.length) return lines;
			const kept = await storage.use((db) =>
				keptJobs(db, sql`id IN (${list([...new Set(jobs)])})`),
			);
			await Promise.all(
				[...kept].map(async (id) => {
					const input = await readRequest(id);
					const line = input && promptLine(input);
					if (line) lines.set(id, line);
				}),
			);
			return lines;
		},
		/**
		 * Keep a job's message, or null when its stored text says it all. It comes before that text and
		 * in the same turn. One that cannot be written is left out, and pages show the stored text.
		 */
		async keepMessage(job: string, message: Message | null) {
			try {
				if (!message) {
					await files.remove("message", job);
					return index(job, null);
				}
				await files.write("message", job, JSON.stringify(message));
				index(job, message);
				await files.flush();
			} catch {
				await files.remove("message", job).catch(retryLater);
			}
		},
		/** These jobs with their messages, for pages. */
		async withMessages(db: Pick<Connection, "all">, jobs: Job[]): Promise<Job[]> {
			const read = await Promise.all(
				jobs.map(({ id, requestKept }) => (requestKept ? readMessage(id) : null)),
			);
			const quoted = read.flatMap((message) => message?.jobs ?? []);
			if (!quoted.length) return jobs;
			const kept = await keptJobs(db, sql`id IN (${list([...new Set(quoted)])})`);
			return jobs.map((job, at) => {
				const message = read[at];
				return message &&
					isAllowed(message, kept) &&
					job[message.column] === message.stored &&
					job.answeredAt === message.answeredAt
					? { ...job, [message.column]: message.shown }
					: job;
			});
		},
		/** How many jobs have a saved request or message, also one that could not be deleted. */
		count: files.count,
		/** Another value once saved requests were deleted, so open pages stop showing them. */
		deletion: () => deletion,
		/** The job has ended, so a request that was not saved is no longer needed. */
		forget: (job: string) => void memory.delete(job),
		/** The owner removed this job. */
		async remove({ id, requestKept }: Pick<Job, "id" | "requestKept">) {
			memory.delete(id);
			if (!requestKept) return;
			invalidate();
			await inTurn(() => erase([id])).catch(retryLater);
		},
		/** A batch of finished jobs. No reply may write a new quotation during deletion. */
		expire: (jobs: string[]) =>
			inTurn(async () => {
				if (!jobs.length) return;
				try {
					await erase(jobs);
					await storage.use((db) =>
						db.run(sql`UPDATE job SET request_kept=0, request_bytes=0
					WHERE id IN (${list(jobs)})`),
					);
				} finally {
					invalidate();
				}
			}),
		/** Delete what belongs to no job. */
		sweep: () => inTurn(async () => !needsSweep || sweep()),
		/** Turning it off deletes every saved request, also when it was off already. */
		savePrompts: (value: boolean) =>
			inTurn(async () => {
				if (value) return storage.transaction((tx) => writePreference(tx, "savePrompts", true));
				const readOpen = (db: Pick<Connection, "all">) => keptJobs(db, sql`ended_at IS NULL`);
				const moved = await storage.use(readOpen);
				for (const id of moved) {
					const input = await readRequest(id);
					if (input) memory.set(id, input);
				}
				const open = await storage.transaction(async (tx) => {
					const open = await readOpen(tx);
					await writePreference(tx, "savePrompts", false);
					await tx.run(sql`UPDATE job SET request_kept=0, request_bytes=0`);
					return open;
				});
				// One that ended while they were read has already been forgotten, and nothing does it again.
				for (const id of moved) if (!open.has(id)) memory.delete(id);
				// Not before: a page that reads its jobs because of this must no longer find any.
				invalidate();
				// Nothing uses such a file any more, but the owner is not told that it is gone.
				if (!(await sweep())) throw new Error("A saved request could not be deleted.");
			}),
	};
}
export type Requests = Awaited<ReturnType<typeof createRequests>>;
