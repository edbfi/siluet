import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { galleryImageLimits } from "../../shared/gallery/limits";
import {
	happyWanPreviewTrial,
	pictureFits,
	saveBounds,
	videoByteLimit,
} from "../services/video-media/limits";
import type { Installation } from "./installation";
import { sameDelivery } from "./job-delivery";
import { firstPairWork, seedanceCompletionWork } from "./pair-completion";
import { initialPairSql, isolatedPairSql } from "./pair-isolation";
import { type PairFile, pairFile } from "./pair-verification";

// Classification, staging and the sibling can progress during a long copy.
// Pin only the immutable delivery fields of the authenticated primary.
export function pin({ member, ...row }: PairFile) {
	return {
		...row,
		attempt: member.writing_attempt,
		role: row.position === 1 ? "video" : "image",
		generation: member.generation,
		cause: member.cause,
	};
}

export type PairMode = "original" | "verified" | "seedance-original" | "seedance-verified";
export function pairMode(mode: PairMode) {
	return {
		seedance: mode === "seedance-original" || mode === "seedance-verified",
		verified: mode === "verified" || mode === "seedance-verified",
	};
}

const seedanceDuration = saveBounds(15).presented * 1000;
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;

export function publication({ member: m, position, size, revision }: PairFile, seedance = false) {
	const { width, height, saved_at, duration_ms } = m;
	if (
		m.outcome !== "saved" ||
		m.classification !== "verified" ||
		m.candidate ||
		m.revision !== revision ||
		m.reason !== null ||
		m.due !== null ||
		m.hold !== null ||
		m.attempt !== null ||
		!width ||
		!height ||
		saved_at === null ||
		!Number.isSafeInteger(saved_at) ||
		saved_at < 0
	)
		return;
	if (
		seedance &&
		(m.claimed_at !== null || !positive(size) || !positive(width) || !positive(height))
	)
		return;
	if (position === 1) {
		if (size > videoByteLimit || duration_ms === null || duration_ms < 1) return;
		if (seedance) {
			if (
				!Number.isSafeInteger(duration_ms) ||
				duration_ms > seedanceDuration ||
				!pictureFits(width, height, undefined)
			)
				return;
		} else {
			const { edge, area } = happyWanPreviewTrial.displayed;
			if (
				duration_ms > happyWanPreviewTrial.bounds.presented * 1000 ||
				width > edge ||
				height > edge ||
				width * height > area
			)
				return;
		}
	} else if (
		duration_ms !== null ||
		size > galleryImageLimits.bytes ||
		width > galleryImageLimits.edge ||
		height > galleryImageLimits.edge ||
		width * height > galleryImageLimits.pixels
	)
		return;
	return { width, height, saved_at, duration_ms };
}

export async function pairDelivery(
	installation: Installation,
	id: string,
	position: 1 | 2,
	revision: string,
	enabled: () => boolean,
	mode: PairMode = "original",
) {
	const { seedance, verified } = pairMode(mode);
	const read = seedance ? seedanceCompletionWork : firstPairWork;
	const lookup = () =>
		installation.use((db) =>
			db.transaction(async (tx) => {
				if (!enabled()) return;
				const work = await read(tx, id, Number.MAX_SAFE_INTEGER, "settle");
				if (!work) return;
				const member = work.members.find((m) => m.position === position && m.original === revision);
				const row = member && pairFile(work, member);
				if (row && enabled()) return { row, job: work.job };
			}),
		);
	if (!enabled()) return;
	const initial = await lookup();
	if (!initial) return;
	const { job } = initial;
	const handle = pin(initial.row);
	const saved = verified ? publication(initial.row, seedance) : undefined;
	if (verified && !saved) return;
	const matches = (row: PairFile) =>
		isDeepStrictEqual(handle, pin(row)) &&
		(!saved || isDeepStrictEqual(saved, publication(row, seedance)));
	const { digest, size, file_identity, role, attempt, generation } = handle;
	const current = sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
		AND state='completed' AND completion_seen=1 AND save_hold IS NULL AND save_outcome IS NULL AND ${initialPairSql} AND ${isolatedPairSql}
		AND EXISTS(SELECT 1 FROM gallery_pair_member m JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position
			WHERE m.job_id=image_job.id AND m.position=${position} AND m.generation=${generation} AND m.cause=${handle.cause}
			AND o.candidate=0 AND o.available=1 AND o.kind=${role} AND o.revision=${revision} AND o.writing_attempt=${attempt}
			AND o.digest=${digest} AND o.size=${size} AND o.file_identity=${file_identity}
			${
				saved
					? sql`AND o.classification='verified' AND o.reason IS NULL AND m.outcome='saved' AND m.revision=o.revision
			AND m.width=${saved.width} AND m.height=${saved.height} AND m.saved_at=${saved.saved_at} AND m.duration_ms IS ${saved.duration_ms}
			AND m.attempt IS NULL AND m.claimed_at IS NULL AND m.hold IS NULL AND m.due IS NULL
			AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=m.job_id AND position=m.position AND candidate=1)
			AND NOT EXISTS (SELECT 1 FROM gallery_original_removal WHERE job_id=m.job_id AND revision=o.revision)`
					: sql.empty()
			})`;
	return {
		handle,
		async inspect() {
			const fresh = await lookup();
			// Only retirement cleanup may update a survivor while the displaced file is reserved.
			if (
				fresh &&
				!fresh.row.member.attempt &&
				!fresh.row.member.retirement &&
				(!seedance || !fresh.row.member.candidate) &&
				matches(fresh.row)
			)
				return fresh.row;
		},
		// Serialize only the short release of an already checked chunk or file.
		publish<T>(full: boolean, commit: () => Promise<T>) {
			return installation.use(async (db) => {
				if (!enabled()) return null;
				// Reauthenticate both generations when a sibling starts a retry during playback.
				// The HappyWan shortcut cannot establish Seedance ownership of both writers.
				if (seedance || full || job.save_outcome !== null || !(await db.get(current))) {
					const work = await read(db, id, Number.MAX_SAFE_INTEGER, "settle");
					const member = work?.members.find((m) => m.position === position);
					const row = member && work && pairFile(work, member);
					if (!row || !matches(row)) return null;
				}
				return enabled() ? commit() : null;
			});
		},
	};
}
