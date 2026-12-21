import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type { Installation } from "./installation";
import { sameDelivery } from "./job-delivery";
import { firstPairWork } from "./pair-completion";
import { type PairFile, pairFile } from "./pair-verification";

// Classification, staging and the sibling can progress during a long copy.
// Pin only the immutable delivery fields of the authenticated primary.
function pin({ member, ...row }: PairFile) {
	return {
		...row,
		attempt: member.writing_attempt,
		role: row.position === 1 ? "video" : "image",
		generation: 1,
	};
}

export async function pairDelivery(
	installation: Installation,
	id: string,
	position: 1 | 2,
	revision: string,
	enabled: () => boolean,
) {
	const lookup = () =>
		installation.use((db) =>
			db.transaction(async (tx) => {
				if (!enabled()) return;
				const work = await firstPairWork(tx, id, Number.MAX_SAFE_INTEGER, "settle");
				if (!work) return;
				const member = work.members.find((m) => m.position === position && m.original === revision);
				const row = member && pairFile(work, member);
				if (row && enabled()) return { row, job: work.job };
			}),
		);
	const initial = await lookup();
	if (!initial) return;
	const { job } = initial;
	const handle = pin(initial.row);
	const { digest, size, file_identity, role, attempt, generation } = handle;
	const current = sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
		AND state='completed' AND completion_seen=1 AND save_hold IS NULL AND save_due IS NULL AND save_attempt IS NULL AND save_outcome IS NULL
		AND EXISTS(SELECT 1 FROM gallery_pair_member m JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position
			WHERE m.job_id=image_job.id AND m.position=${position} AND m.generation=${generation} AND m.cause='completion'
			AND o.candidate=0 AND o.available=1 AND o.kind=${role} AND o.revision=${revision} AND o.writing_attempt=${attempt}
			AND o.digest=${digest} AND o.size=${size} AND o.file_identity=${file_identity})`;
	return {
		handle,
		async inspect() {
			const fresh = await lookup();
			// Timed retirement must choose the surviving revision before recording loss.
			if (
				fresh &&
				!fresh.row.member.attempt &&
				!fresh.row.member.retirement?.candidate &&
				isDeepStrictEqual(handle, pin(fresh.row))
			)
				return fresh.row;
		},
		// Serialize only the short release of an already checked chunk or file.
		publish<T>(full: boolean, commit: () => Promise<T>) {
			return installation.use(async (db) => {
				if (!enabled()) return null;
				if (full) {
					const work = await firstPairWork(db, id, Number.MAX_SAFE_INTEGER, "settle");
					const member = work?.members.find((m) => m.position === position);
					const row = member && work && pairFile(work, member);
					if (!row || !isDeepStrictEqual(handle, pin(row))) return null;
				} else if (!(await db.get(current))) return null;
				return enabled() ? commit() : null;
			});
		},
	};
}
