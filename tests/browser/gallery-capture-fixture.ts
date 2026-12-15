import { createHash } from "node:crypto";
import type { CaptureBudget } from "../../src/lib/server/services/gallery/capture";
import { padPng } from "../fixtures/gallery-bounds";
import { uprightPng } from "../fixtures/local-image";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { box } from "../fixtures/video/mp4-boxes";
import { h3Acknowledgement, h3Finished, h3Task } from "../fixtures/video/poyo-h3";
import { h3MaxShape } from "../fixtures/video/real-clips";

const MiB = 1024 * 1024;
// Calibration inputs only. No shipping runtime or Review depends on these numbers.
export const captureTrial = {
	bytes: 512 * MiB,
	headersMs: 60_000,
	stallMs: 30_000,
	totalMs: 600_000,
} satisfies CaptureBudget;

export function paddedChunks(png: Buffer, bytes: number, tailMiB = 1) {
	const ihdrEnd = 8 + 8 + png.readUInt32BE(8) + 4;
	const chunk = padPng(png, png.length + MiB).subarray(ihdrEnd, ihdrEnd + MiB);
	return [
		png.subarray(0, ihdrEnd),
		...Array<Buffer>(bytes / MiB - tailMiB).fill(chunk),
		padPng(png, tailMiB * MiB).subarray(ihdrEnd),
	];
}

// Each body hits the trial ceiling without allocating a full-size buffer.
// Reuse a complete private PNG chunk after IHDR and append one MP4 free box.
async function bodies() {
	const repeat = (chunk: Buffer) => Array<Buffer>(captureTrial.bytes / MiB - 1).fill(chunk);
	const png = await uprightPng();
	const video = h3MaxShape();
	const header = box("free");
	header.writeUInt32BE(captureTrial.bytes - video.length);
	return {
		image: paddedChunks(png, captureTrial.bytes),
		second: paddedChunks(png, captureTrial.bytes, 2),
		video: [Buffer.concat([video, header], MiB), ...repeat(Buffer.alloc(MiB, 0x53))],
	};
}

export async function captureProvider() {
	const chunks = await bodies();
	const all = Promise.withResolvers<void>();
	const opened = new Set<string>();
	const digests = new Map<string, string>();
	function media(kind: keyof typeof chunks) {
		const parts = chunks[kind];
		const hash = createHash("sha256");
		let index = 0;
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				if (index === parts.length) {
					digests.set(kind, hash.digest("hex"));
					return controller.close();
				}
				if (index) {
					// Hold all three transfers until every writer starts. Flush the first
					// chunk immediately so the response cannot acquire a Content-Length.
					await all.promise;
					await Bun.sleep(3);
				} else {
					opened.add(kind);
					if (opened.size === 3) all.resolve();
				}
				const part = parts[index++];
				hash.update(part);
				controller.enqueue(part);
			},
		});
		return new Response(body, {
			headers: { "content-type": kind === "video" ? "video/mp4" : "image/png" },
		});
	}
	let images = 0;
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			const { model } = await request.json();
			if (model === "h3-max") return h3Acknowledgement();
			if (model === "seedream-5.5")
				return Response.json({ code: 200, data: { task_id: `poyo_capture_image_${++images}` } });
			return new Response(null, { status: 400 });
		}
		const task = path.match(/^\/poyo\/status\/(poyo_capture_image_[12])$/)?.[1];
		if (task)
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					credits_amount: 7,
					files: [
						{
							file_type: "image",
							file_url: `https://93.184.216.34/result/image?signature=image-private&task=${task}`,
						},
					],
				},
			});
		if (path === `/poyo/status/${h3Task}`) return h3Finished();
		if (path === "/media/image")
			return media(
				new URL(request.url).searchParams.get("task") === "poyo_capture_image_2"
					? "second"
					: "image",
			);
		if (path === "/media/video") return media("video");
		return null;
	});
	return {
		...provider,
		goOffline: () => {
			offline = true;
		},
		digests,
		stop: () => {
			all.resolve();
			return provider.stop();
		},
	};
}
