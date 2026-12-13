import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { ReceivedSource } from "../media-staging/receive-source";
import { verifyWavLayout, type WavLayout, WavPreparationError, wavHeader, wavLayout } from "./wav";

const blockBytes = 1024 * 1024;

type ReadableFile = Pick<FileHandle, "read">;
type WavOutput = ReadableFile & {
	write(
		bytes: Uint8Array,
		offset: number,
		length: number,
		position: number,
	): Promise<{ bytesWritten: number }>;
};
type Check = () => void;

async function read(
	file: ReadableFile,
	bytes: Uint8Array,
	position: number,
	check: Check,
	code: "structure" | "verification",
) {
	let offset = 0;
	while (offset < bytes.length) {
		check();
		const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, position + offset);
		if (!bytesRead) throw new WavPreparationError(code);
		offset += bytesRead;
	}
	check();
}

async function write(file: WavOutput, bytes: Uint8Array, position: number, check: Check) {
	let offset = 0;
	while (offset < bytes.length) {
		check();
		const { bytesWritten } = await file.write(
			bytes,
			offset,
			bytes.length - offset,
			position + offset,
		);
		if (!bytesWritten) throw new WavPreparationError("failed");
		offset += bytesWritten;
	}
	check();
}

export async function inspectWavFile(
	{ file, size }: { file: ReadableFile; size: number },
	check: Check,
) {
	const parser = wavLayout(size);
	const fields: { start: number; bytes: Buffer }[] = [];
	let step = parser.next();
	while (!step.done) {
		const { start, size } = step.value;
		const bytes = Buffer.alloc(size);
		await read(file, bytes, start, check, "structure");
		fields.push({ start, bytes });
		step = parser.next(bytes);
	}
	return { ...step.value, fields };
}

export function wavOutputSize(
	source: Pick<ReceivedSource, "size">,
	layout: WavLayout,
	clean: boolean,
) {
	return clean
		? 28 + layout.format.length + layout.data.size + (layout.data.size % 2)
		: source.size;
}

/** Hash the entire source as it is copied, then independently verify the cleaned RIFF and PCM. */
export async function writeWavFile(
	source: Pick<ReceivedSource, "file" | "size" | "digest">,
	output: WavOutput,
	layout: Awaited<ReturnType<typeof inspectWavFile>>,
	clean: boolean,
	check: Check,
) {
	const { data, fields } = layout;
	const header = clean ? wavHeader(layout.format, data.size) : Buffer.alloc(0);
	const sourceHash = createHash("sha256");
	const cleaned = clean
		? { fileHash: createHash("sha256").update(header), pcmHash: createHash("sha256") }
		: null;
	const bytes = Buffer.alloc(Math.min(source.size, blockBytes));
	await write(output, header, 0, check);
	for (let offset = 0; offset < source.size; offset += bytes.length) {
		const part = bytes.subarray(0, Math.min(bytes.length, source.size - offset));
		await read(source.file, part, offset, check, "verification");
		sourceHash.update(part);
		// The sparse inspection determines the header, sample range and Review facts.
		// Bind every field it read to the same bytes included in the receive digest.
		for (const field of fields) {
			const start = Math.max(offset, field.start);
			const end = Math.min(offset + part.length, field.start + field.bytes.length);
			if (
				start < end &&
				!part
					.subarray(start - offset, end - offset)
					.equals(field.bytes.subarray(start - field.start, end - field.start))
			)
				throw new WavPreparationError("verification");
		}
		if (!cleaned) {
			await write(output, part, offset, check);
			continue;
		}
		const start = Math.max(offset, data.start);
		const end = Math.min(offset + part.length, data.start + data.size);
		if (start < end) {
			const pcm = part.subarray(start - offset, end - offset);
			cleaned.fileHash.update(pcm);
			cleaned.pcmHash.update(pcm);
			await write(output, pcm, header.length + start - data.start, check);
		}
	}
	if (sourceHash.digest("hex") !== source.digest || (await source.file.stat()).size !== source.size)
		throw new WavPreparationError("verification");
	check();
	if (!cleaned) return source.digest;
	if (data.size % 2) {
		const pad = Buffer.alloc(1);
		await write(output, pad, header.length + data.size, check);
		cleaned.fileHash.update(pad);
	}

	let verified: WavLayout;
	try {
		verified = await inspectWavFile(
			{ file: output, size: wavOutputSize(source, layout, true) },
			check,
		);
	} catch (error) {
		check();
		if (error instanceof WavPreparationError) throw new WavPreparationError("verification");
		throw error;
	}
	verifyWavLayout(layout, verified);
	const copied = createHash("sha256");
	for (let offset = 0; offset < verified.data.size; offset += bytes.length) {
		const part = bytes.subarray(0, Math.min(bytes.length, verified.data.size - offset));
		await read(output, part, verified.data.start + offset, check, "verification");
		copied.update(part);
	}
	if (cleaned.pcmHash.digest("hex") !== copied.digest("hex"))
		throw new WavPreparationError("verification");
	return cleaned.fileHash.digest("hex");
}
