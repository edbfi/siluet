import type { WavStageProfile } from "../../../shared/media-staging/descriptor";
import { mediaCleaning } from "../../db/media-cleaning";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { createSourceReceiver } from "../media-staging/receive-source";
import type { ScratchPool } from "../media-staging/scratch";
import type { StreamedStageMedia } from "../media-staging/stages";
import { acquirePreparation, type PreparationStop, preparationMs } from "./preparation";
import { maxWavAttachedBytes, WavPreparationError } from "./wav";
import { inspectWavFile, wavOutputSize, writeWavFile } from "./wav-file";

export async function createStreamedWavPreparation(
	installation: RuntimeInstallation,
	scratch: ScratchPool,
	{
		shutdown,
		waitMs = 30_000,
		deadlineMs = preparationMs,
		monotonic = () => performance.now(),
		readCleaning = mediaCleaning(installation).read,
	}: {
		shutdown?: AbortSignal;
		waitMs?: number;
		deadlineMs?: number;
		monotonic?: () => number;
		readCleaning?: ReturnType<typeof mediaCleaning>["read"];
	} = {},
) {
	const receive = await createSourceReceiver(installation, scratch, { shutdown });

	return <T>(
		request: Request,
		commit: (media: StreamedStageMedia<WavStageProfile>, stop: PreparationStop) => Promise<T>,
		received: () => void,
		noted?: (cleaning: Awaited<ReturnType<typeof readCleaning>>) => void,
	) =>
		receive(request, maxWavAttachedBytes, async (source, releasePermit) => {
			received();
			const entry = runtimeEntry(installation);
			const waitUntil = monotonic() + waitMs;
			const waitTimer = new AbortController();
			const signal = AbortSignal.any([source.signal, waitTimer.signal]);
			const expired = Promise.withResolvers<void>();
			const wake = () => expired.resolve();
			signal.addEventListener("abort", wake, { once: true });
			const timer = setTimeout(() => waitTimer.abort(), waitMs);
			const checkWait = () => {
				if (source.signal.aborted) throw new WavPreparationError("cancelled");
				if (waitTimer.signal.aborted || monotonic() >= waitUntil)
					throw new WavPreparationError("busy");
			};
			let slot: ReturnType<typeof acquirePreparation>;
			try {
				while (entry.preparation) {
					checkWait();
					await Promise.race([entry.preparation.settled, expired.promise]);
				}
				checkWait();
				slot = acquirePreparation(installation);
			} finally {
				clearTimeout(timer);
				signal.removeEventListener("abort", wake);
			}

			releasePermit();
			const deadline = monotonic() + deadlineMs;
			const timeout = new AbortController();
			const stop = { signal: AbortSignal.any([source.signal, timeout.signal]), deadline };
			const prepTimer = setTimeout(() => timeout.abort(), deadlineMs);
			const check = () => {
				if (timeout.signal.aborted || monotonic() >= deadline)
					throw new WavPreparationError("timeout");
				if (source.signal.aborted) throw new WavPreparationError("cancelled");
			};
			try {
				const aborted = Promise.withResolvers<never>();
				const interrupt = () => aborted.reject(new WavPreparationError("cancelled"));
				stop.signal.addEventListener("abort", interrupt, { once: true });
				let cleaning: Awaited<ReturnType<typeof readCleaning>>;
				try {
					cleaning = await Promise.race([slot.track(readCleaning()), aborted.promise]);
				} catch {
					check();
					throw new WavPreparationError("failed");
				} finally {
					stop.signal.removeEventListener("abort", interrupt);
				}
				check();
				noted?.(cleaning);
				const layout = await inspectWavFile(source, check);
				const { duration, sampleRate, bitsPerSample, channels } = layout.facts;
				return await commit(
					{
						size: wavOutputSize(source, layout, cleaning.enabled),
						mime: "audio/wav",
						transform: cleaning.enabled ? "none" : "original",
						revision: cleaning.revision,
						wav: { duration, sampleRate, bitsPerSample, channels },
						width: 0,
						height: 0,
						rotated: false,
						write: (output) => writeWavFile(source, output, layout, cleaning.enabled, check),
					},
					stop,
				);
			} catch (error) {
				check();
				throw error;
			} finally {
				clearTimeout(prepTimer);
				slot.release();
			}
		});
}
