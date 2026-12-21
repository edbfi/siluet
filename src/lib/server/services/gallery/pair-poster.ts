import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { diskFull, reserveDisk } from "../media-staging/disk-space";
import { type PairRead, pairReader, pairSource } from "./pair-delivery";
import { pairPosterRecord, posterRecordSize } from "./poster-storage";
import type { createSlots } from "./slots";
import { encodePoster } from "./thumbnail";

type Source = NonNullable<Awaited<ReturnType<typeof pairSource>>>;
type PosterRecord = ReturnType<typeof pairPosterRecord>;
type Saved = boolean | null | "unavailable";

export function pairPosters(
	installation: RuntimeInstallation,
	access: PairRead,
	verification: ReturnType<typeof createSlots>,
) {
	const { directory } = installation;
	const { closing } = runtimeEntry(installation);

	async function registered<T>(
		id: string,
		revision: string,
		request: AbortSignal,
		unavailable: T,
		work: (source: Source, record: PosterRecord, signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		if (
			typeof id !== "string" ||
			typeof revision !== "string" ||
			!/^[a-f0-9]{32}$/.test(revision) ||
			!(request instanceof AbortSignal)
		)
			return unavailable;
		using reader = pairReader(installation, id, request);
		const { signal } = reader;
		try {
			const source = await pairSource(
				installation,
				id,
				{ position: 1, revision },
				signal,
				access,
				"verified",
			);
			if (!source?.current()) return unavailable;
			const result = await work(source, pairPosterRecord(directory, id, revision), signal);
			return signal.aborted || !access.enabled() ? unavailable : result;
		} catch (error) {
			if (signal.aborted && error === signal.reason) return unavailable;
			throw error;
		} finally {
			request.throwIfAborted();
			closing.signal.throwIfAborted();
		}
	}

	return {
		read(id: string, revision: string, request: AbortSignal) {
			return registered<Buffer<ArrayBuffer> | null>(
				id,
				revision,
				request,
				null,
				async (source, record) => {
					const bytes = await record.read();
					if (!bytes) return null;
					return source.delivery.publish(true, async () => (source.current() ? bytes : null));
				},
			);
		},
		save(id: string, revision: string, mime: string, bytes: Buffer, request: AbortSignal) {
			return registered<Saved>(
				id,
				revision,
				request,
				"unavailable",
				async (source, record, signal) => {
					if (record.occupied())
						return (
							(await source.delivery.publish(true, async () =>
								source.current() ? false : null,
							)) ?? "unavailable"
						);
					if (!access.enabled()) return "unavailable";
					const poster = await verification.run(signal, async () => {
						if (!access.enabled()) return null;
						try {
							return await encodePoster(bytes, mime);
						} catch (error) {
							if (diskFull(error) || (error instanceof Error && "code" in error)) throw error;
							return null;
						}
					});
					signal.throwIfAborted();
					if (!access.enabled()) return "unavailable";
					if (!poster) return null;
					const published = await source.delivery.publish(true, async () => {
						if (!source.current()) return null;
						if (record.occupied()) return false;
						using _disk = reserveDisk(installation, directory, posterRecordSize(poster));
						return await record.publish(poster, source.current);
					});
					return published ?? "unavailable";
				},
			);
		},
	};
}
