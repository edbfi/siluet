import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { type ImageJob, isVideoJob } from "./image-job-store";
import { deliveryIdentity } from "./job-delivery";
import { readProviderKey } from "./provider-key";

/** One store operation, including all visible attempts on one history page.
 * Load only for a live window. Never reuse key material across requests. */
export function resultCrypto(installation: { id: string; directory: string }) {
	let root: Buffer | null | undefined;
	let secret: Buffer | undefined;
	return {
		async forJob(job: ImageJob, origin: string) {
			if (root === undefined)
				root = await readProviderKey(installation.directory).catch(() => null);
			if (!root) return null;
			secret ??= Buffer.from(hkdfSync("sha256", root, installation.id, "result-links-v1", 32));
			return jobKeys(installation.id, job, origin, root, secret);
		},
		[Symbol.dispose]() {
			root?.fill(0);
			secret?.fill(0);
		},
	};
}

export type ResultKeys = ReturnType<typeof jobKeys>;

/** Reconstruct the submission route and immutable claim even after credential removal. */
function jobKeys(
	installationId: string,
	job: ImageJob,
	origin: string,
	root: Buffer,
	secret: Buffer,
) {
	const {
		id,
		provider,
		revision,
		operation,
		model,
		business_id,
		task_id,
		binding,
		contract,
		video_terms,
	} = deliveryIdentity(job);
	const route =
		provider === "poyo"
			? "POST /api/generate/submit"
			: isVideoJob(job)
				? "POST /v1/videos/generations"
				: "POST /v1/images/generations";
	const identity = [
		"result-links-v1",
		installationId,
		id,
		provider,
		origin,
		revision,
		operation,
		model,
		route,
		business_id,
		task_id,
		binding,
		contract,
		video_terms,
		job.created_at,
		job.submission_recorded_at,
	];
	const digestKey = Buffer.from(
		hkdfSync("sha256", root, JSON.stringify([installationId, id]), "result-digests-v1", 32),
	);
	const mac = (data: unknown[]) =>
		createHmac("sha256", digestKey).update(JSON.stringify(data)).digest("hex");
	const aad = (fields: unknown[]) => Buffer.from(JSON.stringify([...identity, ...fields]));
	return {
		digest: (url: string) => mac(["url", url]),
		sealHistory: (fields: unknown[]) => mac(["history", ...identity, ...fields]),
		// Metadata reads can check the entire envelope without opening any URL.
		sealLink: (fields: unknown[], encrypted: string) =>
			mac(["link", ...identity, ...fields, encrypted]),
		encrypt(fields: unknown[], url: string) {
			const nonce = randomBytes(12);
			const cipher = createCipheriv("aes-256-gcm", secret, nonce);
			cipher.setAAD(aad(fields));
			return Buffer.concat([
				nonce,
				cipher.update(url, "utf8"),
				cipher.final(),
				cipher.getAuthTag(),
			]).toString("base64");
		},
		decrypt(fields: unknown[], encrypted: string) {
			const payload = Buffer.from(encrypted, "base64");
			const cipher = createDecipheriv("aes-256-gcm", secret, payload.subarray(0, 12));
			cipher.setAAD(aad(fields));
			cipher.setAuthTag(payload.subarray(-16));
			const clear = cipher.update(payload.subarray(12, -16));
			try {
				cipher.final();
				return clear.toString("utf8");
			} finally {
				clear.fill(0);
			}
		},
	};
}
