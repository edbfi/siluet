import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { poyoHappyWanDigest } from "../../scripts/gallery/happywan-measurement";
import { originalName } from "../../src/lib/server/db/gallery-original";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import {
	hasOriginalClaim,
	permitsCapture,
	permitsProductionOriginal,
} from "../../src/lib/server/services/queue/contracts/original-claim";
import { statements } from "../../src/lib/server/services/queue/derived-video/wording";
import {
	reviewIdV4,
	reviewSigner,
	sharedToken,
	tokenFormat,
} from "../../src/lib/server/services/queue/review-signature";
import { writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { wideClips, wideMixedPins, writeWideClip } from "../fixtures/video/wide-preview";
import { captureTrial } from "./gallery-capture-fixture";
import { fileIdentity } from "./mixed-gallery";
import { heldTransfer } from "./mixed-provider";
import { ownerRequest } from "./owner-session";

const MiB = 2 ** 20;
export const modes = ["ordinary", "landscape", "portrait"] as const;
type Mode = (typeof modes)[number];
const operationKey = {
	provider: "poyo",
	model: "happywan",
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;
async function sourceClip(path: string, mode: Mode) {
	const marked = mode !== "ordinary";
	const width = mode === "landscape" ? 2206 : 946;
	const wide = wideClips.find((c) => c.width === width && c.seconds === 46);
	if (!wide) throw new Error("Missing wide extrema fixture.");
	const fixture = marked
		? await writeWideClip(path, wide)
		: await writeTextFrameClip(
				path,
				{ width: 1920, height: 1080, seconds: 46, fps: 60 },
				{ interleave: true },
			);
	expect(fixture).toMatchObject({
		seconds: 46,
		fps: 60,
		moovBytes: 4 * MiB,
		bytes: 64 * MiB,
		videoSamples: 2760,
		audioSamples: 2317,
	});
	return fixture;
}

function request(mode: Mode, index: number) {
	const ratio = mode === "landscape" ? "21:9" : mode === "portrait" ? "adaptive" : "16:9";
	const options = { duration: 45, resolution: "1080p", aspect_ratio: ratio, generate_audio: true };
	const prompt = `Sunrise over the lake, view ${index}.`;
	const post = {
		model: "happywan",
		input: {
			...options,
			prompt,
			reference_task_type: "auto",
			return_last_frame: false,
			output_format: "mp4",
		},
	};
	return {
		prompt,
		post,
		options,
		marked: mode !== "ordinary",
		expectedSha256: wideMixedPins[mode][index],
	};
}

export async function saveVideo(path: string, mode: Exclude<Mode, "ordinary">, task: string) {
	const fixture = await sourceClip(path, mode);
	const file = Bun.file(path);
	const identity = await fileIdentity(path);
	const video = {
		...request(mode, 0),
		task,
		identity: () => identity,
		first: Buffer.from(await file.slice(0, 32).arrayBuffer()),
		last: Buffer.from(await file.slice(identity.size - 32).arrayBuffer()),
	};
	return { fixture, video, file };
}

export async function videoPair(path: string, mode: Mode) {
	const fixture = await sourceClip(path, mode);
	const bytes = Buffer.from(await Bun.file(path).arrayBuffer());
	const paddingOffset = bytes.readUInt32BE(0) + fixture.moovBytes + 8 + fixture.encodedSampleBytes;
	const header = bytes.subarray(paddingOffset, paddingOffset + 32);
	expect(header.subarray(4, 8).toString()).toBe("free");
	expect(header.readUInt32BE()).toBe(bytes.length - paddingOffset);
	const base: Buffer[] = Array.from({ length: 64 }, (_, i) =>
		bytes.subarray(i * MiB, (i + 1) * MiB),
	);
	const videos = [0, 1].map((index) => {
		const input = request(mode, index);
		const { prompt, post, marked } = input;
		const parts = base.slice();
		if (index === 1) {
			// Make the second header ineligible for the D6 overlap probe, even in the ordinary run.
			const at = paddingOffset + 8;
			const chunk = Math.floor(at / MiB);
			const changed = Buffer.from(parts[chunk]);
			changed[at % MiB] = 0x53;
			parts[chunk] = changed;
			if (marked) {
				// Append a separate 448 MiB free box. Retain the exact 64 MiB all-maxima first clip.
				const prefix = Buffer.alloc(MiB, 0x53);
				prefix.writeUInt32BE(captureTrial.bytes - bytes.length);
				prefix.write("free", 4, "ascii");
				// Pace the padding in larger chunks inside the poster deadline. Hold the final MiB.
				const padding = Buffer.alloc(8 * MiB, 0x53);
				parts.push(
					prefix,
					...Array<Buffer>(55).fill(padding),
					padding.subarray(0, 6 * MiB),
					padding.subarray(0, MiB),
				);
			}
		}
		return {
			...heldTransfer({
				kind: "video",
				task: `poyo_wide_mixed_${index}`,
				prompt,
				post,
				size: parts.reduce((total, part) => total + part.length, 0),
				parts,
				route: marked ? "guarded" : "ordinary",
			}),
			...input,
			first: parts[0].subarray(0, 32),
			last: parts[parts.length - 1].subarray(-32),
			header,
			paddingOffset,
		};
	});
	return { fixture, videos };
}
type Transfer = ReturnType<typeof request> & {
	task: string;
	identity(): { size: number; sha256: string };
};

export function wideCalls(requests: { path: string }[]) {
	return {
		submits: requests.filter((r) => r.path === "/poyo/submit").length,
		status: requests.filter((r) => r.path.startsWith("/poyo/status/")).length,
		downloads: requests.filter((r) => r.path.startsWith("/media/")).length,
		balance: requests.filter((r) => r.path === "/poyo/balance").length,
	};
}

export async function queueWide(
	page: Page,
	origin: string,
	item: Transfer,
	workload: "isolated" | "mixed",
) {
	const post = async (path: string, data: unknown, root = origin, status = 200) => {
		const response = await ownerRequest(page).post(`${root}/video/${path}`, {
			headers: { origin: root },
			data,
		});
		expect(response.status()).toBe(status);
		return response.json();
	};
	// Match the composer work in the HappyWan automatic Save control.
	const batch =
		workload === "isolated"
			? { composer: crypto.randomUUID(), revision: 0, attachments: [] }
			: undefined;
	const input = {
		batch,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		draft: {
			model: "happywan",
			operation: "text-to-video",
			prompt: item.prompt,
			options: item.options,
		},
		operationKey,
	};
	const review = await post("review", input);
	expect(review.blockers).toEqual([]);
	expect(review.quote.maxAttempts).toBe(1);
	expect(review.preview).toEqual(item.post);
	expect(review.requiresConsent).toBe(true);
	expect(review.requiresAcknowledgement).toBe(true);
	expect(review.token).toMatch(item.marked ? sharedToken : tokenFormat);
	if (item.marked) expect(review.wording.save).toContain("512 MiB");
	else expect(review.wording.save).not.toContain("512 MiB");
	const submit = {
		...input,
		batch: batch && { ...batch, terms: review.batch.terms, acceptUploadCost: false },
		token: review.token,
		acceptUnknown: true,
		acknowledgeD4: true,
	};
	const jobId: string = review.token.split(".")[0];
	if (workload === "mixed") await post("queue", { ...input, token: review.token }, origin, 400);
	const replay = async (root = origin) => {
		expect(await post("queue", submit, root)).toEqual({ jobId });
	};
	const queuedAt = performance.now();
	await replay();
	if (workload === "mixed") await replay();
	return { jobId, replay, queuedAt, disclosures: statements(review.wording), quote: review.quote };
}
export async function checkWideClaims(
	directory: string,
	videos: Transfer[],
	jobs: Awaited<ReturnType<typeof queueWide>>[],
) {
	const db = await openInstallation(directory);
	try {
		for (const [i, { jobId: id, disclosures, quote }] of jobs.entries()) {
			const job = await db.use((tx) =>
				tx.get<ImageJob & { binding: string }>(sql`SELECT * FROM image_job WHERE id=${id}`),
			);
			if (!job) throw new Error("Missing HappyWan job");
			const video = videos[i];
			const marked = video.marked;
			expect(video.identity().sha256).toBe(video.expectedSha256);
			expect(job).toMatchObject({
				task_id: video.task,
				batch_id: null,
				save_seconds: 45,
				state: "completed",
				model: "happywan",
				operation: "text-to-video",
			});
			expect(JSON.parse(job.quote)).toEqual(quote);
			expect(JSON.parse(job.video_terms ?? "null")).toEqual(disclosures);
			const contract = JSON.parse(job.contract ?? "null");
			expect(contract).toMatchObject({ operationKey, rowDigest: poyoHappyWanDigest });
			const signer = () => reviewSigner(db);
			expect(hasOriginalClaim(job)).toBe(marked);
			expect(await permitsCapture(job, captureTrial, signer)).toBe(false);
			expect(await permitsProductionOriginal(job, signer)).toBe(marked);
			const originals = await db.use((tx) =>
				tx.all<{
					revision: string;
				}>(sql`SELECT revision, position, size, digest, classification, reason, available, candidate
				FROM gallery_original WHERE job_id=${id}`),
			);
			if (!marked) {
				expect(job.id).toMatch(reviewIdV4);
				expect(originals).toEqual([]);
				continue;
			}
			expect(job.binding).toMatch(/^original-shared-single-v3:[0-9a-f]{64}$/);
			expect(contract).toMatchObject({
				inputTags: [],
				seal: expect.stringMatching(/^[0-9a-f]{64}$/),
				taskSeal: expect.stringMatching(/^[0-9a-f]{64}$/),
				delivery: {
					issuer: "shared-original",
					version: 3,
					kind: "single-video",
					operationKey,
					rowDigest: poyoHappyWanDigest,
					settings: video.options,
				},
			});
			const reason = i === 1 ? "size" : null;
			const { size, sha256 } = video.identity();
			expect(originals).toEqual([
				{
					revision: expect.any(String),
					position: 1,
					size,
					digest: sha256,
					classification: reason ? "unsupported" : "verified",
					reason,
					available: 1,
					candidate: 0,
				},
			]);
			expect(await fileIdentity(join(directory, originalName(originals[0].revision)))).toEqual(
				video.identity(),
			);
		}
	} finally {
		await db.close();
	}
}
