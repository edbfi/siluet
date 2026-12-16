import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { readFile, rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { c2Hevc } from "../../../../../tests/fixtures/video/c2-hevc";
import { declareAvcSize, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { freeSpaceFloor } from "../media-staging/disk-space";
import { videoByteLimit } from "../video-media/limits";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import {
	type DeliveryFixture,
	delivery,
	now,
	openDelivery,
	trial,
} from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pausedExport } from "./paused-export.fixture";
import { originalPath } from "./reads/files";
import { day, handoff, insert, productionSave } from "./seedream-save.fixture";
import { videoInput, videoQueue } from "./single-delivery.fixture";

async function video(f: DeliveryFixture, production: boolean, due = now) {
	const queue = await videoQueue(f, undefined, undefined, undefined, production);
	const input = videoInput();
	const { token } = await queue.review("owner", input);
	const result = await queue.submit("owner", { ...input, token, acceptTerms: true });
	if (!("jobId" in result)) throw Error("Missing claim");
	await f.complete(result.jobId);
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET save_due=${due} WHERE id=${result.jobId}`),
	);
	return result.jobId;
}

test.each([true, false])(
	"interleaved video saves follow oldest due across routes (marked first %s)",
	async (first) => {
		await using f = await openDelivery();
		const order = [];
		for (let i = 0; i < 4; i++) order.push(await video(f, i % 2 === 0 ? first : !first, now + i));
		f.calls.length = 0;
		f.worker = createAutoSave(f.db, {
			now: () => now + 10,
			readability: providerStore(f.db).jobReadability,
			readForSave: async () => {
				throw Error("unexpected status");
			},
			transport: {
				resolve: async () => "93.184.216.34",
				request: async (url) => {
					f.calls.push(url.pathname.slice(1));
					return new Response(h3MaxShape());
				},
			},
		});
		const worker = f.worker;
		for (const [index, id] of order.entries())
			worker.deliver(id, {
				...((index % 2 === 0 ? first : !first) ? handoff(id) : {}),
				url: `https://cdn.example.net/${id}`,
				fallback: null,
			});
		worker.start();
		await worker.idle();
		expect(f.calls).toEqual(order);
		for (const [index, id] of order.entries())
			expect(!!(await originalStorage(f.db).get(id, 1))).toBe(index % 2 === 0 ? first : !first);
	},
);

test("H3 link expiry survives a restart in backoff and requires explicit Retry", async () => {
	await using f = await openDelivery();
	const id = await video(f, true, now + day + 30_000);
	f.calls.length = 0;
	await f.db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET save_tries=1,save_outcome=${JSON.stringify({ retryUntil: now + day })}`,
		),
	);
	await f.restart();
	const time = now + day;
	f.start(
		undefined,
		undefined,
		null,
		h3MaxShape(),
		() => handoff(id, time),
		() => time,
	);
	await f.worker?.idle();
	expect(await imageJobStore(f.db).get(id)).toMatchObject({
		save_tries: 1,
		save_due: null,
		save_hold: "failed",
	});
	expect(f.calls).toBeEmpty();
	expect(await f.worker?.retry(id)).toBe(true);
	await f.worker?.idle();
	expect(f.calls).toEqual(["status", "download"]);
});

test.each(["dns", "redirect", "commit", "body", "fallback"])(
	"marked H3 rechecks before DNS and requests and fences capture commit (%s)",
	async (phase) => {
		await using f = await openDelivery();
		const id = await video(f, true);
		f.calls.length = 0;
		let time = now;
		let lookups = 0;
		const readable = providerStore(f.db);
		f.worker = createAutoSave(f.db, {
			now: () => time,
			readability: readable.jobReadability,
			readForSave: async () => {
				f.calls.push("status");
				return { kind: "failed" };
			},
			transport: {
				resolve: async () => {
					lookups++;
					if (phase === "dns") time += day;
					return "93.184.216.34";
				},
				request: async () => {
					f.calls.push("download");
					if (phase === "commit") await readable.remove("poyo");
					if (phase === "body") time += day;
					if (phase === "redirect") {
						time += day;
						return new Response(null, {
							status: 302,
							headers: { location: "https://cdn.example.net/other" },
						});
					}
					return new Response(h3MaxShape());
				},
			},
		});
		f.worker.deliver(id, { ...handoff(id), fallback: phase === "fallback" ? delivery.url : null });
		f.worker.start();
		await f.worker.idle();
		expect(lookups).toBe(phase === "fallback" ? 0 : 1);
		expect(f.calls).toEqual(["dns", "fallback"].includes(phase) ? [] : ["download"]);
		expect(!!(await originalStorage(f.db).get(id, 1))).toBe(phase === "body");
	},
);

test.each(["edge", "over", "truncated", "widescreen", "hevc"])(
	"H3 D6 and offline retention (%s)",
	async (kind) => {
		await using f = await openDelivery();
		const id = await video(f, true);
		f.calls.length = 0;
		const clip = h3MaxShape();
		const bytes =
			kind === "truncated"
				? clip.subarray(0, -1)
				: kind === "widescreen"
					? declareAvcSize(clip, 2200, 942)
					: kind === "hevc"
						? c2Hevc()
						: retimeClip(clip, kind === "edge" ? 16000 : 16001, 2000);
		f.start(id, undefined, null, bytes, () => handoff(id));
		await f.worker?.idle();
		const originals = originalStorage(f.db);
		const row = await originals.get(id, 1);
		if (!row) throw Error("No saved original");
		const verified = kind === "edge",
			damaged = kind === "truncated";
		expect(row.classification).toBe(verified ? "verified" : damaged ? "damaged" : "unsupported");
		expect(await imageJobStore(f.db).get(id)).toMatchObject({
			save_due: damaged ? now + 30000 : null,
			save_tries: damaged ? 1 : 0,
		});
		await providerStore(f.db).remove("poyo");
		await f.restart();
		const gallery = createGallery(f.db);
		if (verified) {
			await rm(originalPath(f.db.directory, id));
			expect(await gallery.openVideo(id)).toBeNull();
			f.start(
				undefined,
				undefined,
				null,
				bytes,
				() => handoff(id),
				() => now + 4 * day,
			);
			await f.worker?.idle();
			expect(await f.worker?.retryPreview(id, row.revision)).toBe(true);
			await f.worker?.idle();
			const playback = await gallery.openVideo(id);
			try {
				expect(await playback?.handle.readFile()).toEqual(bytes);
			} finally {
				await playback?.handle.close();
			}
		} else {
			expect(await gallery.openVideo(id)).toBeNull();
			const copy = await gallery.exportOriginal(id, new AbortController().signal, row);
			expect(copy?.path).toEndWith(".bin");
			expect(await readFile(copy?.path ?? "")).toEqual(bytes);
		}
		expect(f.calls).toEqual(["download"]);
	},
);

async function waitFor(check: () => boolean) {
	const end = Date.now() + 3000;
	while (!check()) {
		if (Date.now() > end) throw Error("Worker did not start the expected transfers.");
		await Bun.sleep(5);
	}
}

test.each([0, 1])(
	"two active image slots and video sharing staging with %i byte short",
	async (short) => {
		await using s = await productionSave();
		const { f } = s;
		const second = await insert(f);
		const marked = await video(f, true, now + 1);
		await galleryStagingStore(f.db).enqueue(marked);
		const ordinary = await video(f, false, now + 2);
		s.state.time = now + 3;
		f.calls.length = 0;
		const images = Promise.withResolvers<void>();
		const videos = Promise.withResolvers<void>();
		s.state.response = async (url) => {
			const image = url.pathname.startsWith("/image");
			await (image ? images : videos).promise;
			return new Response(image ? referencePng : h3MaxShape());
		};
		const worker = s.start(handoff(s.id), { stagingBytes: 3 * trial.bytes - short });
		worker.deliver(second, { ...handoff(second), url: "https://cdn.example.net/image2" });
		worker.deliver(marked, { ...handoff(marked), url: "https://cdn.example.net/marked" });
		worker.deliver(ordinary, { url: "https://cdn.example.net/ordinary", fallback: null });
		try {
			await waitFor(() => s.calls.length >= 3);
			expect(s.calls.toSorted()).toEqual(["/image", "/image2", short ? "/ordinary" : "/marked"]);
			const charges = await galleryStagingStore(f.db).charged();
			expect(charges.map((row) => row.bytes)).toEqual(Array(3 - short).fill(trial.bytes));
			expect(Boolean((await imageJobStore(f.db).get(marked))?.save_attempt)).toBe(!short);
		} finally {
			images.resolve();
			videos.resolve();
		}
		await worker.idle();
		expect(s.calls.at(-1)).toBe(short ? "/marked" : "/ordinary");
		expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
	},
);

test("a disk-blocked ordinary video yields to H3 during a paused export, then resumes without a try", async () => {
	await using s = await productionSave();
	const { f } = s;
	const worker = s.start();
	await worker.idle();
	const ordinary = await video(f, false, now + 1);
	const marked = await video(f, true, now + 2);
	s.state.time += 10;
	f.calls.length = 0;
	const clip = h3MaxShape();
	const exact = {
		...disk.statfsSync(f.db.directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + BigInt(videoByteLimit + referencePng.length),
	};
	using space = spyOn(disk, "statfsSync").mockReturnValue(exact);
	s.state.response = async () => {
		// Space is available again by the time the unknown-length response grows.
		space.mockReturnValue({ ...exact, bavail: exact.bavail + BigInt(clip.length) });
		return new Response(clip);
	};
	await pausedExport(
		() => createGallery(f.db).exportOriginal(s.id, new AbortController().signal),
		async () => {
			const entry = runtimeEntry(f.db);
			expect(entry.pendingDisk).toBe(exact.bavail - freeSpaceFloor);
			space.mockReturnValue({ ...exact, bavail: exact.bavail - 1n });
			worker.deliver(ordinary, { url: "https://cdn.example.net/ordinary", fallback: null });
			worker.deliver(marked, { ...handoff(marked), url: "https://cdn.example.net/marked" });
			await worker.idle();
			expect(f.calls).toEqual(["/marked", "/ordinary"]);
			expect(entry.pendingDisk).toBe(exact.bavail - freeSpaceFloor);
			expect((await imageJobStore(f.db).get(ordinary))?.save_tries).toBe(0);
		},
	);
	expect(runtimeEntry(f.db).pendingDisk).toBe(0n);
});

test("H3 preserves a damaged primary through D9 backoff until verified replacement", async () => {
	await using s = await productionSave();
	const { f } = s;
	const id = await video(f, true, now + 1);
	s.state.time++;
	f.calls.length = 0;
	const clip = h3MaxShape();
	let response = clip.subarray(0, -1);
	s.state.response = async (url) =>
		new Response(url.pathname === "/image" ? referencePng : response);
	const worker = s.start();
	worker.deliver(id, { ...handoff(id), url: "https://cdn.example.net/video" });
	await worker.idle();
	const storage = originalStorage(f.db);
	const primary = await storage.get(id, 1);
	expect(primary?.classification).toBe("damaged");
	response = c2Hevc();
	s.state.time += 30000;
	worker.recheck();
	await worker.idle();
	expect((await storage.get(id, 1))?.revision).toBe(primary?.revision);
	expect((await imageJobStore(f.db).get(id))?.save_tries).toBe(2);
	response = clip;
	s.state.time += 120000;
	worker.recheck();
	await worker.idle();
	expect(f.calls.toSorted()).toEqual(["/image", "/video", "/video", "/video"]);
	expect(await storage.get(id, 1)).toMatchObject({ classification: "verified", available: 1 });
	expect((await storage.get(id, 1))?.revision).not.toBe(primary?.revision);
});

test.each([0, 1])(
	"an H3 reservation leaves room for two image slots with %i byte short",
	async (short) => {
		await using f = await openDelivery();
		const marked = await video(f, true);
		await galleryStagingStore(f.db).enqueue(marked);
		const first = await insert(f);
		const second = await insert(f);
		f.calls.length = 0;
		const release = Promise.withResolvers<void>();
		const worker = createAutoSave(f.db, {
			now: () => now,
			readability: providerStore(f.db).jobReadability,
			stagingBytes: 3 * trial.bytes - short,
			readForSave: async () => {
				throw Error("unexpected status");
			},
			transport: {
				resolve: async () => "93.184.216.34",
				request: async (url) => {
					f.calls.push(url.pathname);
					await release.promise;
					return new Response(url.pathname === "/video" ? h3MaxShape() : referencePng);
				},
			},
		});
		f.worker = worker;
		for (const [id, path] of [
			[marked, "video"],
			[first, "first"],
			[second, "second"],
		])
			worker.deliver(id, { ...handoff(id), url: `https://cdn.example.net/${path}` });
		worker.start();
		try {
			await waitFor(() => f.calls.length >= 3 - short);
			expect(f.calls.toSorted()).toEqual(
				short ? ["/first", "/video"] : ["/first", "/second", "/video"],
			);
			expect((await galleryStagingStore(f.db).charged()).map((row) => row.bytes)).toEqual(
				Array(3 - short).fill(trial.bytes),
			);
			expect(Boolean((await imageJobStore(f.db).get(second))?.save_attempt)).toBe(!short);
		} finally {
			release.resolve();
		}
		await worker.idle();
		expect(f.calls.toSorted()).toEqual(["/first", "/second", "/video"]);
		expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
	},
);

test("shutdown discards a partial H3 video and restart makes one recovery read", async () => {
	await using s = await productionSave();
	await s.start().idle();
	await s.f.restart();
	const id = await video(s.f, true);
	s.calls.length = 0;
	s.state.response = async () =>
		new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(h3MaxShape().subarray(0, 50));
				},
			}),
		);
	const worker = s.start(null);
	worker.deliver(id, handoff(id));
	await waitFor(() => s.calls.length === 1);
	await worker.close();
	expect(await originalStorage(s.f.db).list(id)).toBeEmpty();
	expect(await imageJobStore(s.f.db).get(id)).toMatchObject({ save_tries: 0, save_attempt: null });
	await s.f.restart();
	s.state.time += 5000;
	s.state.result = () => handoff(id, s.state.time);
	s.state.response = async () => new Response(h3MaxShape());
	await s.start(null).idle();
	expect(s.calls).toEqual(["/image", "status", "/image"]);
	expect((await originalStorage(s.f.db).get(id, 1))?.classification).toBe("verified");
});

test("failed H3 partial cleanup keeps its charge while an ordinary video proceeds", async () => {
	await using s = await productionSave();
	const worker = s.start();
	await worker.idle();
	const marked = await video(s.f, true);
	const ordinary = await video(s.f, false, now + 1);
	s.state.time += 2;
	s.calls.length = 0;
	const clip = h3MaxShape();
	s.state.response = async (url) =>
		new Response(clip, {
			headers: url.pathname === "/partial" ? { "content-length": String(clip.length + 1) } : {},
		});
	const unlink = fs.rm;
	{
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).endsWith(".part")) throw Error("busy");
			return unlink(path, options);
		});
		worker.deliver(marked, { ...handoff(marked), url: "https://cdn.example.net/partial" });
		worker.deliver(ordinary, { url: "https://cdn.example.net/ordinary", fallback: null });
		await worker.idle();
		expect(s.calls).toEqual(["/partial", "/ordinary"]);
		expect(await galleryStagingStore(s.f.db).charged()).toMatchObject([
			{ job_id: marked, bytes: trial.bytes },
		]);
		expect(await originalStorage(s.f.db).list(marked)).toBeEmpty();
	}
	s.state.time += 15000;
	worker.recheck();
	await worker.idle();
	expect(await galleryStagingStore(s.f.db).charged()).toBeEmpty();
	expect((await imageJobStore(s.f.db).get(marked))?.save_tries).toBe(1);
});

test("an expired cached link cannot turn a stripped H3 claim into a retryable failure", async () => {
	await using f = await openDelivery();
	const id = await video(f, true);
	f.calls.length = 0;
	await f.db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET contract=NULL,video_terms=NULL,binding='plain',save_seconds=NULL`,
		),
	);
	f.start(
		id,
		undefined,
		null,
		h3MaxShape(),
		() => handoff(id),
		() => now + day,
	);
	await f.worker?.idle();
	expect((await imageJobStore(f.db).get(id))?.save_hold).toBe("unsupported");
	expect(f.calls).toBeEmpty();
});

test.each([true, false])(
	"a waiting video runs ahead of newer arrivals after restart (marked %s)",
	async (marked) => {
		await using s = await productionSave();
		await s.start().idle();
		const head = await video(s.f, !marked, now);
		const waiting = await video(s.f, marked, now + 1);
		await s.f.restart();
		s.state.time = now + 10;
		s.calls.length = 0;
		const release = Promise.withResolvers<void>();
		s.state.response = async (url) => {
			if (url.pathname === "/head") await release.promise;
			return new Response(h3MaxShape());
		};
		const worker = s.start(null);
		const deliver = (id: string, staged: boolean, name: string) =>
			worker.deliver(id, {
				...(staged ? handoff(id) : {}),
				url: `https://cdn.example.net/${name}`,
				fallback: null,
			});
		deliver(head, !marked, "head");
		deliver(waiting, marked, "waiting");
		try {
			await waitFor(() => s.calls.length === 1);
			for (let i = 0; i < 3; i++) {
				const next = await video(s.f, !marked, now + 2 + i);
				deliver(next, !marked, `new${i}`);
			}
		} finally {
			release.resolve();
		}
		await worker.idle();
		expect(s.calls.filter((path) => path !== "submit")).toEqual([
			"/head",
			"/waiting",
			"/new0",
			"/new1",
			"/new2",
		]);
	},
);
