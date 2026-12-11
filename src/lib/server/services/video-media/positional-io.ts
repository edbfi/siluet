import type { FileHandle } from "node:fs/promises";
import { TruncatedVideoError } from "./errors";

const ioBytes = 1024 * 1024;

export async function readInto(
	file: FileHandle,
	position: number,
	buffer: Buffer,
	checkDeadline?: () => void,
) {
	let filled = 0;
	while (filled < buffer.length) {
		checkDeadline?.();
		const { bytesRead } = await file.read(
			buffer,
			filled,
			Math.min(ioBytes, buffer.length - filled),
			position + filled,
		);
		if (!bytesRead) throw new TruncatedVideoError();
		filled += bytesRead;
	}
	return buffer;
}

export function readAt(
	file: FileHandle,
	position: number,
	length: number,
	checkDeadline?: () => void,
) {
	return readInto(file, position, Buffer.allocUnsafe(length), checkDeadline);
}

export async function writeAt(
	file: FileHandle,
	position: number,
	buffer: Buffer,
	checkDeadline: () => void,
) {
	let written = 0;
	while (written < buffer.length) {
		checkDeadline();
		const { bytesWritten } = await file.write(
			buffer,
			written,
			Math.min(ioBytes, buffer.length - written),
			position + written,
		);
		if (!bytesWritten) throw new Error("Unable to write the prepared video.");
		written += bytesWritten;
	}
}
