import {
	assertWavSendSize,
	maxWavSentBytes,
	prepareWav,
	WavPreparationError,
} from "../../src/lib/server/services/media-cleanup/wav";
import { readWavAttachment } from "../../src/lib/server/services/media-cleanup/wav-attachment";
import { type WavSize, wavPreparationMs } from "./wav-budgets";

export async function measureWavPreparation(path: string, attachedBytes: WavSize, clean: boolean) {
	const start = performance.now();
	const deadline = start + wavPreparationMs;
	const file = Bun.file(path);
	if (file.size !== attachedBytes) throw new Error("Unexpected W1 attachment size.");
	const input = await readWavAttachment(
		{ body: file.stream(), headers: new Headers({ "content-length": String(attachedBytes) }) },
		{ deadline },
	);
	const result = prepareWav(input, { clean, deadline });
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
