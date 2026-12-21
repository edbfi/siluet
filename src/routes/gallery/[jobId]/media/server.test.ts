import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { connect } from "node:net";
import { sql } from "drizzle-orm";
import { providerStore } from "#lib/server/db/provider-store.ts";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
} from "#lib/server/db/runtime-installation.ts";
import { saveIntentStore } from "#lib/server/db/save-intent.ts";
import { createGallery } from "#lib/server/services/gallery/gallery.ts";
import { savedMedia } from "#lib/server/services/gallery/media-route.ts";
import { originalPath } from "#lib/server/services/gallery/reads/files.ts";
import { galleryStorage } from "#lib/server/services/gallery/storage.ts";
import { serverEnvPrefix, serverOptions } from "../../../../../scripts/server-options";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { GET, HEAD } from "./+server";

// The route on a server built from the Studio's own Bun.serve options (scripts/server-options.ts),
// with the owner's idle-timeout override applied as the Bun adapter applies it. Each case saves
// an image of the size it needs.
const MiB = 1024 * 1024;
let directory: string;
let installation: RuntimeInstallation;
let server: ReturnType<typeof Bun.serve>;
let opened: number[] = [];
let released: number[] = [];

beforeAll(async () => {
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
	const gallery = createGallery(installation);
	const observed = {
		...gallery,
		async openImage(id: string, signal: AbortSignal) {
			const image = await gallery.openImage(id, signal);
			if (image) {
				opened.push(performance.now());
				const release = image.release;
				image.release = () => {
					released.push(performance.now());
					release();
				};
			}
			return image;
		},
	};
	const idle = process.env[`${serverEnvPrefix}CONNECTION_IDLE_TIMEOUT`];
	server = Bun.serve({
		...serverOptions,
		port: 0,
		...(idle !== undefined && { idleTimeout: Number(idle) }),
		fetch: (request) => {
			const event = {
				locals: { studio: { origin: new URL(server.url), gallery: observed } },
				params: { jobId: new URL(request.url).pathname.split("/")[2] },
				url: new URL(request.url),
				request,
			};
			return (request.method === "HEAD" ? HEAD : GET)(event as never);
		},
	});
}, 60_000);
afterAll(async () => {
	await server?.stop(true);
	await installation?.close();
	await rm(directory, { recursive: true, force: true });
}, 60_000);

/** Save a completed job's image of `size` bytes; returns its job ID and the image's SHA-256. */
async function savedImage(size: number) {
	const jobId = crypto.randomUUID();
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,save_due)
			VALUES (${jobId},${jobId},'poyo',1,'{}','completed','seedream-5.5',0,120000,0)`),
	);
	const token = crypto.randomUUID();
	await saveIntentStore(installation).claim(jobId, token, Date.now());
	const info = { mime: "image/png", width: 1, height: 1 } as const;
	const placeholder = Buffer.alloc(1, 0x5a);
	expect(await galleryStorage(installation).publish(jobId, token, placeholder, info)).toBe("saved");
	// Rewrite the saved file in 1 MiB chunks and record its size and digest, so a body sized to
	// the host's send buffer never needs one allocation of its whole size here.
	const chunk = Buffer.alloc(MiB, 0x5a);
	const hash = createHash("sha256");
	const file = await open(originalPath(installation.directory, jobId), "w");
	try {
		for (let written = 0; written < size; ) {
			const slice = chunk.subarray(0, Math.min(MiB, size - written));
			await file.write(slice);
			hash.update(slice);
			written += slice.length;
		}
		await file.sync();
	} finally {
		await file.close();
	}
	const digest = hash.digest("hex");
	await installation.use((db) =>
		db.run(sql`UPDATE gallery_image SET size=${size}, digest=${digest} WHERE job_id=${jobId}`),
	);
	return { jobId, digest };
}

test("the Studio keeps Bun's own idle timeout", () => {
	expect(serverOptions).toEqual({ hostname: "127.0.0.1" });
	expect("idleTimeout" in serverOptions).toBe(false);
});

test("GET streams the saved image under its X-Siluet-Length, and HEAD sends its headers alone", async () => {
	// Many 64 KiB slices, hashed as they arrive.
	const size = 4 * MiB + 1;
	const { jobId, digest } = await savedImage(size);
	opened = [];
	released = [];
	const answer = await fetch(new URL(`/gallery/${jobId}/media`, server.url));
	expect(answer.status).toBe(200);
	expect(answer.headers.get("x-siluet-length")).toBe(String(size));
	const hash = createHash("sha256");
	for await (const chunk of answer.body ?? []) hash.update(chunk);
	expect(hash.digest("hex")).toBe(digest);
	expect([opened.length, released.length]).toEqual([1, 1]);
	const head = await fetch(new URL(`/gallery/${jobId}/media?download=1`, server.url), {
		method: "HEAD",
	});
	expect(head.headers.get("content-length")).toBe(String(size));
	expect(head.headers.has("x-siluet-length")).toBe(false);
	expect(head.headers.get("content-disposition")).toStartWith("attachment;");
	expect(opened.length).toBe(1);
}, 60_000);

/**
 * The body must outlast what the kernel absorbs from a paused reader, or the response finishes
 * before the stall: on Linux on 2026-12-21, about 3.6 MiB queued to send (capped by the 4 MiB
 * `tcp_wmem` maximum) and 95 KiB received, so 1 MiB finished. A host with a raised send buffer
 * absorbs more, so Linux sizes the body at four times its `tcp_wmem` maximum, and at least 16 MiB,
 * four times the default ceiling on Linux and macOS, which other platforms use.
 */
async function pausedBodyBytes() {
	const floor = 16 * MiB;
	if (process.platform !== "linux") return floor;
	const wmem = await Bun.file("/proc/sys/net/ipv4/tcp_wmem")
		.text()
		.catch(() => "");
	const max = Number(wmem.trim().split(/\s+/)[2]);
	return Number.isSafeInteger(max) ? Math.max(floor, 4 * max) : floor;
}

test("a paused client holds its permit while stalled, and the idle timeout releases it", async () => {
	const { jobId } = await savedImage(await pausedBodyBytes());
	opened = [];
	released = [];
	const port = Number(server.port);
	const socket = connect({ host: "127.0.0.1", port });
	await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
	socket.pause();
	socket.write(`GET /gallery/${jobId}/media HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
	try {
		for (let i = 0; i < 400 && !opened.length; i++) await Bun.sleep(5);
		expect(opened).toHaveLength(1);
		await Bun.sleep(8_000);
		// Bun has written only what the socket takes before backpressure; the permit is held.
		expect(released).toEqual([]);
		for (let i = 0; i < 440 && !released.length; i++) await Bun.sleep(50);
		expect(released).toHaveLength(1);
		const held = released[0] - opened[0];
		expect(held).toBeGreaterThan(8_000);
		// Bun 1.5.0's default cuts a stalled response after about 24 s (1.4.5: 12 s). Under 30 s it
		// is still Bun's idle timeout, not the route's 60 s no-pull timer, that frees the permit.
		expect(held).toBeLessThan(30_000);
	} finally {
		socket.destroy();
	}
}, 60_000);

test("a new ownership conflict stops an ordinary image between chunks", async () => {
	const { jobId } = await savedImage(65537);
	const gallery = createGallery(installation);
	const origin = server.url;
	const response = await savedMedia({ gallery, origin }, jobId, origin, new Request(origin));
	const reader = response.body?.getReader();
	expect((await reader?.read())?.value?.length).toBe(65536);
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_outcome='{"pairRemoved":null}' WHERE id=${jobId}`),
	);
	await expect(reader?.read()).rejects.toThrow("Saved file unavailable.");
});
