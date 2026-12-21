import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { chmod, mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	box,
	h264Aac,
	payload,
	replaceBox,
	rewrite,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { createJobTracking } from "../jobs/tracking";
import { reserveDisk, ScratchFull } from "../media-staging/disk-space";
import { downloadVideo, type VideoDelivery } from "../video-media/download";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import { savedMedia } from "./media-route";
import { createSlots } from "./slots";

const sample = h264Aac();
const digest = createHash("sha256").update(sample).digest("hex");
const host = "https://93.184.216.34";
const scratchFiles = async (directory: string) =>
	(await readdir(directory)).filter((p) => p.endsWith(".part"));

type Transfer = NonNullable<Parameters<typeof createAutoSave>[1]["transferVideo"]>;
/** A runtime whose completed video jobs are pending, with deliveries from the fixture host. */
async function withRuntime(
	work: (saver: {
		db: RuntimeInstallation;
		directory: string;
		gallery: ReturnType<typeof createGallery>;
		autoSave: ReturnType<typeof createAutoSave>;
		queue: (...ids: string[]) => Promise<void>;
		hold: (id: string) => Promise<string | null>;
		idle: () => Promise<void>;
		/** The types of the diagnostic events Gallery and Save recorded. */
		recorded: string[];
	}) => Promise<void>,
	transferVideo: Transfer = async (_source, path) => {
		await writeFile(path, sample, { flag: "wx", mode: 0o600 });
		return { size: sample.length, digest };
	},
) {
	const directory = await createOwnerDirectory();
	const db = await openRuntimeInstallation(directory);
	await providerStore(db).save("poyo", "fixture-key", Date.now(), false, 0);
	const recorded: string[] = [];
	const record = (input: { type: string }) => void recorded.push(input.type);
	const autoSave = createAutoSave(db, {
		readForSave: async (id) => ({
			kind: "delivered",
			delivery: { url: `${host}/${id}`, fallback: null } satisfies VideoDelivery,
		}),
		readability: async () => () => true,
		transferVideo,
		record,
	});
	const gallery = createGallery(db, { record });
	const idle = async () => {
		await Bun.sleep(5);
		await autoSave.idle();
	};
	try {
		autoSave.start();
		await work({
			db,
			directory,
			gallery,
			autoSave,
			async queue(...ids) {
				for (const id of ids)
					await db.use((c) =>
						c.run(sql`INSERT INTO image_job
							(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,video_terms,save_due)
							VALUES (${id},${id},'poyo',1,'{}','completed','h3-max',0,120000,'[]',0)`),
					);
				autoSave.start();
			},
			async hold(id) {
				const row = await db.use((c) =>
					c.get<{ save_hold: string | null }>(sql`SELECT save_hold FROM image_job WHERE id=${id}`),
				);
				return row?.save_hold ?? null;
			},
			idle,
			recorded,
		});
	} finally {
		await autoSave.close();
		await db.close();
		await rm(directory, { recursive: true, force: true });
	}
}

test("a second save waits, then saves", async () => {
	const transfers: string[] = [];
	const entered = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	await withRuntime(
		async ({ directory, gallery, queue, idle }) => {
			try {
				await queue("one");
				await entered.promise;
				await queue("two");
				await Bun.sleep(50);
				expect(transfers).toEqual([`${host}/one`]);
				expect(await scratchFiles(directory)).toHaveLength(1);
				finish.resolve();
				await idle();
				expect(transfers).toEqual([`${host}/one`, `${host}/two`]);
				const video = await gallery.openVideo("two");
				try {
					expect(await video?.handle.readFile()).toEqual(sample);
				} finally {
					await video?.handle.close();
				}
				expect(await scratchFiles(directory)).toBeEmpty();
			} finally {
				finish.resolve();
			}
		},
		async (source, path) => {
			transfers.push(source.url);
			await writeFile(path, sample, { flag: "wx", mode: 0o600 });
			if (source.url.endsWith("/one")) {
				entered.resolve();
				await finish.promise;
			}
			return { size: sample.length, digest };
		},
	);
});

test("Remove holds a waiting video, and Download again saves it afresh", async () => {
	const transfers: string[] = [];
	const entered = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	await withRuntime(
		async ({ db, gallery, autoSave, queue, hold, idle }) => {
			try {
				await queue("a");
				await entered.promise;
				await queue("x");
				await gallery.remove("x");
				finish.resolve();
				await idle();
				expect(transfers).toEqual([`${host}/a`]);
				expect(await gallery.get("x")).toBeNull();
				expect(await hold("x")).toBe("removed");
				// A failed write leaves no scratch either.
				expect(await autoSave.retry("x")).toBe(true);
				await idle();
				expect((await gallery.get("x"))?.available).toBe(true);
				expect(transfers).toEqual([`${host}/a`, `${host}/x`]);
				expect(
					await db.use((c) => c.all(sql`SELECT name FROM sqlite_schema WHERE name='video_save'`)),
				).toEqual([]);
			} finally {
				finish.resolve();
			}
		},
		async (source, path) => {
			transfers.push(source.url);
			await writeFile(path, sample, { flag: "wx", mode: 0o600 });
			if (source.url.endsWith("/a")) {
				entered.resolve();
				await finish.promise;
			}
			return { size: sample.length, digest };
		},
	);
});

test("startup removes leftover scratch and finishes interrupted removal", () =>
	withRuntime(async ({ db, directory, gallery, queue, idle, recorded }) => {
		await queue("one");
		await idle();
		const leftover = `video-${crypto.randomUUID()}.part`;
		const stuck = `video-${crypto.randomUUID()}.part`;
		await writeFile(join(directory, leftover), "incomplete");
		await mkdir(join(directory, stuck, "child"), { recursive: true });
		await db.use((c) => c.run(sql`UPDATE gallery_image SET state='deleting' WHERE job_id='one'`));
		const logged = spyOn(console, "error").mockImplementation(() => {});
		try {
			await gallery.recover();
			expect(logged.mock.calls).toEqual([[`Unable to remove leftover video scratch ${stuck}.`]]);
			// Diagnostics get the event, never the scratch name.
			expect(recorded).toEqual(["app.scratch.unremoved"]);
		} finally {
			logged.mockRestore();
		}
		expect(await gallery.list()).toBeEmpty();
		expect(
			(await readdir(directory)).filter((p) => p.startsWith("gallery-") || p.endsWith(".part")),
		).toEqual([stuck]);
	}));

test("a scratch file that cannot be removed does not block the next Save", async () => {
	let stuck = "";
	const logged = spyOn(console, "error").mockImplementation(() => {});
	try {
		await withRuntime(
			async ({ directory, gallery, queue, idle, recorded }) => {
				await queue("stuck");
				await idle();
				expect(logged.mock.calls).toEqual([[`Unable to remove leftover video scratch ${stuck}.`]]);
				expect(recorded).toEqual(["app.scratch.unremoved"]);
				await queue("two");
				await idle();
				expect((await gallery.get("two"))?.available).toBe(true);
				expect(await scratchFiles(directory)).toEqual([stuck]);
			},
			async (source, path) => {
				if (source.url.endsWith("/stuck")) {
					// A directory at the scratch path makes the non-recursive unlink fail.
					stuck = basename(path);
					await mkdir(join(path, "child"), { recursive: true });
					throw new Error("Fixture transfer failed");
				}
				await writeFile(path, sample, { flag: "wx", mode: 0o600 });
				return { size: sample.length, digest };
			},
		);
	} finally {
		logged.mockRestore();
	}
});

test("a second runtime on the same directory is refused", () =>
	withRuntime(async ({ directory }) => {
		await expect(openRuntimeInstallation(directory)).rejects.toThrow(
			"Studio installation is in use.",
		);
	}));

const fromBody =
	(respond: () => Response): Transfer =>
	(source, path, _transport, signal) =>
		downloadVideo(
			source,
			path,
			{ resolve: async () => "93.184.216.34", request: async () => respond() },
			signal,
		);

test("a short transfer is a failed download, with or without Content-Length", async () => {
	const short = sample.subarray(0, sample.length - 100);
	for (const headers of [{ "content-length": String(sample.length) }, {}] as Record<
		string,
		string
	>[])
		await withRuntime(
			async ({ db, directory, gallery, queue, hold, idle }) => {
				await queue("short");
				await idle();
				expect(await gallery.get("short")).toBeNull();
				expect(await hold("short")).toBeNull();
				expect(
					await db.use((c) => c.get(sql`SELECT save_tries FROM image_job WHERE id='short'`)),
				).toEqual({ save_tries: 1 });
				expect(await scratchFiles(directory)).toBeEmpty();
			},
			fromBody(() => new Response(short, { headers })),
		);
});

test("a complete clip saves without native tools and refusals hold the profile or WebM", async () => {
	await withRuntime(
		async ({ gallery, queue, idle }) => {
			await queue("clip");
			await idle();
			expect(await gallery.get("clip")).toMatchObject({ duration: 2, width: 96, height: 64 });
		},
		fromBody(() => new Response(sample)),
	);
	const outside = setField(sample, "moov/trak/mdia/minf/stbl/stco", 8, 0);
	await withRuntime(
		async ({ queue, hold, idle }) => {
			await queue("outside");
			await idle();
			expect(await hold("outside")).toBe("unsupported");
		},
		fromBody(() => new Response(outside)),
	);
	const webm = Buffer.concat([Buffer.from("1a45dfa38b42868101428284", "hex"), Buffer.from("webm")]);
	await withRuntime(
		async ({ queue, hold, idle }) => {
			await queue("webm");
			await idle();
			expect(await hold("webm")).toBe("webm");
		},
		fromBody(() => new Response(Buffer.concat([webm, Buffer.alloc(32)]))),
	);
});

test("a video over 64 MiB, declared or observed, is held outside the profile", async () => {
	const chunk = new Uint8Array(1024 * 1024);
	const oversized = () => {
		let sent = 0;
		return new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent++ > 64) controller.close();
				else controller.enqueue(chunk);
			},
		});
	};
	for (const respond of [
		() => new Response("large", { headers: { "content-length": String(64 * 1024 * 1024 + 1) } }),
		() => new Response(oversized()),
	])
		await withRuntime(async ({ directory, gallery, queue, hold, idle }) => {
			await queue("large");
			await idle();
			expect(await hold("large")).toBe("unsupported");
			expect(await gallery.get("large")).toBeNull();
			expect(await scratchFiles(directory)).toBeEmpty();
		}, fromBody(respond));
});

/** h264Aac rewritten to a clip Gallery refuses, named after what makes it ineligible. */
function outsideProfile() {
	const source = h264Aac();
	const avc1 = "moov/trak#0/mdia/minf/stbl/stsd/avc1";
	// Thirteen presented seconds with a matching mvhd (the stts row is 24 samples of 6,656).
	let long = setField(source, "moov/trak#0/mdia/mdhd", 16, 13 * 12288);
	long = rewrite(long, "moov/trak#0/mdia/minf/stbl/stts", () => {
		const row = Buffer.alloc(16);
		row.writeUInt32BE(1, 4);
		row.writeUInt32BE(24, 8);
		row.writeUInt32BE((13 * 12288) / 24, 12);
		return row;
	});
	long = setField(long, "moov/trak#0/edts/elst", 8, 13 * 48000);
	long = setField(long, "moov/mvhd", 16, 13 * 48000);
	const mov = rewrite(source, "ftyp", (data) =>
		Buffer.concat([Buffer.from("qt  "), data.subarray(4)]),
	);
	return {
		hevc: replaceBox(source, avc1, box("hvc1", payload(source, avc1))),
		"2520x1080": setField(setField(source, avc1, 24, 2520, 2), avc1, 26, 1080, 2),
		"13 s": long,
		mov,
	};
}

test("Poyo single video saves automatically through the structural verifier", async () => {
	const directory = await createOwnerDirectory();
	let db = await openRuntimeInstallation(directory);
	let now = Date.parse("2026-11-22T00:00:00Z");
	const clip = "https://93.184.216.34/h3.mp4";
	let body: Buffer = h264Aac();
	let tracking: ReturnType<typeof createJobTracking> | undefined;
	let autoSave: ReturnType<typeof createAutoSave> | undefined;
	const idle = async () => {
		await Bun.sleep(5);
		await autoSave?.idle();
	};
	try {
		await providerStore(db).save("poyo", "balance-only", now, false, 0);
		const jobs = createJobTracking(db, providerStore(db), {
			now: () => now,
			random: () => 0,
			fetch: async (url, init) => {
				if (url.endsWith("/api/user/balance"))
					return Response.json({ code: 200, data: { credits_amount: 100 } });
				if (init.method === "POST") {
					const id = JSON.parse(String(init.body)).input.prompt;
					return Response.json({ code: 200, data: { task_id: id } });
				}
				return Response.json({
					code: 200,
					data: {
						task_id: url.split("/").at(-1),
						status: "finished",
						credits_amount: 80,
						files: [{ file_type: "video", file_url: clip }],
					},
				});
			},
			onDelivery: (id, delivery) => autoSave?.deliver(id, delivery),
		});
		tracking = jobs;
		const saver = createAutoSave(db, {
			readForSave: jobs.readForSave,
			readability: providerStore(db).jobReadability,
			now: () => now,
			transferVideo: (source, path, _transport, signal) => {
				expect(source).toEqual({ url: clip, fallback: null });
				return downloadVideo(
					source,
					path,
					{
						resolve: async () => "93.184.216.34",
						request: async () => new Response(new Uint8Array(body)),
					},
					signal,
				);
			},
		});
		autoSave = saver;
		saver.start();
		const profile = Object.keys(outsideProfile());
		const refusals = [...profile, "webm", "truncated final sample", "silent", "audio"];
		const bodies: Record<string, Buffer> = {
			...outsideProfile(),
			webm: Buffer.concat([
				Buffer.from("1a45dfa38b42868101428284", "hex"),
				Buffer.from("webm"),
				Buffer.alloc(32),
			]),
			"truncated final sample": h264Aac().subarray(0, h264Aac().length - 64),
			silent: await readFile("tests/fixtures/video/silent.mp4"),
			audio: h264Aac(),
		};
		const holds: Record<string, string | null> = {};
		for (const name of refusals) {
			// Poyo task IDs carry no spaces.
			const id = name.replace(/\W+/g, "-");
			await db.use((c) =>
				c.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,operation,poll_deadline,video_terms)
					VALUES (${id},'binding','poyo',1,'{}','submitting',${now},'h3-max','text-to-video',${now + 120_000},'[]')`),
			);
			await jobs.dispatchVideo(id, "balance-only", {
				provider: "poyo",
				body: {
					model: "h3-max",
					input: {
						prompt: id,
						duration: 5,
						resolution: "768p",
						aspect_ratio: "16:9",
						enable_safety_checker: false,
					},
				},
			});
			now += 2_000;
			body = bodies[name];
			await jobs.refresh(id);
			await idle();
			const row = await db.use((c) =>
				c.get<{ save_hold: string | null; save_tries: number }>(
					sql`SELECT save_hold, save_tries FROM image_job WHERE id=${id}`,
				),
			);
			holds[name] = row?.save_hold ?? (row?.save_tries ? `tries ${row.save_tries}` : null);
			expect(
				(await jobs.list()).find((job) => job.id === id),
				id,
			).toMatchObject({
				state: "completed",
				billing: { status: "reported", credits: "80" },
			});
		}
		expect(holds).toEqual({
			...Object.fromEntries(profile.map((name) => [name, "unsupported"])),
			webm: "webm",
			"truncated final sample": "tries 1",
			silent: null,
			audio: null,
		});
		jobs.close();
		await saver.close();
		await db.close();
		db = await openRuntimeInstallation(directory);
		const reopened = createGallery(db);
		await reopened.recover();
		const video = await reopened.openVideo("silent");
		if (!video) throw new Error("Expected the saved H3 clip to reopen.");
		try {
			expect((await video.handle.readFile()).equals(bodies.silent)).toBe(true);
		} finally {
			await video.handle.close();
		}
		await reopened.remove("audio");
		expect(await reopened.get("audio")).toBeNull();
	} finally {
		tracking?.close();
		await autoSave?.close();
		await db.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("one re-encoded poster is bound to the saved video, survives restart, and leaves on Remove", async () => {
	await withRuntime(async ({ queue, idle, db, directory, gallery, autoSave }) => {
		await queue("clip");
		await idle();
		const revision = (await gallery.get("clip"))?.revision;
		expect(revision).toMatch(/^[a-f0-9]{64}$/);
		if (!revision) throw new Error("Missing video revision");
		const jpeg = await sharp({
			create: { width: 640, height: 480, channels: 3, background: "#0856a8" },
		})
			.jpeg()
			.toBuffer();
		const signal = new AbortController().signal;
		const post = (rev: string, data = jpeg) =>
			gallery.savePoster("clip", rev, "image/jpeg", data, signal);
		// Reject stale and duplicate posts before sending a frame to the shared decoder.
		expect(await post("0".repeat(64), Buffer.alloc(0))).toBe(false);
		expect(await post(revision, Buffer.alloc(0))).toBeNull();
		expect(await gallery.poster("clip")).toBeNull();
		expect(await post(revision)).toBe(true);
		const poster = await gallery.poster("clip");
		if (!poster) throw new Error("Expected a poster");
		expect(await sharp(poster).metadata()).toMatchObject({
			width: 640,
			height: 480,
			format: "webp",
		});
		expect(await post(revision, Buffer.alloc(0))).toBe(false);
		expect((await gallery.get("clip"))?.revision).toBe(revision);
		expect((await gallery.list())[0].revision).toBeUndefined();
		expect((await gallery.list())[0].poster).toBe(true);
		const files = async () => (await readdir(directory)).filter((x) => x.startsWith("poster-"));
		const [name] = await files();
		expect(name).toBeTruthy();
		expect((await stat(join(directory, name))).mode & 0o777).toBe(0o600);
		// A damaged derivative must not prevent a later viewing from repairing it.
		const damaged = await readFile(join(directory, name));
		// Preserve the WebP header and length while corrupting the compressed frame.
		damaged.fill(0, Math.floor(damaged.length / 2));
		await writeFile(join(directory, name), damaged);
		expect(await gallery.poster("clip")).toBeNull();
		expect((await gallery.get("clip"))?.poster).toBeUndefined();
		// A competing writer leaves one byte too little for the complete poster record.
		{
			const info = disk.statfsSync(directory, { bigint: true });
			using _space = spyOn(disk, "statfsSync").mockReturnValue({
				...info,
				bsize: 1n,
				bavail: 512n * 1024n * 1024n + BigInt(damaged.length),
			});
			using other = reserveDisk(db, directory, 1);
			await expect(post(revision)).rejects.toBeInstanceOf(ScratchFull);
			expect(await gallery.poster("clip")).toBeNull();
			other.release();
			expect(await post(revision)).toBe(true);
			expect(runtimeEntry(db).pendingDisk).toBe(0n);
		}
		// Metadata repair does not replace the saved revision. A poster read must not do that repair.
		const original = (await readdir(directory)).find((name) => /^gallery-[a-f0-9]{64}$/.test(name));
		if (!original) throw new Error("Missing original");
		await chmod(join(directory, original), 0o400);
		expect(await gallery.poster("clip")).toBeNull();
		const orphan = name.replace(revision, "0".repeat(64));
		await writeFile(join(directory, orphan), poster);
		await writeFile(join(directory, `${name}.part`), poster);
		const restarted = createGallery(db);
		{
			using _remove = spyOn(fs, "rm").mockRejectedValueOnce(new Error("poster busy"));
			await restarted.recover();
			expect((await restarted.get("clip"))?.available).toBe(true);
			expect(await files()).toHaveLength(2);
		}
		await restarted.recover();
		expect(await files()).toEqual([name]);
		expect(await restarted.poster("clip")).toEqual(poster);
		await restarted.remove("clip");
		expect(await restarted.poster("clip")).toBeNull();
		expect(await post(revision)).toBe(false);
		expect(await files()).toEqual([]);
		expect(await autoSave.retry("clip")).toBe(true);
		await idle();
		const fresh = (await restarted.get("clip"))?.revision;
		expect(fresh).toBeTruthy();
		expect(fresh).not.toBe(revision);
		expect(await post(revision)).toBe(false);
		expect(await restarted.poster("clip")).toBeNull();
	});
});

test("a poster waiting on the shared decoder cannot publish after removal", async () => {
	await withRuntime(async ({ queue, idle, db }) => {
		await queue("clip");
		await idle();
		const verification = createSlots(1);
		const gallery = createGallery(db, { verification });
		const rev = (await gallery.get("clip"))?.revision;
		if (!rev) throw new Error("Missing video revision");
		const source = await sharp({
			create: { width: 64, height: 48, channels: 3, background: "#090" },
		})
			.webp()
			.toBuffer();
		const signal = new AbortController().signal;
		const release = await verification.take(signal);
		const saving = gallery.savePoster("clip", rev, "image/webp", source, signal);
		await gallery.remove("clip");
		release();
		expect(await saving).toBe(false);
		expect(await gallery.poster("clip")).toBeNull();
		expect(verification.held()).toBe(0);
	});
});

test("a poster read error leaves the original available for viewing and export", async () => {
	await withRuntime(async ({ queue, idle, directory, gallery }) => {
		await queue("clip");
		await idle();
		const revision = (await gallery.get("clip"))?.revision;
		if (!revision) throw new Error("Missing revision.");
		const frame = await sharp({
			create: { width: 80, height: 60, channels: 3, background: "#0856a8" },
		})
			.webp()
			.toBuffer();
		expect(
			await gallery.savePoster("clip", revision, "image/webp", frame, new AbortController().signal),
		).toBe(true);
		const handle = await open(directory);
		await handle.close();
		const proto = Object.getPrototypeOf(handle) as typeof handle;
		using _read = spyOn(proto, "read").mockRejectedValueOnce(new Error("poster read failed"));
		expect(await gallery.get("clip")).toMatchObject({ available: true, revision });
		expect(await gallery.poster("clip")).toBeTruthy();
	});
});

test("aborting a seek stops metadata repair without losing the saved clip", async () => {
	await withRuntime(async ({ queue, idle, directory, gallery }) => {
		await queue("clip");
		await idle();
		const name = (await readdir(directory)).find((name) => /^gallery-[a-f0-9]{64}$/.test(name));
		if (!name) throw new Error("Missing clip.");
		await chmod(join(directory, name), 0o400);
		const handle = await open(directory);
		await handle.close();
		const proto = Object.getPrototypeOf(handle) as typeof handle;
		const read = proto.read;
		const cancel = new AbortController();
		using _read = spyOn(proto, "read").mockImplementationOnce(async function (
			this: typeof handle,
			...args: unknown[]
		) {
			const result = await Reflect.apply(read, this, args);
			cancel.abort();
			return result;
		});
		const origin = new URL("http://studio.test");
		const url = new URL("/gallery/clip/media", origin);
		const seek = (signal?: AbortSignal) =>
			savedMedia(
				{ gallery, origin },
				"clip",
				url,
				new Request(url, { headers: { Range: "bytes=0-127" }, signal }),
			);
		await expect(seek(cancel.signal)).rejects.toMatchObject({ status: 503 });
		expect(Buffer.from(await (await seek()).arrayBuffer())).toEqual(sample.subarray(0, 128));
	});
});

test("a mounted player cannot seek into a same-size replacement of its clip", async () => {
	let bytes = sample;
	await withRuntime(
		async ({ queue, idle, gallery, autoSave }) => {
			await queue("clip");
			await idle();
			const origin = new URL("http://studio.test");
			const url = new URL("/gallery/clip/media", origin);
			const read = (revision: string) =>
				savedMedia(
					{ gallery, origin },
					"clip",
					url,
					new Request(url, {
						headers: {
							Range: "bytes=0-127",
							"x-siluet-revision": revision,
						},
					}),
				);
			const old = (await gallery.get("clip"))?.revision;
			if (!old) throw new Error("Missing revision.");
			expect(Buffer.from(await (await read(old)).arrayBuffer())).toEqual(sample.subarray(0, 128));
			await gallery.remove("clip");
			bytes = setField(sample, "moov/mvhd", 4, 17);
			expect(bytes.length).toBe(sample.length);
			expect(bytes).not.toEqual(sample);
			expect(await autoSave.retry("clip")).toBe(true);
			await idle();
			const next = (await gallery.get("clip"))?.revision;
			if (!next) throw new Error("Missing replacement.");
			expect(next).not.toBe(old);
			await expect(read(old)).rejects.toMatchObject({ status: 404 });
			expect(Buffer.from(await (await read(next)).arrayBuffer())).toEqual(bytes.subarray(0, 128));
		},
		async (_source, path) => {
			await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
			return { size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") };
		},
	);
});

test("Download again retires the unavailable clip's poster before its revision is forgotten", async () => {
	await withRuntime(async ({ queue, idle, directory, gallery, autoSave }) => {
		await queue("clip");
		await idle();
		const old = (await gallery.get("clip"))?.revision;
		if (!old) throw new Error("Missing revision.");
		const frame = await sharp({
			create: { width: 64, height: 48, channels: 3, background: "#ff0" },
		})
			.webp()
			.toBuffer();
		expect(
			await gallery.savePoster("clip", old, "image/webp", frame, new AbortController().signal),
		).toBe(true);
		const files = await readdir(directory);
		expect(files).toContain(`poster-${old}`);
		const clip = files.find((name) => /^gallery-[a-f0-9]{64}$/.test(name));
		if (!clip) throw new Error("Missing original.");
		await rm(join(directory, clip));
		expect((await gallery.get("clip"))?.available).toBe(false);
		expect(await autoSave.retry("clip")).toBe(true);
		expect(await readdir(directory)).not.toContain(`poster-${old}`);
		await idle();
		expect((await gallery.get("clip"))?.available).toBe(true);
	});
});

test("failed poster cleanup does not block Remove or Download again", async () => {
	await withRuntime(async ({ queue, idle, directory, gallery, autoSave }) => {
		await queue("clip");
		await idle();
		const old = (await gallery.get("clip"))?.revision;
		if (!old) throw new Error("Missing revision.");
		const path = join(directory, `poster-${old}`);
		await writeFile(path, "damaged");
		{
			using _remove = spyOn(fs, "rm").mockRejectedValueOnce(new Error("poster busy"));
			await gallery.remove("clip");
		}
		expect(await gallery.get("clip")).toBeNull();
		expect(await readdir(directory)).toContain(`poster-${old}`);
		await gallery.recover();
		expect(await readdir(directory)).not.toContain(`poster-${old}`);
		expect(await autoSave.retry("clip")).toBe(true);
		await idle();
		const revision = (await gallery.get("clip"))?.revision;
		if (!revision) throw new Error("Missing replacement.");
		const clip = (await readdir(directory)).find((name) => /^gallery-[a-f0-9]{64}$/.test(name));
		if (!clip) throw new Error("Missing original.");
		await mkdir(join(directory, `poster-${revision}`));
		await rm(join(directory, clip));
		expect((await gallery.get("clip"))?.available).toBe(false);
		expect(await autoSave.retry("clip")).toBe(true);
		await idle();
		expect((await gallery.get("clip"))?.available).toBe(true);
	});
});

test("a new ownership conflict stops an ordinary clip between chunks", async () => {
	const padded = Buffer.concat([sample, box("free", Buffer.alloc(65536))]);
	await withRuntime(
		async ({ db, gallery, queue, idle }) => {
			await queue("clip");
			await idle();
			const origin = new URL("http://studio.test");
			const response = await savedMedia({ gallery, origin }, "clip", origin, new Request(origin));
			const reader = response.body?.getReader();
			expect((await reader?.read())?.value?.length).toBe(65536);
			await db.use((c) =>
				c.run(sql`UPDATE image_job SET save_outcome='{"pairRemoval":null}' WHERE id='clip'`),
			);
			await expect(reader?.read()).rejects.toThrow("Saved file unavailable.");
		},
		fromBody(() => new Response(padded)),
	);
});
