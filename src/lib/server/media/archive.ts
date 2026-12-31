import { makeZip, predictLength } from "client-zip";
import { DamagedFile } from "../crypto/stream";
import type { MediaSource, SavedFile } from "./media";
import type { MediaFile } from "./reply";

const chunkBytes = 64 * 1024;

/** The longest name, in bytes, that common file systems take. */
const maxNameBytes = 255;
/** Its beginning, then the job and position that end each name in Gallery, then its extension. */
const nameParts = /^(.*?)((?: [0-9a-f]{12} \d+)?)((?:\.[^.]{1,16})?)$/s;

/**
 * Give each file a name that it can be unpacked with: of its own, also where the case of letters
 * does not count, and not too long. Only the beginning of a name is ever cut.
 */
export function withOwnNames(files: SavedFile[]) {
	const taken = new Set<string>();
	return files.map((file) => {
		const plain = file.name.toWellFormed().replace(/[/\\\p{Cc}]/gu, "-");
		const [, start = "", job, extension] =
			nameParts.exec(/^\.*$/.test(plain) ? "file" : plain) ?? [];
		for (let n = 1; ; n++) {
			const end = `${job}${n > 1 ? ` (${n})` : ""}${extension}`;
			const room = Buffer.from(start).subarray(0, maxNameBytes - Buffer.byteLength(end));
			// As a stream, the decoder leaves out a letter that was cut in two.
			const name = new TextDecoder().decode(room, { stream: true }) + end;
			const key = name.normalize().toLowerCase();
			if (taken.has(key)) continue;
			taken.add(key);
			return { ...file, name };
		}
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
			if (closed) return;
			try {
				current = await open(id, true);
				if (closed) return;
				// Its place in the archive is fixed, so nothing can take it.
				if (current?.size !== size) throw new DamagedFile();
				yield { name, size, lastModified: savedAt, input: chunksOf(current) };
			} finally {
				await closeCurrent();
			}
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
				if (!rest.length) {
					// Whatever a file cannot be read for, the archive is not whole.
					const next = await reader.read().catch(() => {
						throw new DamagedFile();
					});
					rest = next.value ?? rest;
				}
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
