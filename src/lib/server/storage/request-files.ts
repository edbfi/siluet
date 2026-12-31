import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { syncDirectory } from "./directory-sync";
import { DirectoryError } from "./private-directory";
import type { Secrets } from "./secrets";

const sealedEnd = ".sealed";
const plainEnd = ".json";
const folderOf = (directory: string) => join(directory, "requests");
const namesIn = (folder: string) =>
	readdir(folder).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});

/** Put a sealed request in place, whole or not at all. The caller flushes the folder. */
async function writeSealed(folder: string, secrets: Secrets, job: string, text: string) {
	const path = join(folder, job + sealedEnd);
	const partial = `${path}.partial`;
	const file = await open(partial, "w", 0o600);
	try {
		await file.writeFile(secrets.seal("request", [job], text));
		await file.sync();
	} finally {
		await file.close();
	}
	await rename(partial, path);
}

/** The saved requests of jobs, each sealed in a file of its own and bound to its job. */
export async function openRequestFiles(directory: string, secrets: Secrets) {
	const folder = folderOf(directory);
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pathOf = (job: string) => join(folder, job + sealedEnd);
	return {
		write: (job: string, text: string) => writeSealed(folder, secrets, job, text),
		/**
		 * Null when the file is gone, damaged, another job's, or sealed with a key that was lost. Fails
		 * when it is there and may be readable later.
		 */
		read: (job: string) =>
			readFile(pathOf(job), "utf8").then(
				(sealed) => secrets.open("request", [job], sealed),
				(error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT") return null;
					throw error;
				},
			),
		flush: () => syncDirectory(folder),
		count: async () => (await readdir(folder)).filter((name) => name.endsWith(sealedEnd)).length,
		async remove(job: string) {
			for (const path of [pathOf(job), `${pathOf(job)}.partial`])
				await rm(path, { force: true }).catch(() => {});
		},
		/** Delete every file that belongs to none of these jobs, and say whether all of them are gone. */
		async keepOnly(jobs: () => Promise<string[]>) {
			const names = await readdir(folder);
			if (!names.length) return true;
			const wanted = new Set((await jobs()).map((job) => job + sealedEnd));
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
		await writeSealed(folder, secrets, job, text);
	}
	if (jobs.length) await syncDirectory(folder);
	const plain = names.filter(
		(name) => name.endsWith(plainEnd) || name.endsWith(`${plainEnd}.partial`),
	);
	for (const name of plain) await rm(join(folder, name), { force: true });
	if (plain.length) await syncDirectory(folder);
}
