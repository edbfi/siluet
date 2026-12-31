// Files in the format that Google Tink calls AES256-GCM-HKDF-Streaming, with SHA-256 and segments
// of 1 MiB: https://developers.google.com/tink/streaming-aead/aes_gcm_hkdf_streaming
//
//   header: its own length (1 byte), salt (32), nonce prefix (7)
//   segments: ciphertext and tag, 1 MiB each. The header takes its room from the first one, and
//   only the last one may be shorter.
//
// WebCrypto, because it works beside the event loop. `node:crypto` would block it for each segment,
// which takes milliseconds on a processor without AES instructions.

const segmentBytes = 1024 * 1024;
const headerBytes = 40;
const saltEnd = 33;
const tagBytes = 16;
/** The plaintext of a full segment. In the first one, the header counts as part of it. */
const bodyBytes = segmentBytes - tagBytes;
const chunkBytes = 64 * 1024;

type Bytes = Uint8Array<ArrayBuffer>;
/** The part of an open file that reading needs. */
type Handle = {
	read(
		buffer: Uint8Array,
		offset: number,
		length: number,
		position: number,
	): Promise<{ bytesRead: number }>;
	stat(): Promise<{ size: number }>;
	close(): Promise<void>;
};

/** The file was changed or cut, or belongs to another key, name or size. */
export class DamagedFile extends Error {
	constructor() {
		super("The file is damaged or is not the expected one.");
	}
}

export const encryptedSize = (size: number) =>
	size + headerBytes + tagBytes * Math.ceil((size + headerBytes) / bodyBytes);

/** The key of one file. `associated` says which file it is, and any other value gives another key. */
async function deriveKey(key: Bytes, associated: Bytes, header: Bytes, use: "encrypt" | "decrypt") {
	if (key.byteLength !== 32) throw new TypeError("A file key has 32 bytes.");
	// It is overwritten when the studio closes. Work that is late must not go on with zeros as its key.
	if (key.every((byte) => byte === 0)) throw new Error("The studio is closed.");
	const material = await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveKey"]);
	const salt = header.subarray(1, saltEnd);
	const hkdf = { name: "HKDF", hash: "SHA-256", salt, info: associated };
	return crypto.subtle.deriveKey(hkdf, material, { name: "AES-GCM", length: 256 }, false, [use]);
}

/** Its number and the end mark are in the nonce, so a segment opens only in its own place. */
function segmentCipher(header: Bytes, index: number, last: boolean) {
	const iv = Buffer.alloc(12);
	iv.set(header.subarray(saltEnd));
	// Throws beyond 32 bits, where a nonce would repeat.
	iv.writeUInt32BE(index, 7);
	iv[11] = last ? 1 : 0;
	return { name: "AES-GCM", iv, tagLength: tagBytes * 8 };
}

/**
 * Encrypt a file whose size is not known yet. `write` gets the bytes in order and must store all of
 * them. The file is complete only after `end`. After any failure it can only be thrown away.
 */
export async function createEncrypter(
	key: Bytes,
	associated: Bytes,
	write: (bytes: Uint8Array) => Promise<unknown>,
) {
	const header = new Uint8Array(headerBytes);
	header[0] = headerBytes;
	crypto.getRandomValues(header.subarray(1));
	const fileKey = await deriveKey(key, associated, header, "encrypt");
	const body = new Uint8Array(bodyBytes);
	let filled = headerBytes;
	let index = 0;
	let state: "ready" | "busy" | "over" = "ready";

	async function seal(last: boolean) {
		const plain = body.subarray(index ? 0 : headerBytes, filled);
		if (!index) await write(header);
		const cipher = segmentCipher(header, index++, last);
		await write(new Uint8Array(await crypto.subtle.encrypt(cipher, fileKey, plain)));
		filled = 0;
	}

	/**
	 * A step that fails leaves the state at `busy`, so no other can follow and seal different bytes
	 * with a nonce that was used. A call during a step ends the file too, since its bytes are lost.
	 */
	async function step(work: () => Promise<void>, next: "ready" | "over") {
		const free = state === "ready";
		state = free ? "busy" : "over";
		if (!free) throw new Error("Nothing can be added to this file.");
		await work();
		if (state === "busy") state = next;
	}

	return {
		/** Wait for it before the next call, and leave `chunk` unchanged until then. */
		add: (chunk: Uint8Array) =>
			step(async () => {
				for (let taken = 0; taken < chunk.byteLength; ) {
					// A full segment waits for the next byte, since it may be the last one.
					if (filled === bodyBytes) await seal(false);
					const part = chunk.subarray(taken, taken + bodyBytes - filled);
					body.set(part, filled);
					filled += part.byteLength;
					taken += part.byteLength;
				}
			}, "ready"),
		end: () => step(() => seal(true), "over"),
	};
}

/**
 * Read an encrypted file as if it held its plaintext of `size` bytes. It checks the length and the
 * first segment, so a foreign file fails here. It closes `handle`, also when it fails.
 */
export async function openEncrypted(handle: Handle, key: Bytes, associated: Bytes, size: number) {
	const encrypted = encryptedSize(size);
	let closed = false;
	/** The segment that was asked for last. Reads that overlap share it. */
	let kept: { index: number; body: Promise<Bytes> } | undefined;

	async function load(start: number, end: number) {
		const bytes = new Uint8Array(end - start);
		for (let read = 0; read < bytes.length; ) {
			const { bytesRead } = await handle.read(bytes, read, bytes.length - read, start + read);
			if (!bytesRead) throw new DamagedFile();
			read += bytesRead;
		}
		return bytes;
	}

	async function decrypt(index: number) {
		const end = Math.min((index + 1) * segmentBytes, encrypted);
		const sealed = await load(index ? index * segmentBytes : headerBytes, end);
		const cipher = segmentCipher(header, index, end === encrypted);
		// It gives nothing out unless the tag is right.
		const body = await crypto.subtle.decrypt(cipher, fileKey, sealed).catch(() => {
			throw new DamagedFile();
		});
		return new Uint8Array(body);
	}

	function segment(index: number) {
		if (kept?.index !== index) {
			const body = decrypt(index);
			kept = { index, body };
			// It may only have been a passing error of the disk.
			body.catch(() => {
				if (kept?.body === body) kept = undefined;
			});
		}
		return kept.body;
	}

	async function read(buffer: Uint8Array, offset: number, length: number, position: number) {
		if (closed) throw new Error("The file was closed.");
		if (!(position >= 0)) throw new RangeError("A position is needed.");
		const end = Math.min(position + Math.min(length, buffer.byteLength - offset), size);
		let at = position;
		while (at < end) {
			const index = Math.floor((at + headerBytes) / bodyBytes);
			const first = index ? index * bodyBytes - headerBytes : 0;
			const body = await segment(index);
			if (closed) throw new Error("The file was closed.");
			const part = body.subarray(at - first, end - first);
			buffer.set(part, offset + at - position);
			at += part.byteLength;
		}
		return { bytesRead: at - position };
	}

	function close() {
		closed = true;
		kept = undefined;
		return handle.close();
	}

	let header: Bytes;
	let fileKey: CryptoKey;
	try {
		if ((await handle.stat()).size !== encrypted) throw new DamagedFile();
		header = await load(0, headerBytes);
		if (header[0] !== headerBytes) throw new DamagedFile();
		fileKey = await deriveKey(key, associated, header, "decrypt");
		await segment(0);
	} catch (error) {
		await close();
		throw error;
	}

	return {
		read,
		close,
		/** The whole file, read as fast as it is taken. Each call starts anew, and none closes it. */
		stream() {
			let position = 0;
			const pull = async (controller: ReadableStreamDefaultController<Bytes>) => {
				const chunk = new Uint8Array(Math.min(chunkBytes, size - position));
				position += (await read(chunk, 0, chunk.length, position)).bytesRead;
				if (chunk.length) controller.enqueue(chunk);
				if (position === size) controller.close();
			};
			return new ReadableStream<Bytes>({ pull }, { highWaterMark: 0 });
		},
		/** The whole file in memory, if it has at most `limit` bytes. */
		async bytes(limit: number) {
			if (size > limit) throw new RangeError("The file is too large to read at once.");
			const all = Buffer.alloc(size);
			await read(all, 0, size, 0);
			return all;
		},
	};
}
