import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import { mediaCleaning } from "../../db/media-cleaning";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { createSourceReceiver, type ReceivedSource } from "../media-staging/receive-source";
import type { ScratchPool } from "../media-staging/scratch";
import { acquirePreparation, type PreparationStop, preparationMs } from "./preparation";

export type StreamedPreparationOptions = {
	shutdown?: AbortSignal;
	waitMs?: number;
	deadlineMs?: number;
	monotonic?: () => number;
	readCleaning?: ReturnType<typeof mediaCleaning>["read"];
};

export async function createStreamedPreparation<M, P = never>(
	installation: RuntimeInstallation,
	scratch: ScratchPool,
	profile: {
		limit: number;
		failure: (reason: "busy" | "cancelled" | "timeout" | "failed") => Error;
		select?: (headers: Headers) => P;
		prepare: (
			source: ReceivedSource,
			cleaning: CleaningSetting,
			check: () => void,
			selected: P | undefined,
		) => Promise<M>;
	},
	{
		shutdown,
		waitMs = 30_000,
		deadlineMs = preparationMs,
		monotonic = () => performance.now(),
		readCleaning = mediaCleaning(installation).read,
	}: StreamedPreparationOptions = {},
) {
	const receive = await createSourceReceiver(installation, scratch, { shutdown });

	return async <T>(
		request: Request,
		commit: (media: M, stop: PreparationStop) => Promise<T>,
		received: () => void,
		noted?: (cleaning: CleaningSetting) => void,
	) => {
		// Bind the requested profile before reserving scratch space or reading the body.
		const selected = profile.select?.(request.headers);
		return receive(request, profile.limit, async (source, releasePermit) => {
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
				if (source.signal.aborted) throw profile.failure("cancelled");
				if (waitTimer.signal.aborted || monotonic() >= waitUntil) throw profile.failure("busy");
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
				if (timeout.signal.aborted || monotonic() >= deadline) throw profile.failure("timeout");
				if (source.signal.aborted) throw profile.failure("cancelled");
			};
			try {
				const aborted = Promise.withResolvers<never>();
				const interrupt = () => aborted.reject(profile.failure("cancelled"));
				stop.signal.addEventListener("abort", interrupt, { once: true });
				let cleaning: CleaningSetting;
				try {
					cleaning = await Promise.race([slot.track(readCleaning()), aborted.promise]);
				} catch {
					check();
					throw profile.failure("failed");
				} finally {
					stop.signal.removeEventListener("abort", interrupt);
				}
				check();
				noted?.(cleaning);
				const media = await profile.prepare(source, cleaning, check, selected);
				check();
				return await commit(media, stop);
			} catch (error) {
				check();
				throw error;
			} finally {
				clearTimeout(prepTimer);
				slot.release();
			}
		});
	};
}
