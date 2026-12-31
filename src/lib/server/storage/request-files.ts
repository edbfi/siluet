import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { syncDirectory } from "./directory-sync";
import { DirectoryError } from "./private-directory";
import type { Secrets } from "./secrets";

/** What is kept of a job: its request, and what the provider said that may quote a request. */
type Kind = "request" | "message";
const ends = { request: ".sealed", message: ".message" } as const satisfies Record<Kind, string>;
const plainEnd = ".json";
const folderOf = (directory: string) => join(directory, "requests");
const namesIn = (folder: string) =>
	readdir(folder).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});

/** Put a sealed file in place, whole or not at all. The caller flushes the folder. */
async function writeSealed(
	folder: string,
	secrets: Secrets,
	kind: Kind,
	job: string,
	text: string,
) {
	const path = join(folder, job + ends[kind]);
	const partial = `${path}.partial`;
	const file = await open(partial, "w", 0o600);
	try {
		await file.writeFile(secrets.seal(kind, [job], text));
		await file.sync();
	} finally {
		await file.close();
	}
	await rename(partial, path);
}

/** The saved requests and messages of jobs, each sealed in a file of its own and bound to its job. */
export async function openRequestFiles(directory: string, secrets: Secrets) {
	const folder = folderOf(directory);
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pathOf = (kind: Kind, job: string) => join(folder, job + ends[kind]);
	const jobsIn = (names: string[], kind: Kind) =>
		names
			.filter((name) => name.endsWith(ends[kind]))
			.map((name) => name.slice(0, -ends[kind].length));
	return {
		write: (kind: Kind, job: string, text: string) => writeSealed(folder, secrets, kind, job, text),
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
			for (const each of [path, `${path}.partial`]) await rm(each, { force: true }).catch(() => {});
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

const plainIn = (names: string[]) =>
	names.filter((name) => name.endsWith(plainEnd)).map((name) => name.slice(0, -plainEnd.length));
/** The jobs whose requests Siluet 0.1.0 saved as plain text and that are not sealed yet. */
export const plainRequests = async (directory: string) =>
	plainIn(await namesIn(folderOf(directory)));

/**
 * Seal what Siluet 0.1.0 saved as plain text. Every sealed file is safely on the disk before any
 * plain one is deleted, so this can stop anywhere and run again.
 */
export async function sealPlainRequests(directory: string, secrets: Secrets) {
	const folder = folderOf(directory);
	const names = await namesIn(folder);
	const jobs = plainIn(names);
	for (const job of jobs) {
		const path = join(folder, job + plainEnd);
		const text = await readFile(path, "utf8").catch(() => {
			throw new DirectoryError(
				`Siluet could not read ${path} to encrypt it. Check the file, or move it elsewhere, then start again.`,
			);
		});
		await writeSealed(folder, secrets, "request", job, text);
	}
	if (jobs.length) await syncDirectory(folder);
	const plain = names.filter(
		(name) => name.endsWith(plainEnd) || name.endsWith(`${plainEnd}.partial`),
	);
	for (const name of plain) await rm(join(folder, name), { force: true });
	if (plain.length) await syncDirectory(folder);
}
