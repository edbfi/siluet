import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { pairCaptureJpegParts, pairJpegPins } from "../fixtures/video/pair-jpegs";
import { heldTransfer } from "./mixed-provider";
import { completedSave, queueSave, saveRequest } from "./pair-save-fixture";
import { videoPair } from "./wide-mixed-transfers";

export async function pairMixedProvider(path: string, mode: "landscape" | "portrait") {
	const root = process.env.SILUET_PAIR_JPEGS;
	if (!root) throw new Error("Missing guarded pair JPEG fixtures.");
	const bytes = Buffer.from(await Bun.file(join(root, "maximum.jpg")).arrayBuffer());
	expect(bytes.length).toBe(pairJpegPins.maximum.bytes);
	const MiB = 2 ** 20;
	const maximum = Array.from({ length: bytes.length / MiB }, (_, i) =>
		bytes.subarray(i * MiB, (i + 1) * MiB),
	);
	const { fixture, videos: clips } = await videoPair(path, mode);
	const { prompt, options, settings } = saveRequest(mode, true);
	const post = { ...settings, prompt };
	const videos = clips.map((clip, i) => ({
		...clip,
		task: `pair_mixed_${i}`,
		prompt,
		options,
		post,
	}));
	const images = videos.map(({ task }, i) => {
		const pin = i === 0 ? pairJpegPins.maximum : pairJpegPins.capture;
		return {
			...heldTransfer({
				task,
				kind: "image",
				imageType: "image/jpeg",
				route: "guarded",
				post,
				prompt,
				parts: i === 0 ? maximum : pairCaptureJpegParts(),
				size: pin.bytes,
			}),
			expectedSha256: pin.sha256,
		};
	});
	const transfers = [...videos, ...images];
	const submissions: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: "happywan" }] });
		if (path === "/toapis/video-submit") {
			submissions.push(await request.json());
			const id = videos[submissions.length - 1]?.task;
			return Response.json({ object: "generation.task", model: "happywan", id, status: "queued" });
		}
		const index = videos.findIndex(({ task }) => path === `/toapis/video-status/${task}`);
		if (index >= 0) {
			videos[index].ready();
			images[index].ready();
			return completedSave(videos[index].task, true);
		}
		if (path.startsWith("/media/")) {
			const query = new URL(request.url).search;
			const item = transfers.find(
				({ kind, task }) => path === `/media/${kind}` && query === `?task=${task}`,
			);
			if (!item || item.started()) return new Response(null, { status: 400 });
			return item.response();
		}
		return null;
	}, 60);
	return {
		...provider,
		fixture,
		videos,
		images,
		async queue(page: Page, origin: string, index: 0 | 1) {
			return queueSave(page, origin, mode, true, index === 0 ? "connect" : "reuse");
		},
		goOffline() {
			offline = true;
			expect(submissions).toEqual([post, post]);
			const key = providerFixtureKeys.restricted;
			const downloads = provider.requests.filter((r) => r.path.startsWith("/media/"));
			expect(provider.requests.filter((r) => !r.path.startsWith("/media/"))).toEqual([
				{ path: "/toapis/models", method: "GET", key },
				{ path: "/toapis/video-models", method: "GET", key },
				...videos.map(() => ({ path: "/toapis/video-submit", method: "POST", key: null })),
				...videos.map(({ task }) => ({
					path: `/toapis/video-status/${task}`,
					method: "GET",
					key: null,
				})),
			]);
			expect(downloads.sort((a, b) => a.path.localeCompare(b.path))).toEqual(
				[...images, ...videos].map(({ kind }) => ({
					path: `/media/${kind}`,
					method: "GET",
					key: null,
				})),
			);
			for (const item of transfers) {
				expect(item.sent()).toBe(item.size);
				expect(item.identity().sha256).toBe(item.expectedSha256);
				item.timing();
			}
			return {
				submits: submissions.length,
				status: provider.requests.filter((r) => r.path.startsWith("/toapis/video-status/")).length,
				downloads: downloads.length,
			};
		},
		stop() {
			for (const item of transfers) item.release.resolve();
			return provider.stop();
		},
	};
}
