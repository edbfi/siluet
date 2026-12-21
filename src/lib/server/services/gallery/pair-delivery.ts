import { lstatSync } from "node:fs";
import { join } from "node:path";
import { mediaFileName, originalFileName } from "../../../shared/gallery/file-name";
import { originalName } from "../../db/gallery-original";
import type { Installation } from "../../db/installation";
import { pairDelivery } from "../../db/pair-delivery";
import { pairOriginals } from "../../db/pair-verification";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { isSharedOriginal } from "../queue/review-signature";
import type { CaptureRef } from "./captured-original";
import { type FileIdentity, fileIdentity, memberStat } from "./file-integrity";
import { inspectPairFile } from "./pair-verification";

// Register before lookup or waiting for a buffer. All Gallery instances on
// this installation see the same cancellation set.
export function pairReader(
	installation: RuntimeInstallation,
	id: string,
	request: AbortSignal,
	paired = true,
) {
	const { closing, pairReaders } = runtimeEntry(installation);

	const stop =
		paired && typeof id === "string" && isSharedOriginal(id) ? new AbortController() : undefined;
	const signal = AbortSignal.any(
		stop ? [request, closing.signal, stop.signal] : [request, closing.signal],
	);
	if (stop) {
		const readers = pairReaders.get(id) ?? new Set<AbortController>();
		readers.add(stop);
		pairReaders.set(id, readers);
	}
	function leave() {
		if (!stop) return;
		const readers = pairReaders.get(id);
		if (readers?.delete(stop) && !readers.size) pairReaders.delete(id);
	}
	let handed = false;
	return {
		signal,
		// Streaming responses own the registration until their body closes.
		handoff(release?: () => void) {
			handed = true;
			return () => {
				leave();
				release?.();
			};
		},
		[Symbol.dispose]() {
			if (!handed) leave();
		},
	};
}

export type PairRead = {
	reading: (id: string) => boolean;
	enabled: () => boolean;
	now: () => number;
};
export async function pairSource(
	installation: Installation,
	id: string,
	ref: CaptureRef,
	signal: AbortSignal,
	access: PairRead,
	mode: "original" | "verified" = "original",
) {
	const { position, revision } = ref;
	const enabled = () => !signal.aborted && access.enabled();
	if (!enabled() || !isSharedOriginal(id) || (position !== 1 && position !== 2)) return null;
	const delivery = await pairDelivery(installation, id, position, revision, enabled, mode);
	if (!delivery || !enabled()) return null;
	const { digest, size, file_identity } = delivery.handle;
	const path = join(installation.directory, originalName(revision));
	// A stale request never adopts new bytes or even a restored file's new
	// identity. Reconcile under a fresh snapshot after leaving the release lock.
	const recheck = async () => {
		if (!enabled() || access.reading(id)) return null;
		try {
			const row = await delivery.inspect();
			if (row && enabled())
				await inspectPairFile(
					installation,
					// Recheck the read reservation in the transaction changing the file.
					pairOriginals(
						installation,
						(job) =>
							enabled() &&
							!access.reading(id) &&
							(!job ||
								job.read_token === null ||
								(job.next_read_at !== null && access.now() >= job.next_read_at)),
					),
					row,
					signal,
					// A media digest mismatch can disprove the cached file identity.
					mode === "verified",
				);
		} catch {
			signal.throwIfAborted();
			// A transient inspection can wait for the next explicit read or restart.
		}
		return null;
	};
	const matches = (identity: FileIdentity) =>
		enabled() && fileIdentity(identity) === file_identity && identity.size === BigInt(size);
	// Metadata-only handoffs never trigger a read or repair of the original.
	const current = () => {
		const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		return !!stat?.isFile() && matches(stat);
	};
	return {
		current,
		delivery,
		matches,
		path,
		digest,
		size,
		file_identity,
		name:
			mode === "verified"
				? mediaFileName(id, position === 1 ? "video/mp4" : "image/jpeg", position)
				: originalFileName(id, position),
		pair: true,
		recheck,
		unavailable: recheck,
		async publish<T>(commit: () => Promise<T>, full = false) {
			const result = await delivery.publish(full, async () => {
				if (full) return current() ? commit() : null;
				const stat = await memberStat(path);
				if (!stat?.isFile() || !matches(stat)) return null;
				return commit();
			});
			if (result === null) await recheck();
			return result;
		},
	};
}
