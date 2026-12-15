import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import {
	hasOriginalClaim,
	permitsCapture,
} from "../../src/lib/server/services/queue/contracts/original-claim";
import { reviewSigner } from "../../src/lib/server/services/queue/review-signature";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { g13Bounds } from "../fixtures/gallery-bounds";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { captureTrial, paddedChunks } from "./gallery-capture-fixture";
import { ownerRequest } from "./owner-session";

const settings = {
	size: "1:1",
	resolution: "2K",
	output_format: "png",
	background: "auto",
	enable_safety_checker: false,
};

async function transfer(index: number, size: number) {
	const prompt = `A lake in winter, view ${index}.`;
	const task = `poyo_mixed_${index}`;
	const png = await sharp({
		create: {
			width: 2048,
			height: 2048,
			channels: 3,
			background: index === 1 ? "#426388" : "#88a4bb",
		},
	})
		.png()
		.toBuffer();
	const parts = paddedChunks(png, size);
	const release = Promise.withResolvers<void>();
	const hash = createHash("sha256");
	let sent = 0;
	let sha256 = "";
	return {
		prompt,
		task,
		release,
		size,
		identity: () => ({ size, sha256 }),
		sent: () => sent,
		response() {
			let i = 0;
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					if (i === parts.length) {
						sha256 = hash.digest("hex");
						return controller.close();
					}
					// Flush headers without a length and hold back the final PNG chunk.
					if (i === parts.length - 1) await release.promise;
					else if (i) await Bun.sleep(3);
					const part = parts[i++];
					hash.update(part);
					sent += part.length;
					controller.enqueue(part);
				},
			});
			return new Response(body, { headers: { "content-type": "image/png" } });
		},
		heldBytes: size - parts[parts.length - 1].length,
	};
}

export async function seedreamProvider(guarded: boolean) {
	const images = [
		await transfer(1, g13Bounds.bytes),
		await transfer(2, guarded ? captureTrial.bytes : g13Bounds.bytes),
	];
	const posts: unknown[] = [];
	const downloads: string[] = [];
	let offline = false;
	// The loopback server must not cut off the deliberate hold before the trial stall deadline.
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return Response.json({ code: 200, data: { task_id: images[posts.length - 1]?.task } });
		}
		const status = images.find(({ task }) => path === `/poyo/status/${task}`);
		if (status)
			return Response.json({
				code: 200,
				data: {
					task_id: status.task,
					status: "finished",
					credits_amount: 7,
					files: [
						{
							file_type: "image",
							file_url: `https://93.184.216.34/result/image?task=${status.task}`,
						},
					],
				},
			});
		if (path === "/media/image") {
			const image = images.find(
				({ task }) => task === new URL(request.url).searchParams.get("task"),
			);
			if (!image || downloads.includes(image.task)) return new Response(null, { status: 400 });
			downloads.push(image.task);
			return image.response();
		}
		return null;
	}, 60);
	return {
		...fixture,
		images,
		async queue(page: Page, origin: string) {
			const ids: string[] = [];
			const post = async (path: string, data: unknown) => {
				const response = await ownerRequest(page).post(`${origin}/image/${path}`, {
					headers: { origin },
					data,
				});
				expect(response.status()).toBe(200);
				return response.json();
			};
			for (const { prompt } of images) {
				const input = {
					draft: { ...createSeedreamDraft("poyo"), prompt },
					count: 1,
					retryLimit: 0,
					acceptUnknown: false,
				};
				const review = await post("review", input);
				expect(review.quote.maxAttempts).toBe(1);
				if (guarded) expect(review.deliveryNotice).toContain("512 MiB for the original");
				else expect(review).not.toHaveProperty("deliveryNotice");
				const submit = { ...input, token: review.token, acceptUnknown: review.requiresConsent };
				const { jobId } = await post("queue", submit);
				expect(jobId).toBe(review.token.split(".")[0]);
				expect(await post("queue", submit)).toEqual({ jobId });
				ids.push(jobId);
			}
			expect(new Set(ids).size).toBe(2);
			return ids;
		},
		goOffline() {
			offline = true;
			expect(posts).toEqual(
				images.map(({ prompt }) => ({ model: "seedream-5.5", input: { prompt, ...settings } })),
			);
			expect(downloads.sort()).toEqual(images.map(({ task }) => task));
			expect(
				fixture.requests
					.filter(({ path }) => path.startsWith("/poyo/status/"))
					.map(({ path }) => path)
					.sort(),
			).toEqual(images.map(({ task }) => `/poyo/status/${task}`));
			expect(fixture.requests.filter(({ path }) => path === "/media/image")).toHaveLength(2);
			expect(fixture.requests.some(({ path }) => path === "/unexpected")).toBe(false);
			const hashes = images.map((image) => image.identity().sha256);
			for (const hash of hashes) expect(hash).toMatch(/^[a-f0-9]{64}$/);
			expect(new Set(hashes).size).toBe(2);
			return fixture.requests.length;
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
					expect(hasOriginalClaim(job)).toBe(guarded);
					if (guarded) {
						expect(JSON.parse(job.contract ?? "{}").delivery).toMatchObject({
							revision: "seedream-original-v1",
							settings,
							outputs: 1,
						});
						expect(await permitsCapture(job, captureTrial, () => reviewSigner(db))).toBe(true);
					}
				}
			} finally {
				await db.close();
			}
		},
		stop() {
			for (const image of images) image.release.resolve();
			return fixture.stop();
		},
	};
}
