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
type Issued = ImageJob & Claim & { model: ExtensionModel; contract: string };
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

// SHA-256 of canonical {evidence,note} for each measured extension.
// Only the 2026-12-18 catalog and framing pair can issue a new claim.
const issuance = {
	"seedance-2-5": "c2e7056b654c3897b42a64fae5863b3e664b0836d940ba8431858b21565e1de2",
	"seedance-2-5-flash": "30d32cd3eeaf95389e48128d9d77ae823205c4525dc02e7ed0f3c548acd0cd16",
} as const;
const december15 = {
	"seedance-2-5": "728497a34f14b60a3773960611b59636eb2ea6559525d65bb7c1e690985b5f4d",
	"seedance-2-5-flash": "78157980a15f6b7af43516a66fcb9e9c3da5637b685db33ff99da9c50b86e26e",
} as const;

const modelId = (model: string): model is ExtensionModel =>
	model === "seedance-2-5" || model === "seedance-2-5-flash";

/** A batch shares the issued terms. Only a durable job carries the individual seals. */
export function extensionContract(model: ExtensionModel) {
	return profileFor(model, issuance[model]);
}

function profileFor(model: ExtensionModel, rowDigest: string) {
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
		rowDigest,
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

function sealed(
	sign: Sign,
	claim: Claim,
	profile: ReturnType<typeof extensionContract>,
	task?: string,
	receiptHostTag?: string,
) {
	const payload = { ...profile, ...(receiptHostTag && { receiptHostTag }) };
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
		contract: sealed(sign, { ...claim, binding }, extensionContract(key.model)),
		business_id: `siluet-${claim.id}`,
		save_seconds: 30,
	} as const;
}

// A stripped contract or changed operation cannot select a legacy reader.
export function isExtensionClaim(job: Pick<ImageJob, "operation" | "binding" | "contract">) {
	if (job.operation === "video-extension" || job.binding?.startsWith(extensionBindingPrefix))
		return true;
	return !!job.contract && extensionRevisionMarker.test(job.contract);
}

function hasClaimFields(job: ImageJob): job is Issued {
	const { id, binding, file_owner, video_terms, model, task_id, contract } = job;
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
		(task_id === null || isTaskId(task_id))
	);
}

// Only the evidence digest changed. Rebuild and compare the entire signed
// contract, including any receipt and task seals, before using that profile.
function issuedProfile(sign: Sign, job: ImageJob, tag?: string) {
	if (!hasClaimFields(job)) return;
	const { model, contract, task_id } = job;
	for (const rows of [issuance, december15]) {
		const profile = profileFor(model, rows[model]);
		if (sameContract(contract, sealed(sign, job, profile, task_id ?? undefined, tag)))
			return { job, profile };
	}
}

// URL canonicalizes case, IDNA and IP literals. Reparse after removing root
// dots because a numeric host ending in multiple dots can parse as a name.
function hostTag(sign: Sign, id: string, value: unknown) {
	const parsed = typeof value === "string" && URL.parse(value);
	if (!parsed) return;
	const host = parsed.hostname.replace(/\.+$/, "");
	if (!host) return;
	let canonical = URL.parse(`https://${host}/`)?.hostname;
	if (!canonical) return;
	const mapped = /^\[::ffff:([a-f0-9]+):([a-f0-9]+)\]$/.exec(canonical);
	if (mapped) {
		const high = Number.parseInt(mapped[1], 16);
		const low = Number.parseInt(mapped[2], 16);
		canonical = [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
	}
	return sign("extension-receipt-host-v1", id, canonical);
}

function pendingProfile(sign: Sign, job: ImageJob) {
	return (
		job.state === "submitting" &&
		job.file_stop === null &&
		job.submission_recorded_at === null &&
		job.task_id === null &&
		["waiting", "claimed", "uploading", "uploaded"].includes(job.file_phase ?? "") &&
		issuedProfile(sign, job)
	);
}

export function pendingExtension(sign: Sign, job: ImageJob): job is Issued {
	return !!pendingProfile(sign, job);
}

export function sealExtensionReceipt(sign: Sign, job: ImageJob, receiptURL: string) {
	const issued = pendingProfile(sign, job);
	if (!issued) return;
	const tag = hostTag(sign, job.id, receiptURL);
	if (tag) return sealed(sign, issued.job, issued.profile, undefined, tag);
}

function authenticatedReceipt(sign: Sign, job: ImageJob): string | undefined {
	if (!job.contract || job.file_stop !== null) return;
	switch (job.file_phase) {
		case "editing":
			if (job.task_id !== null || job.state !== "submitting" || job.submission_recorded_at !== null)
				return;
			break;
		case "edit-unknown":
			if (job.task_id !== null || job.state !== "unknown") return;
			break;
		case "edit-recorded":
			if (
				job.submission_recorded_at === null ||
				(job.task_id === null
					? job.state !== "rejected"
					: !["waiting", "running", "completed", "failed"].includes(job.state))
			)
				return;
			break;
		default:
			return;
	}
	let tag: unknown;
	try {
		tag = JSON.parse(job.contract)?.receiptHostTag;
	} catch {
		return;
	}
	if (typeof tag === "string" && /^[a-f0-9]{64}$/.test(tag) && issuedProfile(sign, job, tag))
		return tag;
}

export function authenticExtensionClaim(sign: Sign, job: ImageJob) {
	return !!authenticatedReceipt(sign, job);
}

// Exact replay may return a historical job ID even if the original handoff
// predated receipt tags. New batch members require proof of every prior send.
export function authenticExtensionMember(sign: Sign, job: ImageJob, handedOff: boolean | "replay") {
	if (handedOff === "replay")
		return !!issuedProfile(sign, job) || authenticExtensionClaim(sign, job);
	if (handedOff) return authenticExtensionClaim(sign, job);
	if (job.state === "submitting") return pendingExtension(sign, job);
	return (
		job.task_id === null &&
		(job.state === "unknown"
			? job.file_phase === "upload-unknown"
			: job.state === "rejected" &&
				["unsent", "stored", "upload-rejected"].includes(job.file_phase ?? "")) &&
		!!issuedProfile(sign, job)
	);
}

export function extensionDistinctOutput(
	job: ImageJob,
	sign: Sign | undefined,
	purpose: "result" | "transfer" = "result",
) {
	if (!sign) return;
	const tag = authenticatedReceipt(sign, job);
	if (!tag) return;
	const { id } = job;
	return (value: unknown) => {
		// A result needs a comparable host. During transfer only a confirmed
		// match revokes links. The URL policy still refuses invalid destinations.
		const candidate = hostTag(sign, id, value);
		return candidate === undefined ? purpose === "transfer" : !sameContract(tag, candidate);
	};
}
