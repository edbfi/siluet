import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { JsonObject } from "../../core/json";
import { readPreference, writePreference } from "../preferences";
import { syncDirectory } from "../storage/directory-sync";
import type { Storage } from "../storage/storage";
import type { Job } from "./table";

/**
 * What the owner asked for, apart from the database because deleted text stays readable in its file.
 * With "Save prompts" on, each job has one private file. With it off, requests exist in memory only.
 */
export async function createRequests(storage: Storage) {
	const folder = join(storage.directory, "requests");
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const memory = new Map<string, JsonObject>();
	const pathOf = (job: string) => join(folder, `${job}.json`);

	// One at a time, so nothing is written after the setting that forbids it.
	let tail: Promise<unknown> = Promise.resolve();
	function inTurn<T>(work: () => Promise<T>) {
		const result = tail.then(work);
		tail = result.catch(() => {});
		return result;
	}

	async function writeRequest(job: string, input: JsonObject) {
		const partial = `${pathOf(job)}.partial`;
		const file = await open(partial, "w", 0o600);
		try {
			await file.writeFile(JSON.stringify(input));
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(partial, pathOf(job));
	}
	const readRequest = (job: string) =>
		readFile(pathOf(job), "utf8")
			.then((text) => JSON.parse(text) as JsonObject)
			.catch(() => null);

	/** Delete every file that no job wants. The database says which, so a failure is tried again. */
	async function sweep() {
		const names = await readdir(folder);
		if (!names.length) return;
		const kept = await storage.use((db) =>
			db.all<{ id: string }>(sql`SELECT id FROM job WHERE request_kept=1`),
		);
		const wanted = new Set(kept.map(({ id }) => `${id}.json`));
		const unwanted = names.filter((name) => !wanted.has(name));
		for (const name of unwanted) await rm(join(folder, name), { force: true }).catch(() => {});
		if (unwanted.length) await syncDirectory(folder);
	}

	return {
		/**
		 * Run `work` while "Save prompts" cannot change, so a provider's words are stored under the
		 * setting they were compared under.
		 */
		inTurn,
		/** Keep requests while `record` commits their jobs. If that fails, they are forgotten again. */
		publish: <T>(inputs: Map<string, JsonObject>, record: (kept: boolean) => Promise<T>) =>
			inTurn(async () => {
				const kept = await storage.use((db) => readPreference(db, "savePrompts"));
				try {
					for (const [job, input] of inputs)
						if (kept) await writeRequest(job, input);
						else memory.set(job, input);
					if (kept) await syncDirectory(folder);
					return await record(kept);
				} catch (error) {
					for (const job of inputs.keys()) {
						memory.delete(job);
						await rm(pathOf(job), { force: true }).catch(() => {});
						await rm(`${pathOf(job)}.partial`, { force: true }).catch(() => {});
					}
					throw error;
				}
			}),
		/** The request of a job that is still under way, or null when it is gone. */
		async read({ id, requestKept }: Pick<Job, "id" | "requestKept">) {
			// Looked for in memory again, since it moves there when the owner stops saving prompts.
			return (
				memory.get(id) ?? (requestKept ? await readRequest(id) : null) ?? memory.get(id) ?? null
			);
		},
		/** The request the owner chose to keep. */
		readKept: async ({ id, requestKept }: Pick<Job, "id" | "requestKept">) =>
			requestKept ? readRequest(id) : null,
		/** The job has ended, so a request that was not saved is no longer needed. */
		forget: (job: string) => void memory.delete(job),
		/** Delete what belongs to jobs that were removed. */
		sweep: () => inTurn(sweep),
		savePrompts: (value: boolean) =>
			inTurn(async () => {
				if (!value) {
					const open = await storage.use((db) =>
						db.all<{ id: string }>(
							sql`SELECT id FROM job WHERE request_kept=1 AND ended_at IS NULL`,
						),
					);
					for (const { id } of open) {
						const input = await readRequest(id);
						if (input) memory.set(id, input);
					}
				}
				await storage.transaction(async (tx) => {
					await writePreference(tx, "savePrompts", value);
					if (!value) await tx.run(sql`UPDATE job SET request_kept=0`);
				});
				if (!value) await sweep();
			}),
	};
}
export type Requests = Awaited<ReturnType<typeof createRequests>>;
