import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Secrets } from "../crypto/seal";
import { syncDirectory } from "./directory-sync";

/** What is kept of a job: its request, and what the provider said that may quote a request. */
type Kind = "request" | "message";
const ends = { request: ".sealed", message: ".message" } as const satisfies Record<Kind, string>;

/** The saved requests and messages of jobs, each sealed in a file of its own and bound to its job. */
export async function openRequestFiles(directory: string, secrets: Secrets) {
	const folder = join(directory, "requests");
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pathOf = (kind: Kind, job: string) => join(folder, job + ends[kind]);
	const jobsIn = (names: string[], kind: Kind) =>
		names
			.filter((name) => name.endsWith(ends[kind]))
			.map((name) => name.slice(0, -ends[kind].length));
	return {
		/** Put a sealed file in place, whole or not at all. The caller flushes the folder. */
		async write(kind: Kind, job: string, text: string) {
			const path = pathOf(kind, job);
			const partial = `${path}.partial`;
			const sealed = secrets.seal(kind, [job], text);
			const file = await open(partial, "w", 0o600);
			try {
				await file.writeFile(sealed);
				await file.sync();
			} finally {
				await file.close();
			}
			await rename(partial, path);
			return sealed.length;
		},
		/**
		 * Null when the file is gone, damaged, another job's, or sealed with a key that was lost. Fails
		 * when it is there and may be readable later.
		 */
		read: (kind: Kind, job: string) =>
			readFile(pathOf(kind, job), "utf8").then(
				(sealed) => secrets.open(kind, [job], sealed),
				(error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT") return null;
					throw error;
				},
			),
		flush: () => syncDirectory(folder),
		/** How many jobs have a file of either kind. */
		async count() {
			const names = await readdir(folder);
			return new Set([...jobsIn(names, "request"), ...jobsIn(names, "message")]).size;
		},
		async remove(kind: Kind, job: string) {
			const path = pathOf(kind, job);
			for (const each of [path, `${path}.partial`]) await rm(each, { force: true });
		},
		/**
		 * Delete every file but the requests of these jobs and the messages that `isWanted` accepts, given
		 * the jobs whose requests are there. Says whether all of them are gone.
		 */
		async keepOnly(
			jobs: () => Promise<Set<string>>,
			isWanted: (job: string, kept: Set<string>) => Promise<boolean>,
		) {
			const names = await readdir(folder);
			if (!names.length) return true;
			const kept = (await jobs()).intersection(new Set(jobsIn(names, "request")));
			const wanted = new Set([...kept].map((job) => job + ends.request));
			for (const job of jobsIn(names, "message"))
				if (await isWanted(job, kept)) wanted.add(job + ends.message);
			const unwanted = names.filter((name) => !wanted.has(name));
			let gone = true;
			for (const name of unwanted)
				await rm(join(folder, name), { force: true }).catch(() => {
					gone = false;
				});
			if (unwanted.length) await syncDirectory(folder);
			return gone;
		},
	};
}
