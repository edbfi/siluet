import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { stagingWriters } from "../../db/gallery-staging";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { setup } from "../jobs/pair-handoff.fixture";
import { freeSpaceFloor } from "../media-staging/disk-space";
import { capture } from "../queue/contracts/original-delivery";
import { videoByteLimit } from "../video-media/limits";
import { createAutoSave } from "./auto-save";
import type { Transport } from "./download";
import { createGallery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { pausedExport } from "./paused-export.fixture";
import { handoff, insert, productionSave } from "./seedream-save.fixture";
import { videoTicket } from "./single-delivery.fixture";

const members = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT position,outcome,due,tries,attempt,json_extract(details,'$.reason') AS reason FROM gallery_pair_member ORDER BY position`,
		),
	);
const success = () => new Response(new Uint8Array([0, 1, 2, 3]));
function start(
	f: DeliveryFixture,
	h: Awaited<ReturnType<typeof setup>>,
	request: Transport["request"],
	stagingBytes?: number,
) {
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("Missing guarded worker");
	const transport = { resolve: async () => "93.184.216.34", request };
	const worker = createAutoSave(f.db, {
		transport,
		now: () => h.controls.time,
		readability: providerStore(f.db).jobReadability,
		readForSave: async () => {
			f.calls.push("ordinary status");
			return { kind: "failed" };
		},
		offlinePair: { tracker, transport },
		stagingBytes,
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
			return success();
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
		{ tries: 1, outcome: "captured" },
	]);
	controls.time += 1000;
	worker.recheck();
	await worker.idle();
	expect(requests.sort()).toEqual(["/clip", "/clip", "/clip", "/frame", "/frame"]);
	expect(await members(f)).toMatchObject([
		{ tries: 3, reason: "download", due: null },
		{ tries: 1, outcome: "captured" },
	]);
	expect(controls.reads).toBe(2);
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
				return success();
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
	await start(f, h, async () => success()).idle();
	expect(h.controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([
		{ outcome: "captured", tries: 0 },
		{ outcome: "captured", tries: 0 },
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
			bavail: freeSpaceFloor + supply + BigInt(4 - short),
		});
		await pausedExport(
			() => createGallery(f.db).exportOriginal(s.id, new AbortController().signal),
			async () => {
				expect(runtimeEntry(f.db).pendingDisk).toBe(supply);
				await start(f, h, async () => success()).idle();
				expect((await members(f))[0]).toMatchObject(
					short ? { reason: "disk", tries: 0 } : { outcome: "captured", tries: 0 },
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
		return url.pathname.startsWith("/image") ? new Response(referencePng) : success();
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
			return success();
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
			: success();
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
		{ outcome: "captured", tries: 0 },
		{ outcome: "captured", tries: 1 },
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
	const worker = start(f, h, async () => success());
	await worker.idle();
	expect(h.controls.reads).toBe(1);
	h.controls.time = until;
	await Promise.race([read.promise, Bun.sleep(1000)]);
	await worker.idle();
	expect(h.controls.reads).toBe(2);
	expect(await members(f)).toMatchObject([{ outcome: "captured" }, { outcome: "captured" }]);
	await h.jobs.close();
});

test("a lost deferral reply cannot rearm the old primary or spend a second try at restart", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	delete h.controls.item.last_frame_url;
	await h.refresh();
	let lost = false;
	let transfers = 0;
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
		const worker = start(f, h, async () => {
			transfers++;
			return new Response(null, { status: 503 });
		});
		await worker.idle();
		expect(lost).toBe(true);
		h.controls.time += 30000;
		worker.recheck();
		await worker.idle();
		expect(transfers).toBe(1);
		expect(h.controls.reads).toBe(1);
		await worker.close();
		f.worker = undefined;
	}
	expect(await h.reopen()).toBe(0);
	await start(f, h, async () => success()).idle();
	expect(h.controls.reads).toBe(2);
	expect((await members(f))[0]).toMatchObject({ outcome: "captured", tries: 1 });
	await h.jobs.close();
});
