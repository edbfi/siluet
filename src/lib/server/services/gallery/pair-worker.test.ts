import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { stagingWriters } from "../../db/gallery-staging";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { setup } from "../jobs/pair-handoff.fixture";
import { jpeg } from "../media-cleanup/original.fixture";
import { freeSpaceFloor } from "../media-staging/disk-space";
import { capture } from "../queue/contracts/original-delivery";
import { pairFiles } from "../queue/happywan-pair.fixture";
import { videoByteLimit } from "../video-media/limits";
import { createAutoSave } from "./auto-save";
import type { Transport } from "./download";
import { createGallery } from "./gallery";
import { type DeliveryFixture, now, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { offlineGallery } from "./pair-verification.fixture";
import { pausedExport } from "./paused-export.fixture";
import { handoff, insert, productionSave } from "./seedream-save.fixture";
import { videoTicket } from "./single-delivery.fixture";
import { createSlots } from "./slots";

const members = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT position,outcome,due,tries,attempt,json_extract(details,'$.reason') AS reason FROM gallery_pair_member ORDER BY position`,
		),
	);
const frame = await jpeg();
const clip = await fs.readFile(
	new URL("../../../../../tests/fixtures/video/text-frames/2206x946-24.mp4", import.meta.url),
);
const success = (url: URL) => new Response(url.pathname === "/frame" ? frame : clip);
const transport = {
	resolve: async () => "93.184.216.34",
	request: async (url: URL) => success(url),
};
function start(
	f: DeliveryFixture,
	h: Awaited<ReturnType<typeof setup>>,
	request: Transport["request"],
	stagingBytes?: number,
	verification?: ReturnType<typeof createSlots>,
	resolve: Transport["resolve"] = transport.resolve,
) {
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("Missing guarded worker");
	const source = { resolve, request };
	const worker = createAutoSave(f.db, {
		transport: source,
		now: () => h.controls.time,
		readability: providerStore(f.db).jobReadability,
		readForSave: async () => {
			f.calls.push("ordinary status");
			return { kind: "failed" };
		},
		offlinePair: { tracker, transport: source },
		stagingBytes,
		verification,
	});
	f.worker = worker;
	h.controls.recheck = worker.recheck;
	worker.start();
	return worker;
}

test("worker retries only failed primaries at 30 and 120 seconds, ignoring replacement Refresh URLs", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	const requests: string[] = [];
	const worker = start(f, h, async (url) => {
		requests.push(url.pathname);
		if (url.pathname === "/frame" && requests.filter((x) => x === "/frame").length === 2)
			return success(url);
		return new Response(null, { status: 503 });
	});
	await h.refresh();
	const first = controls.time;
	await worker.idle();
	expect(requests.sort()).toEqual(["/clip", "/frame"]);
	expect(await members(f)).toMatchObject([
		{ tries: 1, due: first + 30000 },
		{ tries: 1, due: first + 30000 },
	]);
	controls.item = {
		url: "https://cdn.example.net/new-clip",
		last_frame_url: "https://cdn.example.net/new-frame",
	};
	controls.expiry += 120000;
	await h.refresh();
	for (const time of [first + 29000, first + 30000, first + 149000]) {
		controls.time = time;
		if (time === first + 30000) {
			const claim = await h.claim(2);
			await h.jobs.startPair?.(claim, () => {
				f.calls.push("replayed primary");
			});
			claim.releaseWriter();
			expect(await h.saves.releasePairStaged(claim)).toBe(true);
		}
		worker.recheck();
		await worker.idle();
		expect(requests).toHaveLength(time < first + 30000 ? 2 : 4);
	}
	expect(await members(f)).toMatchObject([
		{ tries: 2, due: first + 150000 },
		{ tries: 1, outcome: "saved" },
	]);
	controls.time += 1000;
	worker.recheck();
	await worker.idle();
	expect(requests.sort()).toEqual(["/clip", "/clip", "/clip", "/frame", "/frame"]);
	expect(await members(f)).toMatchObject([
		{ tries: 3, reason: "download", due: null },
		{ tries: 1, outcome: "saved" },
	]);
	expect(controls.reads).toBe(2);
	// A settled failure never asks for a new link.
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(false);
	expect(f.calls).toBeEmpty();
	await h.jobs.close();
});

test.each([0, 1])(
	"two concurrent slots share the staging cap at one GiB minus %d",
	async (short) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		const opened = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const requests: string[] = [];
		const worker = start(
			f,
			h,
			async (url) => {
				requests.push(url.pathname);
				if (requests.length === 2 - short) opened.resolve();
				await finish.promise;
				return success(url);
			},
			2 * capture.bytes - short,
		);
		try {
			await opened.promise;
			const writers = await f.db.use(stagingWriters);
			expect(writers).toHaveLength(2 - short);
			expect(runtimeEntry(f.db).captureWriters).toEqual(new Set(writers.map((w) => w.attempt)));
			expect(requests[0]).toBe("/frame");
		} finally {
			finish.resolve();
		}
		await worker.idle();
		expect(requests).toEqual(["/frame", "/clip"]);
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		expect(runtimeEntry(f.db).captureWriters.size).toBe(0);
		await h.jobs.close();
	},
);

test("a shortened cutoff expires waiting work without spending another try or recovering the missing frame", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	delete h.controls.item.last_frame_url;
	await h.refresh();
	let transfers = 0;
	const worker = start(f, h, async () => {
		transfers++;
		return new Response(null, { status: 503 });
	});
	await worker.idle();
	h.controls.expiry = h.controls.time + 16000;
	await h.refresh();
	h.controls.time = h.controls.expiry;
	worker.recheck();
	await worker.idle();
	expect(await members(f)).toMatchObject([
		{ reason: "expired", tries: 1, due: null },
		{ reason: "not-returned", tries: 0, due: null },
	]);
	expect(transfers).toBe(1);
	expect(h.controls.reads).toBe(2);
	await h.jobs.close();
});

test("shutdown cancels both transfers for free and reopening recovers both with one shared read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	let calls = 0;
	const started = Promise.withResolvers<void>();
	const worker = start(f, h, async (_url, { signal }) => {
		if (++calls === 2) started.resolve();
		return new Promise((_, reject) =>
			signal?.addEventListener("abort", () => reject(Error("cancelled"))),
		);
	});
	await started.promise;
	await worker.close();
	expect(await members(f)).toMatchObject([
		{ attempt: null, tries: 0 },
		{ attempt: null, tries: 0 },
	]);
	expect(await h.reopen()).toBe(0);
	await start(f, h, transport.request).idle();
	expect(h.controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([
		{ outcome: "saved", tries: 0 },
		{ outcome: "saved", tries: 0 },
	]);
	await h.jobs.close();
});

test.each([0, 1])(
	"paired unknown-length growth charges actual bytes beside export with %d byte short",
	async (short) => {
		await using s = await productionSave();
		await s.start().idle();
		await s.f.worker?.close();
		const { f } = s;
		const h = await setup(f);
		delete h.controls.item.last_frame_url;
		await h.refresh();
		const supply = BigInt(videoByteLimit + referencePng.length);
		const info = disk.statfsSync(f.db.directory, { bigint: true });
		using _space = spyOn(disk, "statfsSync").mockReturnValue({
			...info,
			bsize: 1n,
			bavail: freeSpaceFloor + supply + BigInt(clip.length - short),
		});
		await pausedExport(
			() => createGallery(f.db).exportOriginal(s.id, new AbortController().signal),
			async () => {
				expect(runtimeEntry(f.db).pendingDisk).toBe(supply);
				await start(f, h, transport.request).idle();
				expect((await members(f))[0]).toMatchObject(
					short ? { reason: "disk", tries: 0 } : { outcome: "saved", tries: 0 },
				);
				expect(runtimeEntry(f.db).pendingDisk).toBe(supply);
			},
		);
		expect(runtimeEntry(f.db).pendingDisk).toBe(0n);
		await h.jobs.close();
	},
);

test("two occupied image slots let the paired clip start while the frame waits for release", async () => {
	await using s = await productionSave();
	const { f } = s;
	const second = await insert(f);
	const h = await setup(f);
	await h.refresh();
	const third = await insert(f);
	const release = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const calls: string[] = [];
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("missing tracker");
	const request = async (url: URL) => {
		calls.push(url.pathname);
		if (calls.length === 3) started.resolve();
		await release.promise;
		return url.pathname.startsWith("/image") ? new Response(referencePng) : success(url);
	};
	s.state.response = request;
	const worker = s.start(handoff(s.id), {
		now: () => h.controls.time,
		offlinePair: { tracker, transport: { resolve: async () => "93.184.216.34", request } },
	});
	worker.deliver(second, { ...handoff(second), url: "https://cdn.example.net/image2" });
	worker.deliver(third, { ...handoff(third), url: "https://cdn.example.net/image3" });
	try {
		await started.promise;
		expect(calls.toSorted()).toEqual(["/clip", "/image", "/image2"]);
		expect(await f.db.use(stagingWriters)).toHaveLength(3);
	} finally {
		release.resolve();
	}
	await worker.idle();
	expect(calls.slice(3).toSorted()).toEqual(["/frame", "/image3"]);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	await h.jobs.close();
});

test("an older pair retry becoming due during ordinary writer reservation keeps the last staging slot", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	delete h.controls.item.last_frame_url;
	await h.refresh();
	const requests: string[] = [];
	const worker = start(
		f,
		h,
		async (url) => {
			requests.push(url.pathname);
			if (url.pathname === "/image") return new Response(referencePng);
			return new Response(null, { status: requests.length === 1 ? 503 : 404 });
		},
		capture.bytes,
	);
	await worker.idle();
	const due = h.controls.time + 30000;
	expect((await members(f))[0]).toMatchObject({ tries: 1, due });
	const id = await insert(f);
	h.controls.time = due - 1;
	const writers = runtimeEntry(f.db).captureWriters;
	const add = writers.add.bind(writers);
	using _tick = spyOn(writers, "add").mockImplementation((token) => {
		h.controls.time = due;
		return add(token);
	});
	worker.deliver(id, handoff(id));
	await worker.idle();
	expect(requests).toEqual(["/clip", "/clip", "/image"]);
	expect(writers.size).toBe(0);
	await h.jobs.close();
});

test.each([-1, 1])(
	"ordinary and paired clips share one slot in due order (%i ms)",
	async (offset) => {
		await using f = await openDelivery();
		const { queue, click } = await videoTicket(f);
		const result = await queue.submit("owner", click);
		if (!("jobId" in result)) throw Error("missing legacy video");
		const { id } = await f.complete(result.jobId);
		const h = await setup(f);
		delete h.controls.item.last_frame_url;
		await h.refresh();
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET save_due=${h.controls.time + offset} WHERE id=${id}`),
		);
		h.controls.time += 2;
		const requests: string[] = [];
		const worker = start(f, h, async (url) => {
			requests.push(url.pathname);
			return success(url);
		});
		worker.deliver(id, { url: "https://cdn.example.net/ordinary", fallback: null });
		await worker.idle();
		expect(requests).toEqual(offset < 0 ? ["/ordinary", "/clip"] : ["/clip", "/ordinary"]);
		await h.jobs.close();
	},
);

test("a deferred primary survives failed cleanup without another read or overlap with the sibling", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const remove = fs.rm;
	let blocked = true;
	using _rm = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		if (blocked && options?.force && String(path).endsWith(".part")) throw Error("busy");
		return remove(path, options);
	});
	const calls: string[] = [];
	const worker = start(f, h, async (url) => {
		calls.push(url.pathname);
		return url.pathname === "/frame" && blocked
			? new Response(new Uint8Array([0]), { headers: { "content-length": "2" } })
			: success(url);
	});
	await worker.idle();
	expect((await members(f))[1]).toMatchObject({ attempt: null, tries: 1 });
	h.controls.time += 30000;
	worker.recheck();
	await worker.idle();
	expect(calls.filter((x) => x === "/frame")).toHaveLength(1);
	expect(await f.db.use(stagingWriters)).toHaveLength(1);
	blocked = false;
	worker.recheck();
	await worker.idle();
	expect(await members(f)).toMatchObject([
		{ outcome: "saved", tries: 0 },
		{ outcome: "saved", tries: 1 },
	]);
	expect(calls.toSorted()).toEqual(["/clip", "/frame", "/frame"]);
	expect(h.controls.reads).toBe(1);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	await h.jobs.close();
});

test.each(["rank", "generation", "discard"] as const)(
	"a superseded deferred clip never reuses a private primary (%s)",
	async (change) => {
		await using f = await openDelivery();
		const h = await setup(f);
		delete h.controls.item.last_frame_url;
		await h.refresh();
		let transfers = 0;
		const worker = start(f, h, async () => {
			transfers++;
			return new Response(null, { status: 503 });
		});
		await worker.idle();
		const set = (restore: boolean) =>
			f.db.use((db) =>
				db.run(
					change === "generation"
						? sql`UPDATE gallery_pair_member SET generation=${restore ? 1 : 2} WHERE position=1`
						: sql`UPDATE gallery_staging SET position=position+${restore ? -1 : 1} WHERE media_position=1`,
				),
			);
		if (change === "discard") await worker.discard(h.id);
		else await set(false);
		worker.recheck();
		await worker.idle();
		if (change !== "discard") await set(true);
		h.controls.time += 30000;
		worker.recheck();
		await worker.idle();
		expect(transfers).toBe(1);
		expect(h.controls.reads).toBe(1);
		await h.jobs.close();
	},
);

test("the shared recovery read wakes after the provider gate without polling", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	await h.reopen();
	const until = h.controls.time + 120;
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("missing tracker");
	const recover = tracker.recover;
	// Advance the gate after admission scanned it but before the read starts.
	using _gate = spyOn(tracker, "recover").mockImplementationOnce(async (id) => {
		await f.db.use((db) =>
			db.run(sql`UPDATE provider_gate SET query_after=${until} WHERE provider='toapis'`),
		);
		await recover(id);
	});
	const read = Promise.withResolvers<void>();
	h.controls.beforeReply = async () => read.resolve();
	const worker = start(f, h, transport.request);
	await worker.idle();
	expect(h.controls.reads).toBe(1);
	h.controls.time = until;
	await Promise.race([read.promise, Bun.sleep(1000)]);
	await worker.idle();
	expect(h.controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([{ outcome: "saved" }, { outcome: "saved" }]);
	await h.jobs.close();
});

test.each([false, true])(
	"a lost deferral reply reads a new link without rearming the old primary or spending a second try (restart %s)",
	async (restart) => {
		await using f = await openDelivery();
		const h = await setup(f);
		delete h.controls.item.last_frame_url;
		await h.refresh();
		let lost = false;
		const requests: string[] = [];
		const request = async (url: URL) => {
			requests.push(url.pathname);
			return url.pathname === "/clip" ? new Response(null, { status: 503 }) : success(url);
		};
		const use = f.db.use;
		{
			using _lost = spyOn(f.db, "use").mockImplementation(async (work) => {
				const value = await use(work);
				if (Array.isArray(value) && value[0]?.kind === "deferred") {
					lost = true;
					throw Error("lost reply");
				}
				return value;
			});
			const worker = start(f, h, request);
			await worker.idle();
			expect(lost).toBe(true);
			expect((await members(f))[0]).toMatchObject({ outcome: "pending", tries: 1 });
			h.controls.item = { url: "https://cdn.example.net/new-clip" };
			h.controls.time += 30000;
			if (!restart) {
				worker.recheck();
				await worker.idle();
			}
			await worker.close();
			f.worker = undefined;
		}
		if (restart) {
			expect(await h.reopen()).toBe(0);
			await start(f, h, request).idle();
		}
		expect(requests).toEqual(["/clip", "/new-clip"]);
		expect(h.controls.reads).toBe(2);
		expect((await members(f))[0]).toMatchObject({ outcome: "saved", tries: 1 });
		await h.jobs.close();
	},
);

test("the pending frame uses the shared decoder before the reopened clip's single recovery read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	expect(await h.jobs.capturePair?.(await h.claim(2), transport)).toBe("saved");
	await h.reopen();
	const slots = createSlots(1);
	const release = await slots.take(new AbortController().signal);
	const queued = Promise.withResolvers<void>();
	const run = slots.run;
	using _pause = spyOn(slots, "run").mockImplementation((signal, work) => {
		queued.resolve();
		return run(signal, work);
	});
	let during: unknown;
	h.controls.beforeReply = async () => {
		during = (await members(f))[1];
	};
	const worker = start(f, h, transport.request, undefined, slots);
	try {
		await queued.promise;
		expect(h.controls.reads).toBe(1);
	} finally {
		release();
	}
	await worker.idle();
	expect(during).toMatchObject({ outcome: "saved", tries: 0 });
	expect(h.controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([{ outcome: "saved" }, { outcome: "saved" }]);
	await h.jobs.close();
});

test("a transient local failure allows the sibling read, but its retry waits for the read while unrelated transfers continue", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	expect(
		await h.jobs.capturePair?.(await h.claim(2), {
			...transport,
			request: async () => new Response(frame.subarray(0, -2)),
		}),
	).toBe("saved");
	await h.reopen();
	const reading = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	h.controls.beforeReply = async () => {
		reading.resolve();
		await release.promise;
	};
	const open = fs.open;
	let attempts = 0;
	using _defer = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (String(path).startsWith(`${f.db.directory}/original-`) && ++attempts === 1)
			throw Object.assign(Error("busy"), { code: "EBUSY" });
		return open(path, ...args);
	});
	const other = Promise.withResolvers<void>();
	const worker = start(f, h, async (url) => {
		if (url.pathname === "/image") {
			other.resolve();
			return new Response(referencePng);
		}
		return success(url);
	});
	try {
		await reading.promise;
		expect(attempts).toBe(1);
		h.controls.time += 30000;
		const id = await insert(f);
		worker.deliver(id, handoff(id));
		await Promise.race([
			other.promise,
			Bun.sleep(1000).then(() => {
				throw Error("ordinary writer blocked");
			}),
		]);
		expect((await members(f))[1]).toMatchObject({ outcome: "captured", tries: 0 });
	} finally {
		release.resolve();
	}
	await worker.idle();
	expect(await members(f)).toMatchObject([
		{ outcome: "saved" },
		{ outcome: "damaged", tries: 1, due: null },
	]);
	expect(h.controls.reads).toBe(2);
	await h.jobs.close();
});

test("a fully captured pair finishes offline after expiry with no recovery read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	for (const position of [2, 1] as const)
		expect(await h.jobs.capturePair?.(await h.claim(position), transport)).toBe("saved");
	await providerStore(f.db).remove("toapis");
	h.controls.time = h.controls.expiry;
	await h.reopen();
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(false);
	await start(f, h, async () => {
		throw Error("unexpected request");
	}).idle();
	expect(h.controls.reads).toBe(1);
	expect(await members(f)).toMatchObject([{ outcome: "saved" }, { outcome: "saved" }]);
	await h.jobs.close();
});

test("shutdown drains the one in-flight recovery read without starting its returned transfers", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	await h.reopen();
	const reading = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	h.controls.beforeReply = async () => {
		reading.resolve();
		await release.promise;
	};
	let transfers = 0;
	const worker = start(f, h, async (url) => {
		transfers++;
		return success(url);
	});
	await reading.promise;
	let closed = false;
	const stop = worker.close().then(() => {
		closed = true;
	});
	try {
		await Bun.sleep(10);
		expect(closed).toBe(false);
	} finally {
		release.resolve();
	}
	await stop;
	expect(h.controls.reads).toBe(2);
	expect(transfers).toBe(0);
	expect(await members(f)).toMatchObject([
		{ attempt: null, tries: 0 },
		{ attempt: null, tries: 0 },
	]);
	await h.jobs.close();
});

test("a supported Refresh can only shorten the shared cutoff after both transfers finish", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	for (const position of [2, 1] as const)
		expect(await h.jobs.capturePair?.(await h.claim(position), transport)).toBe("saved");
	const deadline = h.controls.time + 45000;
	h.controls.expiry = deadline;
	await h.refresh();
	h.controls.expiry += 120000;
	await h.refresh();
	expect(
		await f.db.use((db) => db.get(sql`SELECT expires_at FROM image_job WHERE id=${h.id}`)),
	).toEqual({ expires_at: deadline });
	await h.jobs.close();
});

test("a recovered frame retains its shorter cutoff through deferral and a refused read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	controls.item = { last_frame_url: "https://cdn.example.net/frame" };
	await h.refresh();
	await h.reopen();
	const until = controls.time + 90000;
	controls.expiry = until;
	await h.jobs.recoverPair?.(h.id);
	const frame = await h.claim(2);
	const deadlines: number[] = [];
	await h.jobs.startPair?.(frame, (source) => {
		deadlines.push(source.expiresAt);
	});
	expect(deadlines).toEqual([until]);
	frame.releaseWriter();
	expect(await h.saves.settlePairStaged(frame, () => controls.time)).toMatchObject({
		kind: "deferred",
	});
	expect(
		await f.db.use((db) =>
			db.get(
				sql`SELECT json_extract(details,'$.retryUntil') AS cutoff FROM gallery_pair_member WHERE position=2`,
			),
		),
	).toEqual({ cutoff: until });
	await h.reopen();
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("missing tracker");
	const recover = tracker.recover;
	// The deadline wake runs during recovery, before dispatch can spend the read.
	const entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	using refused = spyOn(tracker, "recover").mockImplementationOnce(async (id) => {
		entered.resolve();
		await resume.promise;
		await recover(id);
	});
	const worker = start(f, h, transport.request);
	await entered.promise;
	try {
		controls.time = until;
		worker.recheck();
		// Let the deadline scan finish while recovery still owns the snapshot.
		await Bun.sleep(45);
	} finally {
		resume.resolve();
	}
	await worker.idle();
	expect(refused).toHaveBeenCalledTimes(1);
	expect(controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([
		{ outcome: "missing" },
		{ outcome: "failed", due: null, tries: 1, reason: "expired" },
	]);
	await h.jobs.close();
});

test.each([false, true])(
	"a damaged frame can recover only its committed rank and the original source or an unspent read (restart %s)",
	async (restart) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls } = h;
		await h.refresh();
		const requests: string[] = [];
		const request = async (url: URL) => {
			requests.push(url.pathname);
			if (url.pathname === "/frame" && requests.filter((p) => p === "/frame").length === 1)
				return new Response(frame.subarray(0, -2));
			return success(url);
		};
		if (restart) {
			for (const p of [2, 1] as const)
				expect(await h.jobs.capturePair?.(await h.claim(p), { ...transport, request })).toBe(
					"saved",
				);
			await h.reopen();
		}
		const tracker = h.jobs.pairWorker;
		if (!tracker) throw Error("missing tracker");
		const bind = tracker.bind;
		// Move the clock back between the final transaction check and publication.
		using binding = spyOn(tracker, "bind").mockImplementationOnce((...args) => {
			controls.time--;
			try {
				bind(...args);
			} finally {
				controls.time++;
			}
		});
		const worker = start(f, h, request);
		const first = controls.time;
		await worker.idle();
		expect(binding).toHaveBeenCalledTimes(1);
		expect((await members(f))[1]).toMatchObject({
			outcome: "damaged",
			tries: 1,
			due: first + 30000,
		});
		controls.item = {
			url: "https://cdn.example.net/new-clip",
			last_frame_url: "https://cdn.example.net/new-frame",
		};
		await h.refresh();
		controls.time = first + 30000;
		worker.recheck();
		await worker.idle();
		expect(requests.sort()).toEqual(["/clip", "/frame", "/frame"]);
		expect(await members(f)).toMatchObject([
			{ outcome: "saved" },
			{ outcome: "saved", tries: 1, due: null },
		]);
		expect(controls.reads).toBe(restart ? 3 : 2);
		expect(controls.timers.size).toBe(0);
		await h.jobs.close();
	},
);

test.each(["late withdrawal", "exhausted", "due at cutoff"])(
	"damage stays held and drops its startup source without a read (%s)",
	async (reason) => {
		await using f = await openDelivery();
		const h = await setup(f);
		h.controls.item = { last_frame_url: "https://cdn.example.net/frame" };
		if (reason === "due at cutoff") h.controls.expiry = h.controls.time + 60000;
		await h.refresh();
		const claim = await h.claim(2);
		expect(
			await h.jobs.capturePair?.(claim, {
				...transport,
				request: async () => new Response(frame.subarray(0, -2)),
			}),
		).toBe("saved");
		const exhausted = reason === "exhausted";
		if (exhausted)
			await f.db.use((db) => db.run(sql`UPDATE gallery_pair_member SET tries=2 WHERE position=2`));
		const [{ revision }] = await originalStorage(f.db).list(h.id);
		await h.reopen();
		const tracker = h.jobs.pairWorker;
		if (!tracker) throw Error("missing tracker");
		const available = () =>
			tracker.available(claim.job, 2, revision, h.controls.time, claim.generation, claim.cause);
		expect(await available()).toBe(!exhausted);
		using source = spyOn(tracker, "available");
		if (reason === "late withdrawal")
			source.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		await start(f, h, transport.request).idle();
		expect(source).toHaveBeenCalledTimes(reason === "late withdrawal" ? 2 : 0);
		expect(await available()).toBeFalse();
		expect((await members(f))[1]).toMatchObject({
			outcome: "damaged",
			tries: exhausted ? 3 : 1,
			due: null,
		});
		expect(await tracker.pendingRead(h.id)).toBe(false);
		expect(h.controls.reads).toBe(1);
		expect(
			await f.db.use((db) => db.all(sql`SELECT * FROM gallery_staging WHERE job_id=${h.id}`)),
		).toBeEmpty();
		await h.jobs.close();
	},
);

test("reopened retry only spends a read for the committed rank", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	controls.item = { last_frame_url: "https://cdn.example.net/frame" };
	await h.refresh();
	expect(
		await h.jobs.capturePair?.(await h.claim(2), {
			...transport,
			request: async () => new Response(frame.subarray(0, -2)),
		}),
	).toBe("saved");
	await h.reopen();
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("missing tracker");
	const original = tracker.recover;
	using recover = spyOn(tracker, "recover").mockImplementationOnce(async (...args) => {
		await f.db.use((db) =>
			db.get(
				sql`UPDATE gallery_staging SET position=position+100 WHERE media_position=2 RETURNING position`,
			),
		);
		return original(...args);
	});
	const worker = start(f, h, transport.request);
	await worker.idle();
	expect(recover).toHaveBeenCalled();
	expect(await tracker.pendingRead(h.id)).toBeFalse();
	expect(controls.reads).toBe(1);
	await h.jobs.close();
});

test("failed replacement cleanup keeps the charge and the original second backoff while the third transfer uses the first URL", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	let frames = 0;
	const worker = start(f, h, async (url) => {
		if (url.pathname === "/frame" && ++frames < 3) return new Response(frame.subarray(0, -2));
		return success(url);
	});
	await h.refresh();
	const startTime = controls.time;
	await worker.idle();
	const retire = () =>
		f.db.use((db) =>
			db.get(
				sql`SELECT m.tries,m.due,s.bytes,json_extract(m.details,'$.retirement.retryDue') AS retry FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND m.position=s.media_position WHERE m.position=2`,
			),
		);
	const rm = fs.rm;
	let blocked = 0;
	{
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).startsWith(`${f.db.directory}/original-`)) {
				blocked++;
				throw Error("busy");
			}
			return rm(path, options);
		});
		controls.time += 30000;
		worker.recheck();
		await worker.idle();
		expect(await retire()).toMatchObject({
			tries: 2,
			due: null,
			bytes: capture.bytes,
			retry: startTime + 150000,
		});
		const frameDetail = async (now: number) => {
			const gallery = createGallery(f.db, {
				offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => now },
			});
			return (await gallery.pairDetail?.(h.id, new AbortController().signal))?.jobs[1];
		};
		expect(await frameDetail(controls.time)).toMatchObject({
			status: "damaged",
			replacement: "queued",
		});
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		// Refresh shortens the shared deadline without replacing the private primary.
		controls.item = {
			url: "https://cdn.example.net/other",
			last_frame_url: "https://cdn.example.net/other-frame",
		};
		controls.expiry = startTime + 160000;
		await h.refresh();
		await worker.idle();
		expect(await frameDetail(controls.expiry - 1)).toHaveProperty("replacement", "queued");
		expect(await frameDetail(controls.expiry)).not.toHaveProperty("replacement");
		expect(blocked).toBe(1);
	}
	controls.time = startTime + 60000;
	worker.recheck();
	await worker.idle();
	expect(await retire()).toMatchObject({
		tries: 2,
		due: startTime + 150000,
		bytes: 0,
		retry: null,
	});
	controls.time = startTime + 150000;
	worker.recheck();
	await worker.idle();
	expect(await retire()).toMatchObject({ tries: 2, due: null, bytes: null, retry: null });
	expect((await members(f))[1]).toMatchObject({ outcome: "saved" });
	expect(frames).toBe(3);
	expect(controls.reads).toBe(2);
	// Nor does a file stored on the last try.
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(false);
	await h.jobs.close();
});

test("a failed replacement rechecks the damaged prior before spending the last try", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	let frames = 0;
	let prior = "";
	let busy = false;
	let checks = 0;
	let images = 0;
	const stat = fs.lstat;
	using _defer = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
		// Let inspection succeed, then make the fallback busy during the claim.
		if (path === prior && (busy || ++checks === 2))
			throw Object.assign(Error("busy"), { code: "EBUSY" });
		return stat(path, options);
	}) as typeof fs.lstat);
	const worker = start(f, h, async (url) => {
		if (url.pathname === "/image") {
			images++;
			return new Response(referencePng);
		}
		if (url.pathname !== "/frame") return success(url);
		if (++frames === 1) return new Response(frame.subarray(0, -2));
		if (frames === 2) {
			await fs.rm(prior);
			busy = true;
		}
		return new Response(null, { status: 503 });
	});
	await h.refresh();
	await worker.idle();
	const [still] = (await originalStorage(f.db).list(h.id)).filter((r) => r.position === 2);
	prior = still.path;
	const id = await insert(f);
	h.controls.time += 30000;
	worker.deliver(id, handoff(id));
	await worker.idle();
	expect(images).toBe(1);
	expect(frames).toBe(1);
	expect((await members(f))[1]).toMatchObject({ outcome: "damaged", tries: 1, attempt: null });
	h.controls.time += 30000;
	worker.recheck();
	await worker.idle();
	expect((await members(f))[1]).toMatchObject({
		outcome: "damaged",
		tries: 2,
		due: h.controls.time + 120000,
	});
	busy = false;
	h.controls.time += 30000;
	worker.recheck();
	await worker.idle();
	expect((await members(f))[1]).toMatchObject({ outcome: "unavailable", tries: 2, due: null });
	expect(
		await f.db.use((db) => db.all(sql`SELECT * FROM gallery_staging WHERE job_id=${h.id}`)),
	).toBeEmpty();
	expect(frames).toBe(2);
	await h.jobs.close();
});

test.each([
	["before handoff", "ready", 0],
	["streaming", "ready", 0],
	["partial cleanup", "ready", 1],
	["partial cleanup", "busy", 1],
	["partial cleanup", "busy before clock rollback", 0],
	["failed transfer", "busy", 1],
	["withdrawal", "busy", 0],
] as const)(
	"joint removal preserves charges through %s when settlement is %s",
	async (phase, settlement, tries) => {
		const rollback = settlement !== "ready";
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		expect(await h.jobs.capturePair?.(await h.claim(2), transport)).toBe("saved");
		const [saved] = await originalStorage(f.db).list(h.id);
		if (rollback)
			await f.db.use((db) =>
				db.run(sql`CREATE TRIGGER stop_settlement BEFORE UPDATE OF attempt ON gallery_pair_member
				WHEN OLD.position=1 AND OLD.attempt IS NOT NULL AND NEW.attempt IS NULL
				BEGIN SELECT RAISE(ABORT,'busy'); END`),
			);
		const pause = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const use = f.db.use;
		const remove = fs.rm;
		let blocked = phase === "partial cleanup";
		using _hold = spyOn(f.db, "use").mockImplementation(async (work) => {
			const result = await use(work);
			if (
				phase === "before handoff" &&
				result &&
				typeof result === "object" &&
				"releaseWriter" in result
			) {
				pause.resolve();
				await resume.promise;
			}
			return result;
		});
		using _rm = spyOn(fs, "rm").mockImplementation(async (p, opts) => {
			if (blocked && String(p).endsWith(".part")) throw Error("busy");
			return remove(p, opts);
		});
		const calls: string[] = [];
		const worker = start(f, h, async (url) => {
			calls.push(url.pathname);
			if (phase === "withdrawal") h.controls.enabled = false;
			if (phase === "streaming") {
				pause.resolve();
				await resume.promise;
			}
			return new Response(new Uint8Array([0]), { headers: { "content-length": "2" } });
		});
		const gallery = offlineGallery(f, h, worker.discard);
		try {
			if (phase === "partial cleanup" || rollback) await worker.idle();
			else await pause.promise;
			const held = await f.db.use(stagingWriters);
			expect(held).toEqual([{ attempt: expect.any(String), bytes: capture.bytes }]);
			if (rollback) {
				// Let cleanup win the race with Remove. No receipt existed at writer stop.
				h.controls.enabled = true;
				blocked = false;
				if (settlement === "busy before clock rollback") {
					h.controls.time--;
					worker.recheck();
					await worker.idle();
					expect(await f.db.use(stagingWriters)).toEqual(held);
					expect(runtimeEntry(f.db).pairTransfers.size).toBe(1);
					h.controls.time++;
				}
				await f.db.use((db) => db.run(sql`DROP TRIGGER stop_settlement`));
				if (settlement === "busy before clock rollback") {
					// A mismatched claim refuses release without throwing. Keep the writer registered.
					const shift = (ms: number) =>
						f.db.use((db) =>
							db.run(
								sql`UPDATE gallery_pair_member SET claimed_at=claimed_at+${ms} WHERE attempt=${held[0].attempt}`,
							),
						);
					await shift(1);
					worker.recheck();
					await worker.idle();
					expect(await f.db.use(stagingWriters)).toEqual(held);
					expect(runtimeEntry(f.db).pairTransfers.size).toBe(1);
					await shift(-1);
				}
				worker.recheck();
				await worker.idle();
				expect(await f.db.use(stagingWriters)).toBeEmpty();
			}
			expect(
				await gallery.removePair?.(
					h.id,
					2,
					saved.revision,
					"remove-both",
					new AbortController().signal,
				),
			).toBe(rollback ? "complete" : "pending");
			if (!rollback) {
				expect(await f.db.use(stagingWriters)).toEqual(held);
				expect(await Bun.file(saved.path).exists()).toBeTrue();
			}
		} finally {
			blocked = false;
			resume.resolve();
		}
		worker.recheck();
		await worker.idle();
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		expect(await Bun.file(saved.path).exists()).toBeFalse();
		expect(runtimeEntry(f.db).pairStops.size).toBe(0);
		expect(runtimeEntry(f.db).pairTransfers.size).toBe(0);
		await worker.close();
		f.worker = undefined;
		expect(calls).toEqual(phase === "before handoff" ? [] : ["/clip"]);
		expect(await members(f)).toMatchObject([
			{ tries, due: null, attempt: null },
			{ tries: 0, due: null, attempt: null },
		]);
		expect(h.controls.reads).toBe(1);
		await h.jobs.close();
	},
);

test.each(["verification", "recovery"] as const)(
	"removing a complete private frame fences a late %s reply",
	async (phase) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		expect(await h.jobs.capturePair?.(await h.claim(2), transport)).toBe("saved");
		const [saved] = await originalStorage(f.db).list(h.id);
		const started = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const slots = createSlots(1);
		const run = slots.run;
		using _block = spyOn(slots, "run").mockImplementation(async (signal, work) => {
			if (phase === "verification") {
				started.resolve();
				await resume.promise;
			}
			return run(signal, work);
		});
		if (phase === "verification")
			expect(await h.jobs.capturePair?.(await h.claim(1), transport)).toBe("saved");
		if (phase === "recovery") {
			await h.reopen();
			h.controls.beforeReply = async () => {
				started.resolve();
				await resume.promise;
			};
		}
		const requests: string[] = [];
		const worker = start(
			f,
			h,
			async (url) => {
				requests.push(url.pathname);
				return success(url);
			},
			undefined,
			slots,
		);
		const gallery = offlineGallery(f, h, worker.discard);
		try {
			await started.promise;
			expect(
				await gallery.removePair?.(
					h.id,
					2,
					saved.revision,
					"remove-both",
					new AbortController().signal,
				),
			).toBe("complete");
		} finally {
			resume.resolve();
		}
		await worker.idle();
		expect(await originalStorage(f.db).list(h.id)).toBeEmpty();
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		expect(requests).toEqual([]);
		expect(h.controls.reads).toBe(phase === "verification" ? 1 : 2);
		expect((await members(f))[1]).toMatchObject({
			outcome: phase === "verification" ? "captured" : "saved",
			due: null,
			tries: 0,
		});
		await h.jobs.close();
	},
);

test("a failed joint unlink waits for the worker retry delay while unrelated saves continue", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const calls: string[] = [];
	const worker = start(f, h, async (url) => {
		calls.push(url.pathname);
		return url.pathname === "/image" ? new Response(referencePng) : success(url);
	});
	await worker.idle();
	const [video] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h, async (id) => {
		await worker.discard(id);
		await worker.idle();
	});
	const rm = fs.rm;
	let blocked = 0;
	const use = f.db.use;
	let scanned = false;
	let competing: string | undefined;
	using _intercept = spyOn(f.db, "use").mockImplementation(async (work) => {
		const result = await use(work);
		if (
			!scanned &&
			result &&
			typeof result === "object" &&
			"charges" in result &&
			"files" in result
		) {
			// Run a competing scan and retry between receipt commit and foreground unlink.
			scanned = true;
			worker.recheck();
			await worker.idle();
			competing = await gallery.removePair?.(
				h.id,
				1,
				video.revision,
				"retry",
				new AbortController().signal,
			);
		}
		return result;
	});

	{
		using _busy = spyOn(fs, "rm").mockImplementation(async (p, opts) => {
			if (String(p).startsWith(`${f.db.directory}/original-`)) {
				blocked++;
				throw Error("busy");
			}
			return rm(p, opts);
		});
		expect(
			await gallery.removePair?.(
				h.id,
				1,
				video.revision,
				"remove-both",
				new AbortController().signal,
			),
		).toBe("pending");
		await worker.idle();
		const other = await insert(f);
		worker.deliver(other, handoff(other));
		await worker.idle();
		expect(competing).toBe("refused");
		expect(blocked).toBe(1);
		expect(calls.toSorted()).toEqual(["/clip", "/frame", "/image"]);
		expect((await originalStorage(f.db).list(other))[0]).toMatchObject({
			available: 1,
			classification: "verified",
		});
		expect(f.calls).toBeEmpty();
	}
	h.controls.time += 30000;
	worker.recheck();
	await worker.idle();
	expect(await Bun.file(video.path).exists()).toBeFalse();
	await h.jobs.close();
});

async function settled(f: DeliveryFixture, outcome: string) {
	for (let i = 0; i < 2000; i++) {
		const [clip] = (await members(f)) as { outcome: string }[];
		if (clip?.outcome === outcome) return;
		await Bun.sleep(1);
	}
	throw Error(`clip never ${outcome}`);
}

const checkModels = (f: DeliveryFixture, at: number) =>
	f.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=${at}`));

test.each(["both", "frame", "spent"] as const)(
	"a stopped transfer reads its lost link once, after the model list is fresh (%s)",
	async (lost) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls } = h;
		if (lost === "spent") delete controls.item.url;
		await h.refresh();
		const requests: string[] = [];
		const waiting = Promise.withResolvers<void>();
		let resolved = 0;
		const worker = start(
			f,
			h,
			async (url) => {
				requests.push(url.pathname);
				return success(url);
			},
			undefined,
			undefined,
			async () => {
				// The list lapses after the claim, before the first request.
				const call = ++resolved;
				if (lost === "both") {
					if (call === 2) waiting.resolve();
					await waiting.promise;
				}
				// The frame resolves first. Let the clip finish before it stops.
				if (lost === "frame" && call === 1) await settled(f, "saved");
				if (lost === "frame" ? call === 1 : call <= 2) await checkModels(f, 1);
				return transport.resolve();
			},
		);
		const again = async () => {
			controls.time += 15000;
			worker.recheck();
			await worker.idle();
		};
		await worker.idle();
		const pending = { outcome: "pending", tries: 0, attempt: null, due: expect.any(Number) };
		expect(requests).toEqual(lost === "frame" ? ["/clip"] : []);
		expect((await members(f))[1]).toMatchObject(pending);
		// A list that stays stale never causes a read, and an unsent one stays available.
		for (let i = 0; i < 3; i++) await again();
		expect(controls.reads).toBe(1);
		await checkModels(f, controls.time);
		await h.refresh();
		expect(controls.reads).toBe(2);
		await again();
		expect(controls.reads).toBe(3);
		if (lost === "spent") {
			// Losing the replacement as well waits for a restart.
			await checkModels(f, controls.time);
			for (let i = 0; i < 3; i++) await again();
			expect(controls.reads).toBe(3);
			expect(requests).toBeEmpty();
			expect((await members(f))[1]).toMatchObject(pending);
		} else {
			for (let i = 0; i < 3; i++) await again();
			expect(controls.reads).toBe(3);
			expect(requests.sort()).toEqual(["/clip", "/frame"]);
			expect(await members(f)).toMatchObject([
				{ outcome: "saved", tries: 0 },
				{ outcome: "saved", tries: 0 },
			]);
		}
		await h.jobs.close();
	},
);

test("a lost link waits for the captured sibling before its one read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	await h.refresh();
	const requests: string[] = [];
	const open = fs.open;
	const read = new Set<string>();
	let busy = true;
	using _defer = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
		// Capture writes the file and reads it once. Only verification stays blocked.
		const name = String(path);
		if (busy && flags !== "wx" && name.startsWith(`${f.db.directory}/original-`)) {
			if (read.has(name)) throw Object.assign(Error("busy"), { code: "EBUSY" });
			read.add(name);
		}
		return open(path, flags, mode);
	});
	let resolved = 0;
	const worker = start(
		f,
		h,
		async (url) => {
			requests.push(url.pathname);
			return success(url);
		},
		undefined,
		undefined,
		async () => {
			// Withdraw only the frame's transfer, after the clip is stored.
			if (++resolved === 1) {
				await settled(f, "captured");
				await checkModels(f, 1);
			}
			return transport.resolve();
		},
	);
	await worker.idle();
	await checkModels(f, controls.time);
	controls.time += 15000;
	worker.recheck();
	await worker.idle();
	expect(await members(f)).toMatchObject([{ outcome: "captured" }, { outcome: "pending" }]);
	expect(controls.reads).toBe(1);
	busy = false;
	for (let i = 0; i < 3; i++) {
		controls.time += 30000;
		worker.recheck();
		await worker.idle();
	}
	expect(controls.reads).toBe(2);
	expect(requests).toEqual(["/clip", "/frame"]);
	expect(await members(f)).toMatchObject([{ outcome: "saved" }, { outcome: "saved" }]);
	await h.jobs.close();
});

test.each([
	"clock",
	"refused clock",
	"invalid clock",
	"pause",
	"key",
	"cutoff",
	"removed",
	"closed",
] as const)("a lost link keeps the recovery limits (%s)", async (limit) => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	delete controls.item.url;
	await h.refresh();
	controls.time += 15000;
	// The transfer is last allowed here, after its link was handed over.
	const at = controls.time + 30000;
	let stopped = false;
	const worker = start(
		f,
		h,
		async (url) => {
			if (!stopped && limit === "clock") controls.time -= 10000;
			else if (!stopped && limit === "refused clock") throw Error("sent after refusal");
			else if (!stopped && limit === "invalid clock") controls.time = NaN;
			else if (!stopped) await f.db.use((db) => db.run(sql`DELETE FROM provider_inventory`));
			stopped = true;
			return success(url);
		},
		undefined,
		undefined,
		async () => {
			if (stopped) return transport.resolve();
			controls.time = at;
			if (limit === "refused clock") {
				// The check at this valid time refuses the list. Then the clock rolls back.
				stopped = true;
				await checkModels(f, 1);
				const use = f.db.use;
				const refusing = spyOn(f.db, "use").mockImplementationOnce(async (work) => {
					const value = await use(work);
					controls.time = at - 10000;
					refusing.mockRestore();
					return value;
				});
			}
			return transport.resolve();
		},
	);
	await worker.idle();
	expect((await members(f))[1]).toMatchObject({ outcome: "pending", tries: 0, attempt: null });
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(true);
	await f.db.use((db) =>
		db.run(
			sql`INSERT OR IGNORE INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		),
	);
	if (limit === "refused clock") await checkModels(f, now);
	if (limit === "invalid clock") controls.time = at - 10000;
	if (limit === "pause")
		await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason='unknown-status'`));
	if (limit === "key")
		await providerStore(f.db).save("toapis", "replacement", controls.time, false, 1);
	if (limit === "cutoff") controls.time = controls.expiry;
	if (limit === "removed") await worker.discard(h.id);
	if (limit === "closed") await h.jobs.close();
	for (let i = 0; i < 3; i++) {
		worker.recheck();
		await worker.idle();
	}
	expect(controls.reads).toBe(1);
	if (limit.endsWith("clock")) {
		controls.time = at;
		worker.recheck();
		await worker.idle();
		expect(controls.reads).toBe(2);
		expect((await members(f))[1]).toMatchObject({ outcome: "saved", tries: 0 });
	}
	await h.jobs.close();
});

test("an invalid clock costs only the stopped file its link", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	await h.refresh();
	const at = controls.time;
	const stop = async (url: URL) => {
		controls.time = NaN;
		return success(url);
	};
	expect(await h.jobs.capturePair?.(await h.claim(2), { ...transport, request: stop })).toBe(
		"fenced",
	);
	controls.time = at + 15000;
	controls.item = {
		url: "https://cdn.example.net/clip?new",
		last_frame_url: "https://cdn.example.net/frame?new",
	};
	const requests: string[] = [];
	const worker = start(f, h, async (url) => {
		requests.push(url.pathname + url.search);
		return success(url);
	});
	await worker.idle();
	// The clip keeps its first link. Only the frame needs a new one.
	expect(requests).toEqual([
		new URL(pairFiles.url).pathname + new URL(pairFiles.url).search,
		"/frame?new",
	]);
	expect(controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([{ outcome: "saved" }, { outcome: "saved" }]);
	await h.jobs.close();
});

test("a retry deferred after a clock rollback keeps its link until the last allowed time", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	delete controls.item.url;
	await h.refresh();
	const at = controls.time + 60000;
	const claim = await h.claim(2);
	expect(
		await h.jobs.capturePair?.(claim, {
			resolve: async () => {
				controls.time = at;
				return transport.resolve();
			},
			request: async () => {
				controls.time = at - 50000;
				return new Response(null, { status: 503 });
			},
		}),
	).toBe("failed");
	const requests: string[] = [];
	const worker = start(f, h, async (url) => {
		requests.push(url.pathname);
		return success(url);
	});
	// The retry is due before the clock has caught up.
	for (const time of [at - 20000, at - 1, at]) {
		controls.time = time;
		worker.recheck();
		await worker.idle();
		expect(requests).toEqual(time < at ? [] : ["/frame"]);
	}
	expect(controls.reads).toBe(1);
	expect((await members(f))[1]).toMatchObject({ outcome: "saved", tries: 1 });
	await h.jobs.close();
});

test.each([5000, 15000])(
	"a clock moving back %i ms after a retry is saved does not lose its link",
	async (step) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls } = h;
		delete controls.item.url;
		await h.refresh();
		const use = f.db.use;
		let settledAt = 0;
		const requests: string[] = [];
		const worker = start(f, h, async (url) => {
			requests.push(url.pathname);
			if (requests.length > 1) return success(url);
			controls.time += 10000;
			return new Response(null, { status: 503 });
		});
		{
			using _step = spyOn(f.db, "use").mockImplementation(async (work) => {
				const value = await use(work);
				if (!settledAt && Array.isArray(value) && value[0]?.kind === "deferred") {
					settledAt = controls.time;
					controls.time -= step;
				}
				return value;
			});
			await worker.idle();
		}
		expect(settledAt).toBeGreaterThan(0);
		for (const time of [settledAt - 1, settledAt + 15000, settledAt + 30000]) {
			controls.time = time;
			worker.recheck();
			await worker.idle();
			expect(requests).toHaveLength(time < settledAt + 30000 ? 1 : 2);
		}
		expect(controls.reads).toBe(1);
		expect((await members(f))[1]).toMatchObject({ outcome: "saved", tries: 1 });
		await h.jobs.close();
	},
);

test("a sibling finishing past its cutoff still moves the lost link's clock floor", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	await h.refresh();
	const at = controls.time;
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: at + 20000 })} WHERE position=1`,
		),
	);
	const claims = [await h.claim(2), await h.claim(1)] as const;
	const opened = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const clip = h.jobs.capturePair?.(claims[1], {
		...transport,
		request: async (url) => {
			opened.resolve();
			await release.promise;
			return success(url);
		},
	});
	await opened.promise;
	controls.time = at + 20000;
	for (const run of [...controls.timers.keys()]) await run();
	const stop = async (url: URL) => {
		await f.db.use((db) => db.run(sql`DELETE FROM provider_inventory`));
		return success(url);
	};
	expect(await h.jobs.capturePair?.(claims[0], { ...transport, request: stop })).toBe("fenced");
	await f.db.use((db) =>
		db.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		),
	);
	controls.time = at + 60000;
	release.resolve();
	expect(await clip).toBe("saved");
	for (const time of [at + 40000, at + 60000]) {
		controls.time = time;
		await h.jobs.recoverPair?.(h.id);
		expect(controls.reads).toBe(time < at + 60000 ? 1 : 2);
	}
	await h.jobs.close();
});

test("a lost link never reads while its sibling still waits in time without a link", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const retryUntil = h.controls.time + 60000;
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil })} WHERE position=1`,
		),
	);
	// Take the clip's link without a worker, then leave its row waiting.
	const frame = await h.claim(2);
	const clip = await h.claim(1);
	await h.jobs.startPair?.(clip, () => {});
	expect(await h.saves.releasePairStaged(clip)).toBe(true);
	const stop = async () => {
		await checkModels(f, 1);
		return transport.resolve();
	};
	expect(await h.jobs.capturePair?.(frame, { ...transport, resolve: stop })).toBe("fenced");
	await checkModels(f, h.controls.time);
	h.controls.time += 15000;
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(true);
	for (let i = 0; i < 3; i++) await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(1);
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(false);
	await h.jobs.close();
});

test.each(["available", "missing"] as const)(
	"a sibling expiring just before its sweep does not strand the lost link (%s)",
	async (reply) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls } = h;
		await h.refresh();
		const cutoff = controls.time + 20000;
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: cutoff })} WHERE position=1`,
			),
		);
		const claim = await h.claim(2);
		const stop = async () => {
			await checkModels(f, 1);
			return transport.resolve();
		};
		expect(await h.jobs.capturePair?.(claim, { ...transport, resolve: stop })).toBe("fenced");
		await checkModels(f, controls.time);
		expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(false);
		controls.time = cutoff;
		for (const run of [...controls.timers.keys()]) await run();
		expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(true);
		if (reply === "missing") delete controls.item.url;
		// The clip's row still waits here. Only a later sweep would settle it.
		for (let i = 0; i < 3; i++) {
			await h.jobs.recoverPair?.(h.id);
			expect(controls.reads).toBe(2);
		}
		const requests: string[] = [];
		await start(f, h, async (url) => {
			requests.push(url.pathname);
			return success(url);
		}).idle();
		expect(requests).toEqual(["/frame"]);
		expect(controls.reads).toBe(2);
		const [clip, still] = await members(f);
		expect(clip).toMatchObject({ outcome: reply === "missing" ? "missing" : "failed", due: null });
		expect(still).toMatchObject({ outcome: "saved", tries: 0 });
		await h.jobs.close();
	},
);
