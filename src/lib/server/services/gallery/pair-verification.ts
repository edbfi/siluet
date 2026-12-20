import { join } from "node:path";
import { galleryImageLimits } from "../../../shared/gallery/limits";
import { originalName } from "../../db/gallery-original";
import type { Installation } from "../../db/installation";
import { type PairClassification, type PairFile, pairOriginals } from "../../db/pair-verification";
import { TruncatedVideoError, UnsupportedVideoError } from "../video-media/errors";
import { happyWanPreviewTrial, videoByteLimit } from "../video-media/limits";
import { readVideoFile } from "../video-media/verify-video";
import { checkMember, fileIdentity, memberStat, sameIdentity } from "./file-integrity";
import { imageRefusal } from "./image-refusal";
import type { createSlots } from "./slots";
import { verifyPositionedImage } from "./verify-image";
import { videoRefusal } from "./video-refusal";

type Records = ReturnType<typeof pairOriginals>;
type Stat = Awaited<ReturnType<typeof memberStat>>;
// A failed hash is conclusive only while the same name still points to
// the same bytes. A concurrent restore must get a fresh local inspection.
async function lost(
	records: Records,
	row: PairFile,
	path: string,
	before: Stat,
	signal?: AbortSignal,
) {
	await records.change(
		row,
		{ kind: "missing" },
		async () => {
			const after = await memberStat(path);
			return before && after ? sameIdentity(before, after) : before === after;
		},
		signal,
	);
}

export async function reconcilePairFiles(installation: Installation, enabled: () => boolean) {
	const records = pairOriginals(installation, enabled);
	const pending: PairFile[] = [];
	for (const row of await records.scan(false)) {
		if (!enabled()) return [];
		const path = join(installation.directory, originalName(row.revision));
		const stat = await memberStat(path);
		if (
			!stat?.isFile() ||
			stat.size !== BigInt(row.size) ||
			fileIdentity(stat) !== row.file_identity
		) {
			const checked = await checkMember(path, row, row.size, false);
			if (!checked) {
				await lost(records, row, path, stat);
				continue;
			}
			const signature = fileIdentity(checked.identity);
			await records.change(row, { kind: "restored", signature }, checked.unchanged);
			row.member.file_identity = row.file_identity = signature;
		}
		if (row.member.classification === "pending") pending.push(row);
	}
	return enabled() ? pending : [];
}

export function pairVerification(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	verification: ReturnType<typeof createSlots>,
) {
	const records = pairOriginals(installation, enabled);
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
							const { info, presentedMilliseconds } = await readVideoFile(
								file,
								happyWanPreviewTrial,
								check,
							);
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
		if (!checked) return lost(records, row, path, stat, signal);
		let result = checked.result;
		if (oversize) result = { classification: "unsupported", reason: "size" };
		else if (checked.bytes) {
			try {
				const { width, height } = await verifyPositionedImage(checked.bytes, "image/jpeg", false);
				result = { classification: "verified", width, height };
			} catch (error) {
				// Sharp reports a local processing timeout before any libvips details.
				if (error instanceof Error && /^timeout: \d+% complete\b/.test(error.message)) throw error;
				result = imageRefusal(error, checked.bytes);
			}
		}
		check();
		if (!result) throw Error("Missing verification result");
		await records.change(
			row,
			{ kind: "classify", result, signature: fileIdentity(checked.identity), savedAt: now() },
			checked.unchanged,
			signal,
		);
	}
	return {
		pending: () => records.scan(),
		finish: (row: PairFile, signal: AbortSignal) =>
			row.position === 2
				? verification.run(signal, () => classify(row, signal))
				: classify(row, signal),
	};
}
