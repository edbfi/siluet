import { sql } from "drizzle-orm";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import type { PairMember } from "./pair-completion";
import { reviewSignerIn } from "./review-signature";

// Manufacture an advanced offline state without a second submission or status read.
export async function stagePairIntent(
	tx: InstallationTransaction,
	id: string,
	generation: Record<1 | 2, number>,
	causes: Partial<Record<1 | 2, PairMember["cause"]>> = {},
	withheld?: 1 | 2,
) {
	const job = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
	if (!job) throw Error("Missing job");
	const tuples = [];
	for (const position of [2, 1] as const) {
		const n = generation[position];
		const cause = causes[position] ?? (n === 1 ? "completion" : "retry");
		const row = await tx.get<{
			cutoff: number | null;
		}>(sql`UPDATE gallery_pair_member SET generation=${n},cause=${cause}
			WHERE job_id=${id} AND position=${position} RETURNING json_extract(details,'$.retryUntil') AS cutoff`);
		if (!row) throw Error("Missing member");
		tuples.push([position, n, cause, row.cutoff]);
	}
	const sign = await reviewSignerIn(tx);
	const expiry =
		job.expires_at === null
			? { type: "null", value: null }
			: { type: "integer", value: String(job.expires_at) };
	const raw = JSON.stringify(
		withheld
			? {
					pairIntent: 2,
					withheld,
					seal: sign("pair-intent-v2", deliveryIdentity(job), expiry, tuples, withheld),
				}
			: {
					pairIntent: 1,
					seal: sign("pair-intent-v1", deliveryIdentity(job), expiry, tuples),
				},
	);
	await tx.run(sql`UPDATE image_job SET save_outcome=${raw} WHERE id=${id}`);
}
