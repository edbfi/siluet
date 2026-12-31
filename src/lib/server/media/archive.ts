import { makeZip, predictLength } from "client-zip";
import { DamagedFile } from "../crypto/stream";
import type { MediaSource, SavedFile } from "./media";
import type { MediaFile } from "./reply";

const chunkBytes = 64 * 1024;

/** With a number behind each name that another file has. Some systems ignore the case of a name. */
function withOwnNames(files: SavedFile[]) {
	const taken = new Set<string>();
	return files.map((file) => {
		const [, stem, extension] = /^(.+?)(\.[^.]*)?$/s.exec(file.name) ?? ["", file.name, ""];
		let name = file.name;
		for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n})${extension ?? ""}`;
		taken.add(name.toLowerCase());
		return { ...file, name };
	});
}

async function* chunksOf({ handle, size }: MediaFile) {
	for (let position = 0; position < size; ) {
		const chunk = new Uint8Array(Math.min(chunkBytes, size - position));
		const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
		if (!bytesRead) throw new DamagedFile();
		position += bytesRead;
		yield chunk.subarray(0, bytesRead);
	}
}

/**
 * These files as one ZIP, which is made while it is read, from its start to its end. They are stored
 * as they are, so its size is known, and only one of them is open at a time.
 */
export function openArchive(
	saved: SavedFile[],
	name: string,
	open: MediaSource["open"],
): MediaFile {
	const files = withOwnNames(saved);
	let current: MediaFile | null = null;
	let closed = false;
	const closeCurrent = async () => {
		const file = current;
		current = null;
		await file?.handle.close();
	};
	async function* entries() {
		for (const { id, name, size, savedAt } of files) {
			current = await open(id, true);
			if (closed) await closeCurrent();
			// Its place in the archive is fixed, so nothing can take it.
			if (current?.size !== size) throw new DamagedFile();
			yield { name, size, lastModified: savedAt, input: chunksOf(current) };
			await closeCurrent();
		}
	}
	const reader = makeZip(entries()).getReader();
	let rest: Uint8Array = new Uint8Array();
	return {
		name,
		type: "application/zip",
		size: Number(predictLength(files.map(({ name, size }) => ({ name, size })))),
		handle: {
			async read(buffer, offset, length) {
				if (!rest.length) rest = (await reader.read()).value ?? rest;
				const part = rest.subarray(0, length);
				buffer.set(part, offset);
				rest = rest.subarray(part.length);
				return { bytesRead: part.length };
			},
			async close() {
				closed = true;
				reader.cancel().catch(() => {});
				await closeCurrent();
			},
		},
	};
}
