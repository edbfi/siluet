import { timingSafeEqual } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import type { ImageJob } from "../../db/image-job-store";
import {
	type C2Issuer,
	c2Issuers,
	c2Key,
	c2Options,
	c2Profile,
} from "../../providers/poyo/c2-qualification";
import { poyoVideoContract } from "./contract";
import type { reviewSigner } from "./review-signature";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;

type Claim = Pick<ImageJob, "id" | "revision"> & { binding: string };

function sealed(
	sign: Sign,
	{ id, revision, binding }: Claim,
	digest: string,
	request: string,
	catalog?: string,
) {
	const contract = {
		...poyoVideoContract(c2Key, digest, catalog),
		c2: { profile: c2Profile, options: c2Options, request },
	};
	return JSON.stringify({
		...contract,
		seal: sign("c2-claim-v1", id, revision, binding, 30, contract),
	});
}

/** The accepted Review binding and the request MAC both cover the prompt. Neither reveals it. */
export function c2Contract(sign: Sign, claim: Claim, digest: string, body: PoyoVideoBody) {
	const request = sign("c2-request-v1", claim.id, canonicalJson(body));
	return sealed(sign, claim, digest, request);
}

/** Rebuild the exact signed v1 contract at its historical catalog revision, without a row lookup. */
export function contractC2Colour(
	sign: Sign,
	job: ImageJob & { binding?: string },
	issuers: readonly C2Issuer[] = c2Issuers,
) {
	if (
		!job.contract ||
		job.save_seconds !== 30 ||
		job.provider !== c2Key.provider ||
		job.model !== c2Key.model ||
		job.operation !== c2Key.operation ||
		typeof job.binding !== "string"
	)
		return;
	try {
		const stored = JSON.parse(job.contract);
		if (
			!issuers.some(
				({ digest, profile }) => digest === stored.rowDigest && profile === c2Profile,
			) ||
			typeof stored.revision !== "string" ||
			!stored.revision ||
			typeof stored.c2?.request !== "string" ||
			!/^[a-f0-9]{64}$/.test(stored.c2.request)
		)
			return;
		const expected = Buffer.from(
			sealed(
				sign,
				{ id: job.id, revision: job.revision, binding: job.binding },
				stored.rowDigest,
				stored.c2.request,
				stored.revision,
			),
		);
		const actual = Buffer.from(job.contract);
		if (actual.length === expected.length && timingSafeEqual(actual, expected))
			return "bt709" as const;
	} catch {
		// Missing or unreadable claims retain ordinary D6.
	}
}
