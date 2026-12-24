import { join } from "node:path";
import { galleryImageLimits } from "../../../shared/gallery/limits";
import { originalName } from "../../db/gallery-original";
import type { Installation } from "../../db/installation";
import type { PairRetrySource } from "../../db/pair-retry";
import {
	type PairClassification,
	type PairFallback,
	type PairFile,
	pairOriginals,
	seedanceVerificationRecords,
} from "../../db/pair-verification";
import { TruncatedVideoError, UnsupportedVideoError } from "../video-media/errors";
import {
	happyWanPreviewTrial,
	saveProfile,
	type VideoProfile,
	videoByteLimit,
} from "../video-media/limits";
import { readVideoFile } from "../video-media/verify-video";
import {
	checkMember,
	fileIdentity,
	memberStat,
	memberUnchanged,
	sameIdentity,
} from "./file-integrity";
import { imageRefusal } from "./image-refusal";
import type { createSlots } from "./slots";
import { verifyPositionedImage } from "./verify-image";
import { videoRefusal } from "./video-refusal";

type Records = ReturnType<typeof pairOriginals>;
type Stat = Awaited<ReturnType<typeof memberStat>>;
// A failed hash is conclusive only while the same name still points to
// the same bytes. A concurrent restore must get a fresh local inspection.
function unchangedLoss(path: string, before: Stat) {
	return async () => {
		const after = await memberStat(path);
		return before && after
			? before.isFile() === after.isFile() && sameIdentity(before, after)
			: before === after;
	};
}

// A Seedance fallback is read-only until the survivor decision commits.
async function observePrior(
	installation: Installation,
	row: PairFile,
	signal?: AbortSignal,
	rehash = false,
): Promise<PairFallback> {
	signal?.throwIfAborted();
	const path = join(installation.directory, originalName(row.revision));
	const stat = await memberStat(path);
	signal?.throwIfAborted();
	if (
		!rehash &&
		stat?.isFile() &&
		stat.size === BigInt(row.size) &&
		fileIdentity(stat) === row.file_identity
	)
		return { signature: row.file_identity, unchanged: () => memberUnchanged(path, stat) };
	const checked = await checkMember(path, row, row.size, false, signal);
	return checked
		? { signature: fileIdentity(checked.identity), unchanged: checked.unchanged }
		: { unchanged: unchangedLoss(path, stat) };
}

export async function inspectPairFile(
	installation: Installation,
	records: Records,
	row: PairFile,
	signal?: AbortSignal,
	rehash = false,
) {
	// An unchanged stat alone cannot authorize inspecting a staged replacement.
	signal?.throwIfAborted();
	await records.checkInspection(row);
	const { signature, unchanged } = await observePrior(installation, row, signal, rehash);
	if (!signature) {
		const { fresh } = await records.change(row, { kind: "missing" }, unchanged, signal);
		return { fresh };
	}
	if (!rehash && signature === row.file_identity) return { fileIdentity: signature, unchanged };
	const { fresh } = await records.change(row, { kind: "restored", signature }, unchanged, signal);
	return { fresh, fileIdentity: signature, unchanged };
}

export async function reconcilePairFiles(installation: Installation, enabled: () => boolean) {
	const records = pairOriginals(installation, enabled);
	for (const row of await records.scan("original")) {
		if (!enabled()) return [];
		if (row.member.retirement?.candidate) continue;
		try {
			await inspectPairFile(installation, records, row);
		} catch (error) {
			// The worker retries these inspections locally, even after the last try.
			if (row.member.classification !== "damaged" || row.member.retirement) throw error;
		}
	}
	return records.scan();
}

export function pairVerification(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	verification: ReturnType<typeof createSlots>,
	readable?: Parameters<typeof pairOriginals>[2],
	retry?: Parameters<typeof pairOriginals>[3],
) {
	const records = pairOriginals(installation, enabled, readable, retry);
	return verifier(installation, enabled, now, verification, records, happyWanPreviewTrial);
}

/** Direct offline fixture only. The signed Seedance agreement requires ordinary D6 at 15 seconds. */
export function seedancePairVerification(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	verification: ReturnType<typeof createSlots>,
	source?: Omit<PairRetrySource, "now">,
) {
	const records = seedanceVerificationRecords(installation, enabled, source && { ...source, now });
	const { pending, finish } = verifier(
		installation,
		enabled,
		now,
		verification,
		records,
		saveProfile(15),
		true,
	);
	return { pending, finish };
}

function verifier(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	verification: ReturnType<typeof createSlots>,
	records: Records,
	profile: VideoProfile,
	seedance = false,
) {
	async function classify(snapshot: PairFile, signal: AbortSignal) {
		const check = () => {
			signal.throwIfAborted();
			if (!enabled()) throw Error("Pair verification stopped");
		};
		check();
		const row = await records.pending(snapshot);
		check();
		const path = join(installation.directory, originalName(row.revision));
		const stat = await memberStat(path);
		const video = row.position === 1;
		const oversize = row.size > (video ? videoByteLimit : galleryImageLimits.bytes);
		const checked = await checkMember<PairClassification>(
			path,
			row,
			row.size,
			!video && !oversize,
			signal,
			video && !oversize
				? async (file) => {
						check();
						try {
							const { info, presentedMilliseconds } = await readVideoFile(file, profile, check);
							return {
								classification: "verified",
								width: info.width,
								height: info.height,
								durationMs: presentedMilliseconds,
							};
						} catch (error) {
							if (error instanceof TruncatedVideoError)
								return { classification: "damaged", reason: "container" };
							if (error instanceof UnsupportedVideoError) return videoRefusal(error);
							throw error;
						}
					}
				: undefined,
		);
		check();
		let result = checked?.result;
		if (checked) {
			if (oversize) result = { classification: "unsupported", reason: "size" };
			else if (checked.bytes) {
				try {
					const { width, height } = await verifyPositionedImage(checked.bytes, "image/jpeg", false);
					result = { classification: "verified", width, height };
				} catch (error) {
					// Sharp reports a local processing timeout before any libvips details.
					if (error instanceof Error && /^timeout: \d+% complete\b/.test(error.message))
						throw error;
					result = imageRefusal(error, checked.bytes);
				}
			}
		}
		const original = seedance && row.member.candidate && row.member.original;
		const identity = checked?.identity ?? stat;
		const matches = checked?.unchanged ?? unchangedLoss(path, stat);
		const unchanged = async () => {
			// A hard link changes ctime on both names. Check the live inode,
			// including when the candidate could win without rehashing the prior.
			if (original && identity) {
				const prior = await memberStat(join(installation.directory, originalName(original)));
				if (prior && prior.dev === identity.dev && prior.ino === identity.ino) return false;
			}
			return matches();
		};
		const commit = async (target: PairFile, fallback?: PairFallback) => {
			if (!checked) return records.change(target, { kind: "missing" }, unchanged, signal, fallback);
			if (!result) throw Error("Missing verification result");
			return records.change(
				target,
				{ kind: "classify", result, signature: fileIdentity(checked.identity), now },
				unchanged,
				signal,
				fallback,
			);
		};
		check();
		const { prior } = await commit(row);
		if (prior) {
			if (seedance) {
				await commit(row, await observePrior(installation, prior, signal));
				return;
			}
			const inspected = await inspectPairFile(installation, records, prior, signal);
			const retry = await commit(
				inspected.fresh ?? row,
				inspected.unchanged && { unchanged: inspected.unchanged },
			);
			if (retry.prior) throw Error("Pair fallback changed");
		}
	}
	return {
		pending: () => records.scan(),
		priors: (includeHeld: boolean) => records.scan("prior", includeHeld),
		inspect: (row: PairFile, signal: AbortSignal) =>
			inspectPairFile(installation, records, row, signal),
		finish: (row: PairFile, signal: AbortSignal) =>
			row.position === 2
				? verification.run(signal, () => classify(row, signal))
				: classify(row, signal),
	};
}
