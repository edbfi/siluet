import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { originalName } from "../../src/lib/server/db/gallery-original";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import {
	hasOriginalClaim,
	permitsCapture,
	permitsProductionOriginal,
} from "../../src/lib/server/services/queue/contracts/original-claim";
import {
	h3Token,
	reviewSigner,
	tokenFormat,
} from "../../src/lib/server/services/queue/review-signature";
import { h3MaxOperation } from "../../src/lib/shared/media-catalog/registry";
import { box } from "../fixtures/video/mp4-boxes";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { captureTrial } from "./gallery-capture-fixture";
import { fileIdentity } from "./mixed-gallery";
import { heldTransfer } from "./mixed-provider";
import { ownerRequest } from "./owner-session";

const MiB = 1024 * 1024;
const settings = { duration: 5, resolution: "768p", aspect_ratio: "16:9" };
type Route = "ordinary" | "production";

export function h3Transfer(route: Route, index: number, twins = false) {
	const prompt = twins ? "A heron lands." : `A heron lands, view ${index}.`;
	const task = `poyo_h3_mixed_${index}`;
	const clip = h3MaxShape();
	const bytes = index === 1 && route === "production" ? captureTrial.bytes : 64 * MiB;
	const free = box("free");
	free.writeUInt32BE(bytes - clip.length);
	// A repeated buffer keeps the fixture server outside the measured workload.
	const padding = Buffer.alloc(MiB, 0x53 + index);
	const prefix = Buffer.concat([clip, free], MiB);
	prefix.fill(0x53 + index, clip.length + free.length);
	// Twins get small EBML bodies marked as WebM, unsupported by both D6 paths.
	const parts = twins
		? [Buffer.from("1a45dfa3874282847765626d", "hex"), Buffer.alloc(512, index)]
		: [prefix, ...Array<Buffer>(bytes / MiB - 1).fill(padding)];
	return {
		...heldTransfer({
			kind: "video",
			prompt,
			task,
			route,
			parts,
			size: twins ? parts[0].length + parts[1].length : bytes,
			post: { model: "h3-max", input: { prompt, ...settings, enable_safety_checker: false } },
		}),
		route,
		// D6 reads 32 bytes at each top-level header. Distinguish the two clips
		// even on ordinary Save where both padding boxes have the same size.
		paddingOffset: clip.length,
		header: parts[0].subarray(clip.length, clip.length + 32),
		first: parts[0].subarray(0, 32),
		last: parts[parts.length - 1].subarray(-32),
	};
}
type Transfer = ReturnType<typeof h3Transfer>;

export async function queueH3(page: Page, origin: string, item: Transfer) {
	const post = async (path: string, data: unknown, root = origin, status = 200) => {
		const response = await ownerRequest(page).post(`${root}/video/${path}`, {
			headers: { origin: root },
			data,
		});
		expect(response.status()).toBe(status);
		return response.json();
	};
	const input = {
		count: 1,
		retryLimit: 0,
		acceptTerms: false,
		draft: { prompt: item.prompt, ...settings },
		operationKey: h3MaxOperation.key,
	};
	const review = await post("review", input);
	expect(review.preview).toEqual(item.post);
	expect(review.blockers).toEqual([]);
	expect(review.quote.maxAttempts).toBe(1);
	expect(review.token).toMatch(item.route === "production" ? h3Token : tokenFormat);
	const notice = review.disclosures.at(-1);
	if (item.route === "production") {
		for (const text of [
			"512 MiB for the original",
			"512 MiB for each local export",
			"64 MiB for a legacy video",
			"H.264/AAC MP4",
			"Jobs",
			"may charge",
		])
			expect(notice).toContain(text);
	} else {
		expect(notice).toContain("MP4 files up to 15 seconds");
		expect(notice).not.toContain("512 MiB");
	}
	const { token } = review;
	await post("queue", { ...input, token }, origin, 400);
	const submit = { ...input, token, acceptTerms: true };
	const jobId: string = token.split(".")[0];
	const replay = async (root = origin) => {
		expect(await post("queue", submit, root)).toEqual({ jobId });
	};
	expect(await post("queue", submit)).toEqual({ jobId });
	await replay();
	return { jobId, replay, disclosures: review.disclosures, quote: review.quote };
}

export async function checkH3Claims(
	directory: string,
	videos: Transfer[],
	jobs: Awaited<ReturnType<typeof queueH3>>[],
	twins = false,
) {
	const db = await openInstallation(directory);
	try {
		for (const [i, { jobId: id, disclosures, quote }] of jobs.entries()) {
			const job = await db.use((tx) =>
				tx.get<ImageJob & { binding: string }>(sql`SELECT * FROM image_job WHERE id=${id}`),
			);
			if (!job) throw new Error("Missing H3 Max job");
			const video = videos[i];
			const marked = video.route === "production";
			expect(job).toMatchObject({
				task_id: video.task,
				batch_id: null,
				save_seconds: 15,
				state: "completed",
				model: "h3-max",
				operation: "text-to-video",
			});
			expect(JSON.parse(job.quote)).toEqual(quote);
			expect(JSON.parse(job.video_terms ?? "null")).toEqual(disclosures);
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
				expect(originals).toEqual([]);
				continue;
			}
			expect(JSON.parse(job.contract ?? "{}")).toMatchObject({
				issuer: "h3-max-production-v1",
				submit: "POST https://api.poyo.ai/api/generate/submit",
				delivery: { revision: "h3-max-original-v1", notice: disclosures.at(-1), outputs: 1 },
			});
			const reason = twins ? "format" : i === 1 ? "size" : null;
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
