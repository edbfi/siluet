import { createHash } from "node:crypto";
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
import { startProviderFixtures } from "../fixtures/provider-connections";
import { captureTrial, paddedChunks } from "./gallery-capture-fixture";
import { fileIdentity } from "./mixed-gallery";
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
	const parts = paddedChunks(png, size);
	const release = Promise.withResolvers<void>();
	const hash = createHash("sha256");
	let sent = 0;
	let sha256 = "";
	return {
		route,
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

export async function seedreamProvider(workload: Route | "twins") {
	// For the unmeasured pair, deliver two small PNGs one row beyond the pixel limit.
	const images =
		workload === "twins"
			? [await transfer(1, "ordinary", "over20"), await transfer(2, "production", "over20")]
			: [
					await transfer(1, workload, g13Bounds.bytes),
					await transfer(
						2,
						workload,
						workload === "ordinary" ? g13Bounds.bytes : captureTrial.bytes,
					),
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
		async queue(page: Page, origin: string, index: number) {
			const post = async (path: string, data: unknown) => {
				const response = await ownerRequest(page).post(`${origin}/image/${path}`, {
					headers: { origin },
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
			const replay = async () => {
				expect(await post("queue", submit)).toEqual({ jobId });
			};
			await replay();
			return { jobId: jobId as string, replay };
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
		stop() {
			for (const image of images) image.release.resolve();
			return fixture.stop();
		},
	};
}
