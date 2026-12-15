import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { serverPeakBytes } from "../../scripts/gallery/text-frame-measurement";
import { deriveRows } from "../../scripts/media-catalog/derive";
import { textFrameCandidate } from "../../scripts/media-catalog/queue-build";
import type { TextFrameModel } from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { createDerivedVideoDraft } from "../../src/lib/shared/video-studio/derived-video";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { type TextFrameScenario, textFrameKey } from "../fixtures/video/text-frame-cases";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";

export const peakPath = (directory: string) => join(directory, "server-peak-rss");
export const buildRoot = () => {
	const root = process.env.SILUET_G14C_BUILD;
	if (!root) throw new Error("Prepare a G14c build and set SILUET_G14C_BUILD.");
	return root;
};

export function peakEnv(directory: string, env: Record<string, string>) {
	return {
		...env,
		BUN_OPTIONS: `${env.BUN_OPTIONS ?? ""} --preload ./tests/fixtures/peak-server-rss.ts`.trim(),
		SILUET_TEST_PEAK_RSS: peakPath(directory),
	};
}

export const readPeak = async (directory: string, unit: number) =>
	serverPeakBytes(await readFile(peakPath(directory), "utf8"), unit);

const rows = deriveRows();
export function candidateFor(model: TextFrameModel) {
	const row = rows.find((entry) => entry.model === model);
	const candidate = row && textFrameCandidate(row);
	if (!candidate) throw new Error(`Missing exact G14c candidate for ${model}.`);
	return candidate;
}

export function clipProvider(path: string) {
	const task = "poyo_g14c_fixture";
	let offline = false;
	let delivered = path;
	const submissions: unknown[] = [];
	const fixture = startProviderFixtures(async (request, route) => {
		if (offline) return new Response(null, { status: 503 });
		if (route === "/poyo/submit" && request.method === "POST") {
			submissions.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task, status: "not_started" } });
		}
		if (route === `/poyo/status/${task}`)
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					credits_amount: 7,
					files: [{ file_type: "video", file_url: "https://93.184.216.34/result/video" }],
				},
			});
		if (route === "/media/video") return new Response(Bun.file(delivered));
		return null;
	});
	return {
		...fixture,
		submissions,
		deliver: (path: string) => {
			delivered = path;
		},
		goOffline: () => {
			offline = true;
		},
	};
}

export async function connectVideo(
	page: Page,
	directory: string,
	provider: ReturnType<typeof clipProvider>,
) {
	const cache = join(dirname(directory), "pricing");
	await writeBundledPricing(cache);
	const env = { ...provider.env, XDG_CACHE_HOME: cache };
	const server = await startStudio(directory, "0", false, peakEnv(directory, env), buildRoot());
	try {
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, server.origin.origin, "poyo", providerFixtureKeys.poyo);
		return { server, env };
	} catch (error) {
		await server.stop();
		throw error;
	}
}

export async function queueClip(page: Page, origin: string, scenario: TextFrameScenario) {
	const row = candidateFor(scenario.model);
	const operationKey = textFrameKey(scenario.model);
	const draft = createDerivedVideoDraft(
		{ ...row, key: operationKey },
		"A runner crosses an empty bridge at sunrise",
	);
	Object.assign(draft.options, {
		resolution: "1080p",
		aspect_ratio: scenario.ratio,
		duration: row.save?.seconds,
	});
	const payload = { operationKey, draft, count: 1, retryLimit: 0, acceptUnknown: false };
	const client = ownerRequest(page);
	const headers = { origin };
	const response = await client.post(`${origin}/video/review`, { data: payload, headers });
	expect(response.status()).toBe(200);
	const review = await response.json();
	expect(review.blockers).toEqual([]);
	expect(review.wording.save).toContain(`${row.save?.seconds} seconds`);
	expect(review.wording.save).toContain("plus 1 second");
	if (scenario.allowance) {
		const { width, height } = scenario.shape;
		expect(review.wording.routing).toContain(
			`${width.toLocaleString("en-US")} × ${height.toLocaleString("en-US")}`,
		);
		expect(review.wording.routing).toContain("64 MiB");
		expect(review.wording.routing).toContain("8-bit SDR AVC");
		expect(review.wording.routing).toContain("incur a charge");
	}
	const started = performance.now();
	const queued = await client.post(`${origin}/video/queue`, {
		data: { ...payload, token: review.token, acceptUnknown: review.requiresConsent },
		headers,
	});
	expect(queued.status()).toBe(200);
	const { jobId } = await queued.json();
	expect(jobId).toMatch(/^[\da-f-]{36}$/);
	return { jobId, elapsed: () => performance.now() - started };
}
