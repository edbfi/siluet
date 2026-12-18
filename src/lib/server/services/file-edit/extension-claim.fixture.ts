import { sql } from "drizzle-orm";
import type { InstallationTransaction } from "../../db/installation";
import { reviewSignerIn } from "../../db/review-signature";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { extensionClaim } from "../queue/contracts/seedance-extension";

export async function insertExtension(
	tx: InstallationTransaction,
	job: string,
	owner: string,
	model: string,
	time: number,
) {
	// This fixture starts after admission, with the same per-job seal required at acknowledgement.

	if (model !== "seedance-2-5" && model !== "seedance-2-5-flash") throw Error("Unexpected edition");
	const sign = await reviewSignerIn(tx);
	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "video-extension",
	} as const;
	const issued = extensionClaim(sign, key, extensionEvidence(model), {
		id: job,
		binding: sign("fixture", job),
		file_owner: owner,
		revision: 1,
		quote: "{}",
		video_terms: "[]",
	});
	if (!issued) throw Error("Missing claim");

	await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,model,operation,created_at,file_phase,file_owner,file_references,business_id,contract,video_terms,save_seconds)
					VALUES (${job},${issued.binding},'toapis',1,'{}',1,'submitting',${model},'video-extension',${time},'waiting',${owner},1,${issued.business_id},${issued.contract},'[]',30)`);
	return issued.contract;
}
