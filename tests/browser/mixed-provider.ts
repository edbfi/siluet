import { createHash } from "node:crypto";
import { expect } from "@playwright/test";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";

type Delivery = {
	task: string;
	kind: "video" | "image";
	imageType?: "image/png" | "image/jpeg";
	route: "ordinary" | "guarded" | "production";
	prompt: string;
	post: object;
	size: number;
	parts: Buffer[];
};

export function heldTransfer({ parts, ...delivery }: Delivery) {
	const release = Promise.withResolvers<void>();
	const hash = createHash("sha256");
	let sent = 0;
	let sha256 = "";
	let ready = 0;
	let start = 0;
	let end = 0;
	return {
		...delivery,
		release,
		identity: () => ({ size: delivery.size, sha256 }),
		sent: () => sent,
		heldBytes: delivery.size - parts[parts.length - 1].length,
		ready() {
			ready = performance.now();
		},
		started: () => start > 0,
		statusSent: () => ready > 0,
		// Fixture status response to media GET, then GET to stream close including the hold.
		timing() {
			expect(ready).toBeGreaterThan(0);
			expect(start).toBeGreaterThan(ready);
			expect(end).toBeGreaterThan(start);
			return {
				waitMs: Number((start - ready).toFixed(3)),
				transferMs: Number((end - start).toFixed(3)),
			};
		},
		response() {
			start = performance.now();
			let i = 0;
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					if (i === parts.length) {
						sha256 = hash.digest("hex");
						end = performance.now();
						return controller.close();
					}
					// Flush headers without a length and hold back the final chunk.
					if (i === parts.length - 1) await release.promise;
					else if (i) await Bun.sleep(3);
					const part = parts[i++];
					hash.update(part);
					sent += part.length;
					controller.enqueue(part);
				},
			});
			const type = delivery.kind === "image" ? (delivery.imageType ?? "image/png") : "video/mp4";
			return new Response(body, { headers: { "content-type": type } });
		},
	};
}

export function mixedProvider(items: ReturnType<typeof heldTransfer>[]) {
	const posts: unknown[] = [];
	const downloads: string[] = [];
	let offline = false;
	// Give the server longer than the trial stall deadline to serve the held bodies.
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return Response.json({ code: 200, data: { task_id: items[posts.length - 1]?.task } });
		}
		const status = items.find(({ task }) => path === `/poyo/status/${task}`);
		if (status) {
			status.ready();
			return Response.json({
				code: 200,
				data: {
					task_id: status.task,
					status: "finished",
					credits_amount: 7,
					files: [
						{
							file_type: status.kind,
							file_url: `https://93.184.216.34/result/${status.kind}?task=${status.task}`,
						},
					],
				},
			});
		}
		if (path.startsWith("/media/")) {
			const key = new URL(request.url).searchParams.get("task");
			const item = items.find(({ task, kind }) => task === key && path === `/media/${kind}`);
			if (!item || item.started()) return new Response(null, { status: 400 });
			downloads.push(item.task);
			return item.response();
		}
		return null;
	}, 60);
	return {
		...fixture,
		goOffline() {
			offline = true;
			expect(posts).toEqual(items.map((item) => item.post));
			expect(downloads.sort()).toEqual(items.map(({ task }) => task).sort());
			const calls = fixture.requests.map(({ method, path, key }) => {
				expect(key).toBe(path.startsWith("/poyo/") ? providerFixtureKeys.poyo : null);
				return `${method} ${path}`;
			});
			expect(calls.filter((call) => call !== "GET /poyo/balance").sort()).toEqual(
				items
					.flatMap(({ task, kind }) => [
						"POST /poyo/submit",
						`GET /poyo/status/${task}`,
						`GET /media/${kind}`,
					])
					.sort(),
			);
			for (const item of items) {
				expect(item.sent()).toBe(item.size);
				expect(item.identity().sha256).toMatch(/^[a-f0-9]{64}$/);
			}
			expect(new Set(items.map((item) => item.identity().sha256)).size).toBe(items.length);
			return calls.length;
		},
		stop() {
			for (const item of items) item.release.resolve();
			return fixture.stop();
		},
	};
}
