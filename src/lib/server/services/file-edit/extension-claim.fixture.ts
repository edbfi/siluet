import { sql } from "drizzle-orm";
import type { ExtensionModel } from "../../../shared/video-studio/seedance-extension";
import type { ImageJob } from "../../db/image-job-store";
import type { InstallationTransaction } from "../../db/installation";
import { reviewSignerIn } from "../../db/review-signature";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { extensionClaim } from "../queue/contracts/seedance-extension";

export const december15 = {
	pricing: "aff1c62af52aa049a6e1f5bab6c605069e0cb3786dab7074fea74ae65ea3b630",
	catalog: "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486",
	framing: "f454ba8ce0733aa5c953184c0086ad4614113f16c3935eec04d55601f0e15e17",
};
export const previousRows = {
	"seedance-2-5": "728497a34f14b60a3773960611b59636eb2ea6559525d65bb7c1e690985b5f4d",
	"seedance-2-5-flash": "78157980a15f6b7af43516a66fcb9e9c3da5637b685db33ff99da9c50b86e26e",
};

// Reproduce the archived wire order and seals independently of the current issuer.
export function previousExtension(
	sign: Awaited<ReturnType<typeof reviewSignerIn>>,
	model: ExtensionModel,
	{
		id,
		binding,
		revision,
		file_owner,
		video_terms,
		quote,
	}: Pick<ImageJob, "id" | "binding" | "revision" | "file_owner" | "video_terms" | "quote">,
	{
		rowDigest = previousRows[model],
		host,
		task,
	}: { rowDigest?: string; host?: string; task?: string | null } = {},
) {
	if (!binding || !file_owner || !video_terms) throw Error("Incomplete extension fixture");
	const payload = {
		v: 1,
		revision: "m8a-v1",
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-extension",
		},
		origin: "https://api.toapis.com",
		rowDigest,
		adapter: "toapis-video-v1",
		statusRoute: "GET /v1/videos/generations/{task_id}",
		recovery: "business-id",
		submitObjects: ["generation.task"],
		result: {
			envelope: "toapis-video-v1",
			responseModel: model,
			type: "video",
			count: 1,
			primary: "required",
			fallback: "same-item",
		},
		formats: { sent: "mp4", expected: "video/mp4" },
		save: { seconds: 30, basis: "provider" },
		...(host && { receiptHostTag: sign("extension-receipt-host-v1", id, host) }),
	};
	const seal = sign(
		"extension-claim-v1",
		id,
		binding,
		revision,
		file_owner,
		video_terms,
		quote,
		`siluet-${id}`,
		payload,
	);
	return JSON.stringify({
		...payload,
		seal,
		...(task && { taskSeal: sign("original-task-v1", seal, task) }),
	});
}

export async function insertExtension(
	tx: InstallationTransaction,
	job: string,
	owner: string,
	model: string,
	time: number,
	evidence: "current" | "previous" = "current",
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
	const claim = {
		id: job,
		binding: sign("fixture", job),
		file_owner: owner,
		revision: 1,
		quote: "{}",
		video_terms: "[]",
	};
	const binding = `extension-mp4-v1:${claim.binding}`;
	const issued =
		evidence === "previous"
			? {
					binding,
					business_id: `siluet-${job}`,
					contract: previousExtension(sign, model, { ...claim, binding }),
				}
			: extensionClaim(sign, key, extensionEvidence(model), claim);
	if (!issued) throw Error("Missing claim");

	await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,model,operation,created_at,file_phase,file_owner,file_references,business_id,contract,video_terms,save_seconds)
					VALUES (${job},${issued.binding},'toapis',1,'{}',1,'submitting',${model},'video-extension',${time},'waiting',${owner},1,${issued.business_id},${issued.contract},'[]',30)`);
	return issued.contract;
}
