import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DamagedFile, openEncrypted } from "../crypto/stream";
import { syncDirectory } from "../storage/directory-sync";
import type { Storage } from "../storage/storage";
import type { Disk } from "./disk";
import { writeFile } from "./write-file";

const partialSuffix = ".partial";
const streamOf = (bytes: Uint8Array) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(bytes);
			controller.close();
		},
	});

/**
 * A folder of the data directory whose files are encrypted from their first byte. On the disk a file
 * is called by its ID alone. The caller keeps each file's size, which is needed to open it.
 */
export async function openFolder(
	storage: Pick<Storage, "id" | "directory" | "fileKey">,
	disk: Disk,
	name: "gallery" | "previews" | "attachments",
) {
	const folder = join(storage.directory, name);
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pathOf = (id: string) => join(folder, id);
	/** Says which file it is, so one that was put in another's place does not open. */
	const bind = (id: string) => Buffer.from(JSON.stringify([storage.id, name, id]));

	async function openAt(path: string, id: string, size: number) {
		const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		return openEncrypted(handle, storage.fileKey, bind(id), size);
	}

	/** Null when there is no such file. Throws `DamagedFile` when it is not what was written. */
	const openPlaced = (id: string, size: number) =>
		openAt(pathOf(id), id, size).catch((error) => {
			if (error?.code === "ENOENT") return null;
			throw error;
		});

	return {
		/** Delete what a stopped process left half written, and name the files that are whole. */
		async clear() {
			const names = await readdir(folder);
			const isPartial = (file: string) => file.endsWith(partialSuffix);
			for (const file of names.filter(isPartial))
				await rm(join(folder, file), { force: true }).catch(() => {});
			return new Set(names.filter((file) => !isPartial(file)));
		},
		/**
		 * Write a new file, which is in the folder only after `place`. Record its size before that, so
		 * that a stop in between loses nothing. Without `place` it is deleted at the end of its scope.
		 */
		async write(
			id: string,
			source: ReadableStream<Uint8Array> | Uint8Array,
			options: { limit: number; size: number | null; signal: AbortSignal },
		) {
			const partial = pathOf(crypto.randomUUID() + partialSuffix);
			const body = source instanceof Uint8Array ? streamOf(source) : source;
			const seal = { key: storage.fileKey, associated: bind(id) };
			const written = await writeFile(body, partial, { ...options, disk, seal });
			return {
				...written,
				open: () => openAt(partial, id, written.size),
				async place() {
					options.signal.throwIfAborted();
					await rename(partial, pathOf(id));
					await syncDirectory(folder);
				},
				[Symbol.asyncDispose]: () => rm(partial, { force: true }),
			};
		},
		open: openPlaced,
		/**
		 * The same, after reading the file to its end, since `open` checks only how it begins. With a
		 * digest, an earlier file of the same ID and size counts as damaged too.
		 */
		async openWhole(id: string, size: number, signal: AbortSignal, sha256?: string) {
			signal.throwIfAborted();
			const file = await openPlaced(id, size);
			if (!file) return null;
			try {
				const hash = sha256 && createHash("sha256");
				for await (const chunk of file.stream()) {
					signal.throwIfAborted();
					if (hash) hash.update(chunk);
				}
				if (hash && hash.digest("hex") !== sha256) throw new DamagedFile();
				return file;
			} catch (error) {
				await file.close();
				throw error;
			}
		},
		/** Whether something is there under this ID, also if it cannot be read. */
		has: (id: string) =>
			lstat(pathOf(id)).then(
				() => true,
				(error) => error?.code !== "ENOENT",
			),
		remove: (id: string) => rm(pathOf(id), { force: true }),
	};
}
