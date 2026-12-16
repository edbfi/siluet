import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { originalName } from "../../src/lib/server/db/gallery-original";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import {
	hasOriginalClaim,
	permitsCapture,
	permitsProductionSeedream,
} from "../../src/lib/server/services/queue/contracts/original-claim";
import {
	productionToken,
	reviewSigner,
	tokenFormat,
} from "../../src/lib/server/services/queue/review-signature";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { g13Bounds } from "../fixtures/gallery-bounds";
import { captureTrial, paddedChunks } from "./gallery-capture-fixture";
import { fileIdentity } from "./mixed-gallery";
import { heldTransfer, mixedProvider } from "./mixed-provider";
import { ownerRequest } from "./owner-session";

const settings = {
	size: "1:1",
	resolution: "2K",
	output_format: "png",
	background: "auto",
	enable_safety_checker: false,
};

type Route = "ordinary" | "guarded" | "production";

async function transfer(index: number, route: Route, bytes: number | "over20") {
	const twin = bytes === "over20";
	const size = twin ? 1024 * 1024 : bytes;
	const prompt = twin ? "A lake in winter." : `A lake in winter, view ${index}.`;
	const task = `poyo_mixed_${index}`;
	const png = await sharp({
		create: {
			width: twin ? 5000 : 2048,
			height: twin ? 4001 : 2048,
			channels: 3,
			background: index === 1 ? "#426388" : "#88a4bb",
		},
	})
		.png()
		.toBuffer();
	return heldTransfer({
		route,
		task,
		prompt,
		kind: "image",
		size,
		parts: paddedChunks(png, size),
		post: { model: "seedream-5.5", input: { prompt, ...settings } },
	});
}

export async function seedreamProvider(
	workload: Route | "twins" | "h3-twins",
	videos: ReturnType<typeof heldTransfer>[] = [],
) {
	// The H3 twin uses one small, verifiable image behind the two video submissions.
	// The Seedream twins use two small PNGs one row beyond the pixel limit.
	const images =
		workload === "h3-twins"
			? [await transfer(1, "production", 1024 * 1024)]
			: workload === "twins"
				? [await transfer(1, "ordinary", "over20"), await transfer(2, "production", "over20")]
				: [
						await transfer(1, workload, g13Bounds.bytes),
						await transfer(
							2,
							workload,
							workload === "ordinary" ? g13Bounds.bytes : captureTrial.bytes,
						),
					];
	return {
		...mixedProvider(workload === "h3-twins" ? [...videos, ...images] : [...images, ...videos]),
		images,
		async queue(page: Page, origin: string, index: number) {
			const post = async (path: string, data: unknown, root = origin) => {
				const response = await ownerRequest(page).post(`${root}/image/${path}`, {
					headers: { origin: root },
					data,
				});
				expect(response.status()).toBe(200);
				return response.json();
			};
			const { prompt, route } = images[index];
			const input = {
				draft: { ...createSeedreamDraft("poyo"), prompt },
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			};
			const review = await post("review", input);
			expect(review.quote.maxAttempts).toBe(1);
			expect(review.token).toMatch(route === "production" ? productionToken : tokenFormat);
			if (route === "ordinary") expect(review).not.toHaveProperty("deliveryNotice");
			else {
				expect(review.deliveryNotice).toContain("512 MiB for the original");
				const extra =
					"During export, also allow 64 MiB for a video plus space for other saves and uploads in progress.";
				if (route === "production") expect(review.deliveryNotice).toContain(extra);
				else expect(review.deliveryNotice).not.toContain(extra);
			}
			const submit = { ...input, token: review.token, acceptUnknown: review.requiresConsent };
			const { jobId } = await post("queue", submit);
			expect(jobId).toBe(review.token.split(".")[0]);
			const replay = async (root = origin) => {
				expect(await post("queue", submit, root)).toEqual({ jobId });
			};
			await replay();
			return { jobId: jobId as string, replay };
		},
		async checkClaims(directory: string, ids: string[]) {
			const db = await openInstallation(directory);
			try {
				for (const [i, id] of ids.entries()) {
					const job = await db.use((tx) =>
						tx.get<ImageJob & { binding: string }>(sql`SELECT * FROM image_job WHERE id=${id}`),
					);
					if (!job) throw new Error("Missing Seedream job");
					expect(job.task_id).toBe(images[i].task);
					expect(job.batch_id).toBeNull();
					expect(JSON.parse(job.quote).maxAttempts).toBe(1);
					expect(job.state).toBe("completed");
					const { route, identity } = images[i];
					const signer = () => reviewSigner(db);
					expect(hasOriginalClaim(job)).toBe(route !== "ordinary");
					expect(await permitsCapture(job, captureTrial, signer)).toBe(route === "guarded");
					expect(await permitsProductionSeedream(job, signer)).toBe(route === "production");
					// Gallery and Download alone look the same after a verified legacy Save.
					const originals = await db.use((tx) =>
						tx.all<{
							revision: string;
						}>(sql`SELECT revision, position, size, digest, classification, reason, available, candidate
							FROM gallery_original WHERE job_id=${id}`),
					);
					if (route === "ordinary") expect(originals).toEqual([]);
					else {
						const { size, sha256 } = identity();
						const reason =
							workload === "twins" ? "dimensions" : size === captureTrial.bytes ? "size" : null;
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
						// Gallery can retain a separate hard link even if the original is gone.
						if (!reason) {
							const path = join(directory, originalName(originals[0].revision));
							expect(await fileIdentity(path)).toEqual(identity());
						}
						expect(JSON.parse(job.contract ?? "{}").delivery).toMatchObject({
							revision: "seedream-original-v1",
							settings,
							outputs: 1,
						});
					}
				}
			} finally {
				await db.close();
			}
		},
	};
}
