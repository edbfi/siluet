import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { capture } from "../services/queue/contracts/original-delivery";
import { deliveryRevision } from "./delivery-revision";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork } from "./pair-completion";

export type Retirement = {
	kind: "promoted" | "rejected";
	position: 1 | 2;
	generation: 1;
	role: "video" | "image";
	revision: string;
	attempt: string;
	digest: string;
	survivor: string;
	rank: number;
	token: string;
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Validate both the displaced revision and the survivor. Only the candidate's
// writer can own the remaining charge, regardless of which original won.
export async function authenticRetirement(
	tx: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	m: {
		position: 1 | 2;
		rank: number | null;
		staging_token: string | null;
		bytes: number | null;
		original: string | null;
		writing_attempt: string | null;
		classification: string | null;
		details: string | null;
	},
	r: Retirement,
) {
	if (
		!r ||
		Object.keys(r).length !== 10 ||
		typeof r.attempt !== "string" ||
		typeof r.digest !== "string" ||
		r.generation !== 1 ||
		r.position !== m.position ||
		r.role !== (m.position === 1 ? "video" : "image") ||
		r.rank !== m.rank ||
		!m.rank ||
		!Number.isSafeInteger(r.rank) ||
		r.token !== m.staging_token ||
		m.bytes !== capture.bytes ||
		r.survivor !== m.original ||
		r.revision === m.original ||
		!uuid.test(r.attempt) ||
		!/^[a-f0-9]{64}$/.test(r.digest) ||
		r.attempt === m.writing_attempt ||
		r.revision !== deliveryRevision(job, r.attempt, m.position, r.digest) ||
		(r.kind === "promoted"
			? r.token !== m.writing_attempt || m.classification === "pending"
			: r.kind !== "rejected" || r.token !== r.attempt || m.classification !== "damaged")
	)
		return false;
	return !!(await tx.get(sql`SELECT 1 FROM gallery_original_removal WHERE job_id=${job.id} AND revision=${r.revision}
		AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE revision=${r.revision} OR writing_attempt=${r.attempt})
		AND NOT EXISTS (SELECT 1 FROM image_job WHERE save_attempt=${r.attempt})
		AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE attempt=${r.attempt})
		AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE attempt=${r.attempt} AND position<>${r.rank})`));
}

type BoundRetirement = { job: ImageJob; retirement: Retirement };
export function pairRetirements(installation: Installation, enabled: () => boolean) {
	return {
		async pending() {
			if (!enabled()) return [];
			return installation.use((db) =>
				db.transaction(async (tx) => {
					const jobs = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT job_id FROM gallery_original_removal`,
					);
					const rows: BoundRetirement[] = [];
					for (const { job_id } of jobs) {
						const work = await firstPairWork(tx, job_id, Number.MAX_SAFE_INTEGER, "settle");
						if (!work) continue;
						for (const { retirement } of work.members)
							if (retirement) rows.push({ job: work.job, retirement });
					}
					return enabled() ? rows : [];
				}),
			);
		},
		async finish(expected: BoundRetirement, unlinkAndSync: (revision: string) => Promise<void>) {
			const { job, retirement: r } = structuredClone(expected);
			if (!enabled()) return;
			const id = job.id;
			return installation.use((db) =>
				db.transaction(
					async (tx) => {
						const work = await firstPairWork(tx, id, Number.MAX_SAFE_INTEGER, "settle");
						const member = work?.members.find((m) => m.position === r.position);
						if (
							!enabled() ||
							!work ||
							!member?.details ||
							!member.retirement ||
							!isDeepStrictEqual(member.retirement, r) ||
							!isDeepStrictEqual(deliveryIdentity(job), deliveryIdentity(work.job))
						)
							return;
						await unlinkAndSync(member.retirement.revision);
						const tombstone = await tx.get(
							sql`DELETE FROM gallery_original_removal WHERE job_id=${id} AND revision=${r.revision} RETURNING revision`,
						);
						const charge = await tx.get(
							sql`DELETE FROM gallery_staging WHERE job_id=${id} AND media_position=${r.position} AND position=${r.rank} AND attempt=${r.token} AND bytes=${capture.bytes} RETURNING position`,
						);
						const updated = await tx.get(
							sql`UPDATE gallery_pair_member SET details=json_remove(details,'$.retirement') WHERE job_id=${id} AND position=${r.position} AND generation=1 AND details=${member.details} RETURNING position`,
						);
						if (
							!tombstone ||
							!charge ||
							!updated ||
							!(await firstPairWork(tx, id, Number.MAX_SAFE_INTEGER, "settle")) ||
							!enabled()
						)
							throw Error("Pair retirement did not commit");
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
