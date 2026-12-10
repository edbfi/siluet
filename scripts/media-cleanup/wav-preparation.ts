import { readBounded } from "../../src/lib/server/http/read-bounded";
import {
	assertWavSendSize,
	maxWavAttachedBytes,
	maxWavSentBytes,
	prepareWav,
	WavPreparationError,
} from "../../src/lib/server/services/media-cleanup/wav";
import { type WavSize, wavPreparationMs } from "./wav-budgets";

export async function measureWavPreparation(path: string, attachedBytes: WavSize, clean: boolean) {
	const start = performance.now();
	const deadline = start + wavPreparationMs;
	const signal = AbortSignal.timeout(wavPreparationMs);
	const check = () => {
		if (performance.now() >= deadline) throw new Error("W1 preparation exceeded 30 s.");
	};
	const file = Bun.file(path);
	if (file.size !== attachedBytes) throw new Error("Unexpected W1 attachment size.");
	// Same bounded full-body reader as image staging. Includes the input buffer in the peak.
	const input = await readBounded(file.stream(), maxWavAttachedBytes, check, signal);
	if (input.length !== attachedBytes) throw new Error("Incomplete W1 fixture.");
	const result = prepareWav(input, { clean, signal, deadline });
	const elapsedMs = performance.now() - start;
	const preparedBytes = clean ? 68 + 15 * 48_000 * 2 * 3 : attachedBytes;
	if (
		result.size !== preparedBytes ||
		result.duration !== 15 ||
		result.frames !== 720_000 ||
		result.sampleRate !== 48_000 ||
		result.bitsPerSample !== 24 ||
		result.channels !== 2 ||
		result.channelMask !== 3 ||
		(!clean && result.bytes !== input)
	) {
		throw new Error("Unexpected W1 prepared fixture.");
	}

	const tooLargeToSend = !clean && attachedBytes > maxWavSentBytes;
	try {
		assertWavSendSize(result.size);
	} catch (error) {
		if (!tooLargeToSend || !(error instanceof WavPreparationError) || error.code !== "sent-size")
			throw error;
		return { attachedBytes, preparedBytes, sentBytes: 0, elapsedMs, outcome: "sent-size" };
	}
	if (tooLargeToSend) throw new Error("Review admitted an oversized W1 original.");
	return { attachedBytes, preparedBytes, sentBytes: preparedBytes, elapsedMs, outcome: "prepared" };
}

export type WavPreparationMeasurement = Awaited<ReturnType<typeof measureWavPreparation>>;
