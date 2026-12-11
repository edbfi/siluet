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
	if (size !== 16 && size !== 18 && size !== 40) throw new WavPreparationError("pcm");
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

/** Views into the source keep inspection independent of the size of discarded chunks. */
function inspect(input: Uint8Array<ArrayBuffer>) {
	if (input.length > maxWavAttachedBytes) throw new WavPreparationError("attached-size");
	const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	if (
		bytes.length < 12 ||
		bytes.toString("latin1", 0, 4) !== "RIFF" ||
		bytes.toString("latin1", 8, 12) !== "WAVE"
	) {
		throw new WavPreparationError("format");
	}
	if (bytes.readUInt32LE(4) !== bytes.length - 8) throw new WavPreparationError("structure");
	let format: Buffer | undefined;
	let data: Buffer | undefined;
	let chunks = 0;
	let offset = 12;
	while (offset < bytes.length) {
		if (++chunks > maxChunks || bytes.length - offset < 8)
			throw new WavPreparationError("structure");
		const id = bytes.toString("latin1", offset, offset + 4);
		const size = bytes.readUInt32LE(offset + 4);
		const start = offset + 8;
		const end = start + size;
		offset = end + (size % 2);
		if (offset > bytes.length) throw new WavPreparationError("structure");

		switch (id) {
			case "fmt ":
				if (format) throw new WavPreparationError("structure");
				format = bytes.subarray(start, end);
				break;
			case "data":
				if (!format || data || (size % 2 && bytes[end] !== 0))
					throw new WavPreparationError("structure");
				data = bytes.subarray(start, end);
				break;
			case "LIST":
				if (size < 4) throw new WavPreparationError("structure");
				if (bytes.toString("latin1", start, start + 4) === "wavl")
					throw new WavPreparationError("playback");
				break;
			case "ds64":
			case "plst":
			case "slnt":
				throw new WavPreparationError("playback");
		}
	}
	if (!format || !data) throw new WavPreparationError("structure");
	return { format, data, chunks, facts: pcm(format, data.length) };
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
	if (
		cleaned.chunks !== 2 ||
		!source.format.equals(cleaned.format) ||
		source.facts.frames !== cleaned.facts.frames ||
		sha256(source.data) !== sha256(cleaned.data)
	) {
		throw new WavPreparationError("verification");
	}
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
		output.write("RIFF", 0);
		output.writeUInt32LE(size - 8, 4);
		output.write("WAVEfmt ", 8);
		output.writeUInt32LE(format.length, 16);
		output.set(format, 20);
		const dataHeader = 20 + format.length;
		output.write("data", dataHeader);
		output.writeUInt32LE(data.length, dataHeader + 4);
		output.set(data, dataHeader + 8);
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
