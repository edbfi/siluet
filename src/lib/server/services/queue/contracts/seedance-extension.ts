import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { toapisOrigin } from "../../../../shared/providers/toapis-origin";
import type { ExtensionModel } from "../../../../shared/video-studio/seedance-extension";
import type { ImageJob } from "../../../db/image-job-store";
import { isTaskId } from "../../../providers/image-job";
import {
	extensionCountNote,
	type extensionEvidence,
} from "../../../providers/toapis/video/extension-evidence";
import { reviewIdV4, type reviewSigner } from "../review-signature";
import { contracts } from "./adapters";
import { sameContract } from "./single-claim";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type Key = {
	provider: "toapis";
	model: ExtensionModel;
	route: "POST /v1/videos/generations";
	operation: "video-extension";
};
type Claim = Pick<ImageJob, "id" | "revision" | "quote"> & {
	binding: string;
	video_terms: string;
	file_owner: string;
};
type Stored = ImageJob & { binding?: string; accepted_unknown?: number };
export const extensionBindingPrefix = "extension-mp4-v1:";
export const extensionRevision = "m8a-v1";
// A surviving marker only denies authority. Match the same key and value in
// Bun and Turso even in a damaged, deeply nested or duplicate-key contract.
function quotedAscii(text: string) {
	const pattern = [...text].map((char) => {
		const hex = char
			.charCodeAt(0)
			.toString(16)
			.replace(/[a-f]/g, (c) => `[${c}${c.toUpperCase()}]`);
		return `(?:${char}|\\\\u00${hex})`;
	});
	return `"${pattern.join("")}"`;
}
export const extensionRevisionMarker = new RegExp(
	`(?:^|[^\\\\])${quotedAscii("revision")}[ \\t\\n\\r]*:[ \\t\\n\\r]*${quotedAscii(extensionRevision)}`,
);

// Append-only issuance evidence. Hash canonical {evidence,note} for each
// approved 2026-12-15 measured extension, independently of live page pins.
const issuance = {
	"seedance-2-5": "728497a34f14b60a3773960611b59636eb2ea6559525d65bb7c1e690985b5f4d",
	"seedance-2-5-flash": "78157980a15f6b7af43516a66fcb9e9c3da5637b685db33ff99da9c50b86e26e",
} as const;

const modelId = (model: string): model is ExtensionModel =>
	model === "seedance-2-5" || model === "seedance-2-5-flash";

/** A batch shares the issued terms. Only a durable job carries the individual seals. */
export function extensionContract(model: ExtensionModel) {
	const { adapter, statusRoute } = contracts.toapis.video;
	return {
		v: 1,
		revision: extensionRevision,
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-extension",
		},
		origin: toapisOrigin,
		rowDigest: issuance[model],
		adapter,
		statusRoute,
		recovery: "business-id",
		submitObjects: ["generation.task"],
		result: {
			envelope: adapter,
			responseModel: model,
			type: "video",
			count: 1,
			primary: "required",
			fallback: "same-item",
		},
		formats: { sent: "mp4", expected: "video/mp4" },
		save: { seconds: 30, basis: "provider" },
	};
}

function sealed(sign: Sign, claim: Claim, model: ExtensionModel, task?: string) {
	const payload = extensionContract(model);
	const { id, binding, revision: credential, file_owner, video_terms, quote } = claim;
	const seal = sign(
		"extension-claim-v1",
		id,
		binding,
		credential,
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

/** Offline M8a only. The first-claim transaction supplies the accepted file
 * binding, signed statements, quote and credential revision after Review. */
export function extensionClaim(
	sign: Sign,
	key: Key,
	evidence: ReturnType<typeof extensionEvidence>,
	claim: Claim,
) {
	if (
		key.provider !== "toapis" ||
		key.route !== "POST /v1/videos/generations" ||
		key.operation !== "video-extension" ||
		!modelId(key.model) ||
		Object.keys(key).length !== 4 ||
		!reviewIdV4.test(claim.id) ||
		!/^[a-f0-9]{64}$/.test(claim.binding) ||
		!claim.file_owner ||
		!claim.video_terms ||
		!claim.quote ||
		!Number.isSafeInteger(claim.revision) ||
		claim.revision < 1
	)
		return null;
	const note = extensionCountNote(key.model, evidence);
	if (
		!note ||
		createHash("sha256").update(canonicalJson({ evidence, note })).digest("hex") !==
			issuance[key.model]
	)
		return null;
	const binding = extensionBindingPrefix + claim.binding;
	return {
		binding,
		contract: sealed(sign, { ...claim, binding }, key.model),
		business_id: `siluet-${claim.id}`,
		save_seconds: 30,
	} as const;
}

// A stripped contract or changed operation cannot select a legacy reader.
export function isExtensionClaim(job: Pick<Stored, "operation" | "binding" | "contract">) {
	if (job.operation === "video-extension" || job.binding?.startsWith(extensionBindingPrefix))
		return true;
	return !!job.contract && extensionRevisionMarker.test(job.contract);
}

export function authenticExtensionClaim(sign: Sign, job: Stored) {
	return job.file_stop === null && authenticExtensionMember(sign, job);
}

// A stopped upload can still replay its accepted Review or precede an authorized
// replacement. Authenticating its membership grants no read or Save permission.
export function authenticExtensionMember(sign: Sign, job: Stored) {
	const { id, binding, revision, quote, file_owner, video_terms, model, task_id, contract } = job;
	return (
		!!contract &&
		!!binding &&
		binding.startsWith(extensionBindingPrefix) &&
		!!video_terms &&
		!!file_owner &&
		job.provider === "toapis" &&
		modelId(model) &&
		job.operation === "video-extension" &&
		job.save_seconds === 30 &&
		job.accepted_unknown === 1 &&
		job.business_id === `siluet-${id}` &&
		job.file_references === 1 &&
		job.batch_id === null &&
		job.slot === null &&
		job.attempt === null &&
		(task_id === null || isTaskId(task_id)) &&
		sameContract(
			contract,
			sealed(
				sign,
				{ id, binding, revision, quote, file_owner, video_terms },
				model,
				task_id ?? undefined,
			),
		)
	);
}
