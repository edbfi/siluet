import { createHash } from "node:crypto";

// Uploads 2 §(a), W1: local PCM for Seedance 2 Mini image+audio.
import { maxWavAttachedBytes, maxWavSentBytes } from "../../../shared/media-staging/limits";

export { maxWavAttachedBytes, maxWavSentBytes };

const maxChunks = 64;
const pcmGuid = Buffer.from("0100000000001000800000aa00389b71", "hex");

const refusals = {
	format: "Choose a RIFF/WAVE file.",
	busy: "Another file is being prepared.",
	failed: "The WAV could not be prepared.",
	structure: "The WAV file has an invalid chunk layout.",
	pcm: "The WAV sample format is unsupported.",
	playback: "The WAV contains an unsupported playback or size chunk.",
	duration: "Choose a WAV between 2 and 15 seconds long.",
	"attachment-length": "The WAV body must match its declared byte length.",
	"attached-size": "The attached WAV exceeds 32 MB.",
	"sent-size": "The WAV to upload exceeds 15 MB.",
	verification: "The cleaned WAV could not be verified.",
	cancelled: "WAV preparation was cancelled.",
	timeout: "WAV preparation timed out.",
} as const;

export class WavPreparationError extends Error {
	readonly advice: string;

	constructor(readonly code: keyof typeof refusals) {
		super(refusals[code]);
		this.name = "WavPreparationError";
		switch (code) {
			case "busy":
				this.advice = "Retry after the current preparation finishes.";
				break;
			case "failed":
			case "cancelled":
				this.advice = "Select the file again to retry.";
				break;
			case "timeout":
				this.advice = "Choose a smaller WAV and try again.";
				break;
			default:
				this.advice = "Export a 16- or 24-bit PCM WAV, mono or stereo.";
		}
	}
}

function pcm(format: Buffer, dataBytes: number) {
	const size = format.length;
	const tag = format.readUInt16LE(0);
	const channels = format.readUInt16LE(2);
	const sampleRate = format.readUInt32LE(4);
	const bitsPerSample = format.readUInt16LE(14);
	if (
		(channels !== 1 && channels !== 2) ||
		(bitsPerSample !== 16 && bitsPerSample !== 24) ||
		sampleRate < 8000 ||
		sampleRate > 48_000
	) {
		throw new WavPreparationError("pcm");
	}
	let channelMask = 0;
	if (size === 40) {
		channelMask = format.readUInt32LE(20);
		if (
			tag !== 0xfffe ||
			format.readUInt16LE(16) !== 22 ||
			format.readUInt16LE(18) !== bitsPerSample ||
			(channelMask !== 0 && channelMask !== (channels === 1 ? 4 : 3)) ||
			!format.subarray(24).equals(pcmGuid)
		) {
			throw new WavPreparationError("pcm");
		}
	} else if (tag !== 1 || (size === 18 && format.readUInt16LE(16) !== 0)) {
		throw new WavPreparationError("pcm");
	}
	const blockAlign = (channels * bitsPerSample) / 8;
	if (
		format.readUInt16LE(12) !== blockAlign ||
		format.readUInt32LE(8) !== sampleRate * blockAlign ||
		dataBytes % blockAlign !== 0
	) {
		throw new WavPreparationError("pcm");
	}
	const frames = dataBytes / blockAlign;
	if (frames < 2 * sampleRate || frames > 15 * sampleRate)
		throw new WavPreparationError("duration");
	return {
		frames,
		duration: frames / sampleRate,
		sampleRate,
		bitsPerSample,
		channels,
		channelMask,
	};
}

type Region = { start: number; size: number };

/** The RIFF parser asks for headers and small fields only, for both memory and disk. */
export function* wavLayout(length: number): Generator<Region, WavLayout, Buffer> {
	if (length > maxWavAttachedBytes) throw new WavPreparationError("attached-size");
	if (length < 12) throw new WavPreparationError("format");
	const riff = yield { start: 0, size: 12 };
	if (riff.toString("latin1", 0, 4) !== "RIFF" || riff.toString("latin1", 8, 12) !== "WAVE")
		throw new WavPreparationError("format");
	if (riff.readUInt32LE(4) !== length - 8) throw new WavPreparationError("structure");
	let format: Buffer | undefined;
	let data: Region | undefined;
	let chunks = 0;
	let offset = 12;
	while (offset < length) {
		if (++chunks > maxChunks || length - offset < 8) throw new WavPreparationError("structure");
		const header = yield { start: offset, size: 8 };
		const id = header.toString("latin1", 0, 4);
		const size = header.readUInt32LE(4);
		const start = offset + 8;
		const end = start + size;
		offset = end + (size % 2);
		if (offset > length) throw new WavPreparationError("structure");

		switch (id) {
			case "fmt ":
				if (format) throw new WavPreparationError("structure");
				if (size !== 16 && size !== 18 && size !== 40) throw new WavPreparationError("pcm");
				format = yield { start, size };
				break;
			case "data":
				if (!format || data) throw new WavPreparationError("structure");
				if (size % 2 && (yield { start: end, size: 1 })[0] !== 0)
					throw new WavPreparationError("structure");
				data = { start, size };
				break;
			case "LIST":
				if (size < 4) throw new WavPreparationError("structure");
				if ((yield { start, size: 4 }).toString("latin1") === "wavl")
					throw new WavPreparationError("playback");
				break;
			case "ds64":
			case "plst":
			case "slnt":
				throw new WavPreparationError("playback");
		}
	}
	if (!format || !data) throw new WavPreparationError("structure");
	return { format, data, chunks, facts: pcm(format, data.size) };
}

export type WavLayout = {
	format: Buffer;
	data: Region;
	chunks: number;
	facts: ReturnType<typeof pcm>;
};

function inspect(input: Uint8Array<ArrayBuffer>) {
	const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	const parser = wavLayout(bytes.length);
	let step = parser.next();
	while (!step.done) {
		const { start, size } = step.value;
		step = parser.next(bytes.subarray(start, start + size));
	}
	const { data, ...fields } = step.value;
	return { ...fields, data: bytes.subarray(data.start, data.start + data.size) };
}

/** The RIFF and chunk headers, up to the start of the sample payload. */
export function wavHeader(format: Buffer, dataSize: number) {
	const header = Buffer.alloc(28 + format.length);
	header.write("RIFF", 0);
	header.writeUInt32LE(header.length + dataSize + (dataSize % 2) - 8, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(format.length, 16);
	header.set(format, 20);
	const dataHeader = 20 + format.length;
	header.write("data", dataHeader);
	header.writeUInt32LE(dataSize, dataHeader + 4);
	return header;
}

export function verifyWavLayout(
	source: Pick<WavLayout, "format" | "facts">,
	cleaned: Pick<WavLayout, "format" | "facts" | "chunks">,
) {
	if (
		cleaned.chunks !== 2 ||
		!source.format.equals(cleaned.format) ||
		source.facts.frames !== cleaned.facts.frames
	)
		throw new WavPreparationError("verification");
}

function sha256(bytes: Uint8Array) {
	return createHash("sha256").update(bytes).digest("hex");
}

function verify(source: ReturnType<typeof inspect>, output: Uint8Array<ArrayBuffer>) {
	let cleaned: ReturnType<typeof inspect>;
	try {
		cleaned = inspect(output);
	} catch (error) {
		if (error instanceof WavPreparationError) throw new WavPreparationError("verification");
		throw error;
	}
	verifyWavLayout(source, cleaned);
	if (sha256(source.data) !== sha256(cleaned.data)) throw new WavPreparationError("verification");
}

export function verifyCleanedWav(source: Uint8Array<ArrayBuffer>, output: Uint8Array<ArrayBuffer>) {
	verify(inspect(source), output);
}

/** Review applies W1's transfer limit to the prepared size, for either cleaning mode. */
export function assertWavSendSize(size: number) {
	if (!Number.isSafeInteger(size) || size <= 0 || size > maxWavSentBytes)
		throw new WavPreparationError("sent-size");
}

type WavPreparationOptions = {
	clean: boolean;
	signal?: AbortSignal;
	/** Monotonic deadline on the performance.now() clock, including any time spent reading. */
	deadline?: number;
};

export function prepareWav(
	input: Uint8Array<ArrayBuffer>,
	{ clean, signal, deadline = Infinity }: WavPreparationOptions,
) {
	const check = () => {
		if (performance.now() >= deadline) throw new WavPreparationError("timeout");
		if (signal?.aborted) throw new WavPreparationError("cancelled");
	};
	check();
	const source = inspect(input);
	const { format, data, facts } = source;
	const size = clean ? 28 + format.length + data.length + (data.length % 2) : input.length;
	let bytes = input;
	if (clean) {
		const output = Buffer.alloc(size);
		const header = wavHeader(format, data.length);
		output.set(header);
		output.set(data, header.length);
		verify(source, output);
		bytes = output;
	}
	const digest = sha256(bytes);
	check();
	return {
		bytes,
		digest,
		size,
		mime: "audio/wav" as const,
		transform: clean ? ("none" as const) : ("original" as const),
		...facts,
	};
}
