import { isDeepStrictEqual } from "node:util";
import type { ImageJob } from "../../../db/image-job-store";

// Offline Pro text trial, 2026-12-21. Already issued profiles must remain
// readable independently of the current catalog, provider guides and limits.
const MiB = 1024 * 1024;
const frame = Object.freeze({ edge: 2176, area: 2_088_960 });
const preview = Object.freeze({
	version: "seedance-1.0-pro-avc-sdr-v1",
	seconds: 10,
	allowance: 1,
	bytes: 64 * MiB,
	movieBytes: 4 * MiB,
	contentCredentialsBytes: MiB,
	displayed: frame,
	coded: frame,
	videoSamples: 660,
	audioSamples960: 567,
});

// The Pro entry, inputs and evidence are identical at both revisions. Issue only the
// current one. Claims sealed at the earlier one remain readable.
const earlierRevision = "695a32515d1b52cfe63fbdee6c81f557e9e06205";

export const seedanceGenerationV6 = Object.freeze({
	poyoRevision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
	operationKey: Object.freeze({
		provider: "poyo",
		model: "seedance-1.0-pro",
		route: "POST /api/generate/submit",
		operation: "text-to-video",
	}),
	rowDigest: "0b2fe43b94c9bde841f3c36b1bfdd84ef5c0536fc0fb9543ef9db11676f362ff",
	evidence: Object.freeze({
		origin: "https://api.poyo.ai",
		submit: "https://api.poyo.ai/api/generate/submit",
		status: "540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb",
		specSha256: "a4e78b7ee114d83239c6b31c2bb00f0cc4c4d52329682209b6457a6d532a7476",
		modelPage: "d1a8fc7e2543d63208abe3bbbc95dfe9aaf20b1c428c7d22a91599523b04e8f1",
		// seedanceProTextEvidence binds the URL, Pro heading and 1080p rows for both durations.
		bytePlus: "d06adbc9b8df8a0ebe5caac98ab991e9b13161a35d357164926c5cc12c9b4a99",
	}),
	framing:
		"Poyo.ai chooses the frame. Siluet infers the preview bounds from BytePlus examples for 5 and 10 seconds. The exact dimensions are unknown.",
	delivery: Object.freeze({
		version: "shared-single-video-v1",
		capture: Object.freeze({
			bytes: 512 * MiB,
			headersMs: 60_000,
			stallMs: 30_000,
			totalMs: 600_000,
		}),
		exportBytes: 512 * MiB,
		freeBytes: 512 * MiB,
		preview,
		notice: [
			"Siluet can save an original up to 512 MiB. Allow another 512 MiB for each local export and keep an additional 512 MiB free.",
			"Preview requires a verified progressive AVC SDR MP4 with optional AAC-LC audio, up to 64 MiB, 2,176 pixels per edge and 2,088,960 total pixels. The 10-second limit allows one extra second for rounding.",
			"You can export a saved original from Jobs even if preview is unavailable. Poyo.ai may charge even if Save fails.",
		].join(" "),
	}),
});

export function seedanceProfile(seconds: 5 | 10) {
	const { operationKey, rowDigest, evidence, framing, delivery } = seedanceGenerationV6;
	return {
		issuer: "shared-original",
		version: 6,
		kind: "single-video",
		profile: "seedance-1.0-pro-text-v1",
		operationKey,
		rowDigest,
		evidence,
		settings: Object.freeze({
			duration: seconds,
			resolution: "1080p",
			enable_safety_checker: false,
		}),
		result: { count: 1, roles: ["video"] },
		frames: 0,
		references: 0,
		referenceAudio: false,
		correlation: null,
		delivery,
		framing,
	} as const;
}

export function matchesSeedanceGeneration(
	profile: unknown,
	job: Pick<ImageJob, "provider" | "model" | "operation" | "save_seconds">,
): boolean {
	const { operationKey } = seedanceGenerationV6;
	return (
		job.provider === operationKey.provider &&
		job.model === operationKey.model &&
		job.operation === operationKey.operation &&
		job.save_seconds === preview.seconds &&
		(isDeepStrictEqual(profile, seedanceProfile(5)) ||
			isDeepStrictEqual(profile, seedanceProfile(10)))
	);
}

// Freeze the provider envelope independently of future adapter changes.
export const seedanceEnvelope = Object.freeze({
	v: 1,
	operationKey: seedanceGenerationV6.operationKey,
	revision: seedanceGenerationV6.poyoRevision,
	rowDigest: seedanceGenerationV6.rowDigest,
	adapter: "poyo-video-v1",
	statusRoute: "GET /api/generate/status/{task_id}",
	result: Object.freeze({ envelope: "poyo-video-v1", responseModel: "none" }),
});
/** The issued revision to compare with a stored one. Any other value fails that comparison. */
export function seedanceRevision(stored: unknown) {
	return stored === earlierRevision ? earlierRevision : seedanceGenerationV6.poyoRevision;
}

export function seedanceStamp(value: unknown): value is string {
	return (
		typeof value === "string" && /^[0-9a-f]{40} [0-9a-f]{40} seedance-pro-candidate$/.test(value)
	);
}
