import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { deliveryRevision } from "../../src/lib/server/db/delivery-revision";
import { originalName } from "../../src/lib/server/db/gallery-original";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { validPairClaim } from "../../src/lib/server/services/queue/contracts/happywan-pair-claim";
import { validSharedClaim } from "../../src/lib/server/services/queue/contracts/shared-video-claim";
import { reviewSigner, sharedToken } from "../../src/lib/server/services/queue/review-signature";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";
import { connectProvider, ownerRequest } from "./owner-session";

const operationKey = {
	provider: "toapis",
	model: "happywan",
	operation: "text-to-video",
	route: "POST /v1/videos/generations",
};
const prompt = "Sunrise over the lake.";
const key = providerFixtureKeys.restricted;
const task = { object: "generation.task", model: "happywan", id: "pair_wide" };
const status = `/toapis/video-status/${task.id}`;

export function completedSave(id: string, paired: boolean) {
	const base = "https://93.184.216.34/result";
	const result = {
		url: `${base}/video?task=${id}`,
		...(paired && { last_frame_url: `${base}/image?task=${id}` }),
	};
	return Response.json({
		...task,
		id,
		status: "completed",
		progress: 100,
		billing: { status: "settled", credits: "5", cost_usd: "0.025" },
		result: { type: "video", data: [result] },
	});
}

export function saveProvider(video: Bun.BunFile, image: Bun.BunFile | null) {
	const submissions: unknown[] = [];
	let offline = false;
	let statusAt = 0;
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: "happywan" }] });
		if (path === "/toapis/video-submit") {
			submissions.push(await request.json());
			return Response.json({ ...task, status: "queued" });
		}
		if (path === status) {
			statusAt = performance.now();
			return completedSave(task.id, !!image);
		}
		if (path === "/media/video")
			return new Response(video, { headers: { "Content-Type": "video/mp4" } });
		if (image && path === "/media/image")
			return new Response(image, { headers: { "Content-Type": "image/jpeg" } });
		return null;
	}, 30);
	return {
		...fixture,
		statusAt: () => statusAt,
		goOffline(settings: object) {
			offline = true;
			expect(submissions).toEqual([{ ...settings, prompt }]);
			const auth = image ? null : key;
			expect(fixture.requests.slice(0, 4)).toEqual([
				{ path: "/toapis/models", method: "GET", key },
				{ path: "/toapis/video-models", method: "GET", key },
				{ path: "/toapis/video-submit", method: "POST", key: auth },
				{ path: status, method: "GET", key: auth },
			]);
			const paths = image ? ["/media/image", "/media/video"] : ["/media/video"];
			const downloads = fixture.requests.slice(4).sort((a, b) => a.path.localeCompare(b.path));
			expect(downloads).toEqual(paths.map((path) => ({ path, method: "GET", key: null })));
			return {
				submits: submissions.length,
				status: fixture.requests.filter((r) => r.path === status).length,
				downloads: downloads.length,
			};
		},
	};
}

export function saveRequest(mode: "landscape" | "portrait", paired: boolean) {
	const options = {
		duration: 45,
		resolution: "1080p",
		ratio: mode === "landscape" ? "21:9" : "adaptive",
		audio: true,
		watermark: false,
		...(paired && { return_last_frame: true }),
	};
	const settings = {
		...options,
		model: "happywan",
		reference_task_type: "auto",
		disable_nsfw: false,
		output_format: "mp4",
		return_last_frame: paired,
	};
	return { options, settings, prompt };
}

export async function queueSave(
	page: Page,
	origin: string,
	mode: "landscape" | "portrait",
	paired: boolean,
	connection: "connect" | "reuse" = "connect",
) {
	const post = async (path: string, data: unknown) => {
		const response = await ownerRequest(page).post(origin + path, { data, headers: { origin } });
		expect(response.status()).toBe(200);
		return response.json();
	};
	if (connection === "connect") {
		await connectProvider(page, origin, "toapis", key);
		await post("/providers/inventory", { scope: "video" });
	}
	const { options, settings } = saveRequest(mode, paired);
	const input = {
		batch: { composer: crypto.randomUUID(), revision: 0, attachments: [] },
		operationKey,
		draft: { model: "happywan", operation: "text-to-video", prompt, options },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const review = await post("/video/review", input);
	expect(review.blockers).toEqual([]);
	expect(review.preview).toEqual({ ...settings, prompt });
	expect(review.token).toMatch(sharedToken);
	const id: string = review.token.split(".")[0];
	const queuedAt = performance.now();
	expect(
		await post("/video/queue", {
			...input,
			batch: { ...input.batch, terms: review.batch.terms, acceptUploadCost: false },
			token: review.token,
			acceptUnknown: true,
			acceptTerms: true,
		}),
	).toEqual({ jobId: id });
	return { id, settings, queuedAt };
}

export function checkSaveClaim(
	job: ImageJob,
	{ id, settings }: Pick<Awaited<ReturnType<typeof queueSave>>, "id" | "settings">,
	taskId: string,
) {
	const paired = settings.return_last_frame;
	expect(job).toMatchObject({
		id,
		state: "completed",
		save_seconds: 45,
		task_id: taskId,
		batch_id: null,
	});
	expect(JSON.parse(job.billing ?? "null")).toEqual({
		status: "settled",
		credits: "5",
		usd: "0.025",
	});
	expect(JSON.parse(job.contract ?? "null").delivery).toMatchObject({
		issuer: "shared-original",
		version: paired ? 3 : 8,
		kind: paired ? "video-and-last-frame" : "single-video",
		rowDigest: "be301e1dae3a67278dd3490acd4b8ddca2be4dcc16439acdac6468d57acb5535",
		operationKey,
		settings,
		result: { count: 1, roles: paired ? ["video", "last-frame"] : ["video"] },
	});
}

export type SavedFile = { bytes: number; sha256: string };
export async function checkSave(
	archive: string,
	directory: string,
	{ id, settings }: Awaited<ReturnType<typeof queueSave>>,
	files: SavedFile[],
) {
	const paired = settings.return_last_frame;
	const { openInstallation, markerVersion }: typeof import("../../src/lib/server/db/installation") =
		await import(resolve(archive, "src/lib/server/db/installation.ts"));
	expect(markerVersion).toBe(paired ? "p15" : "v15");
	const installation = await openInstallation(directory);
	try {
		const sign = await reviewSigner(installation);
		const jobs = await installation.use((tx) => tx.all<ImageJob>(sql`SELECT * FROM image_job`));
		expect(jobs).toHaveLength(1);
		const [job] = jobs;
		checkSaveClaim(job, { id, settings }, task.id);
		expect(paired ? validPairClaim(job, sign) : validSharedClaim(job, sign)).toBe(true);
		const originals = await installation.use((tx) =>
			tx.all<{ writing_attempt: string }>(
				sql`SELECT * FROM gallery_original WHERE job_id=${id} ORDER BY position`,
			),
		);
		expect(originals).toHaveLength(files.length);
		const revisions: string[] = [];
		for (const [index, file] of files.entries()) {
			const position = index + 1;
			const row = originals[index];
			const revision = deliveryRevision(job, row.writing_attempt, position, file.sha256);
			expect(row).toMatchObject({
				revision,
				position,
				size: file.bytes,
				digest: file.sha256,
				classification: "verified",
				available: 1,
				candidate: 0,
			});
			expect(await fileIdentity(join(directory, originalName(revision)))).toEqual(file);
			revisions.push(revision);
		}
		await providerStore(installation).remove("toapis");
		return revisions;
	} finally {
		await installation.close();
	}
}
