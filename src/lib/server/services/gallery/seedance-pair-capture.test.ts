import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { stagingWriters } from "../../db/gallery-staging";
import { bytes, completed, writers } from "../../db/seedance-pair-staging.fixture";
import { pairHandoffs } from "../jobs/pair-handoff";
import { item, setup } from "../jobs/seedance-pair-lookup.fixture";
import { models } from "../queue/seedance-pair.fixture";
import { CaptureCleanupFailed } from "./capture";
import type { Transport } from "./download";
import { type DeliveryFixture, now, openDelivery } from "./original-delivery.fixture";
import { deliveryRevision, originalStorage } from "./original-storage";

const frame = Buffer.from([255, 216, 1, 2, 255, 217]);
const clip = Buffer.from([0, 0, 0, 8, 102, 116, 121, 112]);
const destination = "https://delivery.example.net/both?signature=1";
const resolve = async () => "93.184.216.34";
const binary: Transport = {
	resolve,
	request: async (url) => new Response(url.pathname === "/clip" ? clip : frame),
};
const truncated = async () => new Response(frame, { headers: { "content-length": "7" } });
const members = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(sql`SELECT m.position,m.outcome,m.attempt,m.tries,m.due,m.details,s.position AS rank,s.bytes,
			json_extract(m.details,'$.retryUntil') AS cutoff,json_extract(m.details,'$.reason') AS reason
			FROM gallery_pair_member m LEFT JOIN gallery_staging s
			ON s.job_id=m.job_id AND s.media_position=m.position ORDER BY m.position`),
	);
const privateFiles = async (f: DeliveryFixture) =>
	(await fs.readdir(f.db.directory)).filter((name) => /^(capture-|original-)/.test(name));

test("only the Seedance observation can capture its frame", async () => {
	await using f = await openDelivery();
	const h = await completed(f);
	const calls: string[] = [];
	const transport: Transport = {
		resolve,
		async request(url) {
			calls.push(url.pathname);
			return new Response(frame);
		},
	};
	const happyWan = pairHandoffs(
		f.db,
		() => true,
		() => false,
		h.clock,
		async () => true,
		() => () => {},
	);
	const writer = await h.take(h.pending[0]);
	expect(await happyWan.capture?.(writer, transport)).toBe("fenced");
	expect(calls).toBeEmpty();
	expect(await originalStorage(f.db).list(h.row.id)).toBeEmpty();
	expect(await h.release(writer)).toBeTrue();
	const own = await h.take(h.pending[0]);
	expect(await h.tracker.capture(own, transport)).toBe("saved");
	expect(calls).toEqual(["/frame"]);
	expect(await h.slots()).toEqual([h.pending[1]]);
});

test.each(models)(
	"%s captures each primary while its sibling is still streaming",
	async (model) => {
		await using f = await openDelivery();
		const h = await completed(f, model);
		const image = await h.take(h.pending[0]);
		const video = await h.take(h.pending[1]);
		const [first, blocked] = model === models[0] ? [image, video] : [video, image];
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const calls: string[] = [];
		const transport: Transport = {
			resolve,
			async request(url, init) {
				const headers = new Headers(init.headers);
				expect(headers.has("authorization")).toBeFalse();
				expect(init.credentials).toBe("omit");
				calls.push(`${url.protocol}//${headers.get("host")}${url.pathname}${url.search}`);
				return binary.request(url, init);
			},
		};
		const before = await members(f);
		const pending = h.tracker.capture(blocked, {
			resolve,
			async request(url, init) {
				started.resolve();
				await finish.promise;
				return transport.request(url, init);
			},
		});
		expect(await Promise.race([started.promise, pending])).toBeUndefined();
		try {
			expect(await h.tracker.capture(blocked, transport)).toBe("fenced");
			expect(h.permits.size).toBe(2);
			expect(await h.tracker.capture(first, transport)).toBe("saved");
			expect(h.permits.get(blocked.position)).toBe(blocked.token);
			expect((await members(f))[blocked.position - 1]).toEqual(before[blocked.position - 1]);
		} finally {
			finish.resolve();
		}
		expect(await pending).toBe("saved");
		expect([...h.timers.values()]).toEqual([now + 300_000]);
		expect(h.permits.size).toBe(0);
		expect(calls).toEqual(
			[first, blocked].map((w) => (w.position === 1 ? item.url : item.last_frame_url)),
		);
		const after = await members(f);
		expect(after).toMatchObject(
			[1, 2].map((position) => ({
				position,
				outcome: "captured",
				cutoff: now + 300_000,
				tries: 0,
				attempt: null,
				due: null,
				rank: null,
			})),
		);
		const store = originalStorage(f.db);
		expect(await store.pending()).toBeEmpty();
		const originals = await store.list(h.row.id);
		expect(originals).toHaveLength(2);
		for (const writer of [video, image]) {
			const { job, position, token } = writer;
			const original = originals[position - 1];
			const body = position === 1 ? clip : frame;
			const digest = createHash("sha256").update(body).digest("hex");
			expect(await fs.readFile(original.path)).toEqual(body);
			expect(original).toMatchObject({
				job_id: job.id,
				position,
				kind: position === 1 ? "video" : "image",
				writing_attempt: token,
				classification: "pending",
				candidate: 0,
				available: 1,
				digest,
				revision: deliveryRevision(job, token, position, digest),
			});
		}
		expect(JSON.stringify([after, originals])).not.toContain("cdn.example.net");
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test("a deferred frame keeps its redirect and retries from the primary at exactly 30 seconds", async () => {
	await using f = await openDelivery();
	const h = await completed(f, models[1]);
	const [slot, sibling] = h.pending;
	const writer = await h.take(slot);
	const video = await h.take(sibling);
	const hosts: string[] = [];
	const paths: string[] = [];
	const transport: Transport = {
		async resolve(host) {
			hosts.push(host);
			return resolve();
		},
		async request(url) {
			paths.push(url.pathname);
			if (url.pathname !== "/both") return Response.redirect(destination);
			return paths.length === 2 ? truncated() : new Response(frame);
		},
	};
	expect(await h.tracker.capture(writer, transport)).toBe("failed");
	const next = { ...slot, due: h.clock() + 30_000, tries: 1 };
	expect(await h.slots()).toEqual([next, sibling]);
	expect(await h.check(video)).toBeTrue();
	expect(await h.tracker.capture(video, transport)).toBe("failed");
	expect(hosts).toEqual(["cdn.example.net", "delivery.example.net", "cdn.example.net"]);
	expect((await members(f))[0]).toMatchObject({
		outcome: "failed",
		reason: "destination",
		due: null,
		rank: null,
		tries: 1,
	});
	h.controls.time = next.due - 1;
	expect(await h.reserve(next)).toBeUndefined();
	h.controls.time++;
	expect(h.tracker.ready(h.row, next, h.clock())).toBeTrue();
	const retry = await h.take(next);
	expect(retry.token).not.toBe(writer.token);
	expect(await h.tracker.capture(retry, transport)).toBe("saved");
	expect(paths).toEqual(["/frame", "/both", "/clip", "/frame", "/both"]);
	expect((await members(f))[1]).toMatchObject({ outcome: "captured", tries: 1, rank: null });
	expect(h.permits.size).toBe(0);
	expect(h.controls.posts).toBe(1);
	expect(h.controls.reads).toHaveLength(1);
});

test("a held clip still blocks a frame redirect to its primary before DNS", async () => {
	await using f = await openDelivery();
	const read = await setup(f);
	await read.claim();
	read.controls.time += 5000;
	await read.lookup(() =>
		Response.json({
			...read.task,
			result: { type: "video", data: [{ ...item, format: "mov" }] },
		}),
	);
	const h = await writers(f, read);
	const hosts: string[] = [];
	const result = await h.tracker.capture(await h.take(h.pending[0]), {
		async resolve(host) {
			hosts.push(host);
			return resolve();
		},
		request: async () => Response.redirect(`${item.url}#different`),
	});
	expect(result).toBe("failed");
	expect(hosts).toEqual(["cdn.example.net"]);
	expect(await members(f)).toMatchObject([
		{ outcome: "unsupported", tries: 0 },
		{ outcome: "failed", reason: "destination", tries: 1, due: null, rank: null },
	]);
});

test("failed unlink keeps only the interrupted frame charged until cleanup succeeds", async () => {
	await using f = await openDelivery();
	const h = await completed(f);
	const writer = await h.take(h.pending[0]);
	using _unlink = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
	const failure = await h.tracker
		.capture(writer, { resolve, request: truncated })
		.catch((error: unknown) => error);
	if (!(failure instanceof CaptureCleanupFailed)) throw Error("Expected interrupted cleanup");
	expect(await f.db.use(stagingWriters)).toEqual([{ attempt: writer.token, bytes }]);
	h.controls.time += 30_000;
	const [retry, sibling] = await h.slots();
	expect(await h.reserve(retry)).toBeUndefined();
	expect(await h.tracker.capture(await h.take(sibling), binary)).toBe("saved");
	await failure.retry();
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	const fresh = await h.take(retry);
	await failure.retry();
	expect(await h.tracker.capture(fresh, binary)).toBe("saved");
	expect(await privateFiles(f)).toHaveLength(2);
});

const damageKey = sql`UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'`;
const unlist = sql`UPDATE provider_inventory SET models='["seedance-2-mini"]'`;

test.each([
	["key", damageKey],
	["listing", unlist],
] as const)(
	"rechecks the original %s before and after redirect DNS and on commit",
	async (_, change) => {
		for (const when of ["before DNS", "during DNS", "commit"]) {
			await using f = await openDelivery();
			const h = await completed(f);
			const calls: string[] = [];
			const withdraw = () => f.db.use((db) => db.run(change));
			const result = await h.tracker.capture(await h.take(h.pending[0]), {
				async resolve(host) {
					calls.push(host);
					if (when === "during DNS" && host === "delivery.example.net") await withdraw();
					return resolve();
				},
				async request(url) {
					calls.push(url.pathname);
					if (url.pathname === "/frame") {
						if (when === "before DNS") await withdraw();
						return Response.redirect(destination);
					}
					if (when === "commit") await withdraw();
					return new Response(frame);
				},
			});
			const expected = ["cdn.example.net", "/frame"];
			if (when !== "before DNS") expected.push("delivery.example.net");
			if (when === "commit") expected.push("/both");
			expect(calls).toEqual(expected);
			expect(result).toBe("fenced");
			expect(await privateFiles(f)).toBeEmpty();
			expect(await h.slots()).toEqual(h.pending);
			expect(h.permits.size).toBe(0);
		}
	},
);

test.each(["abort", "closed", "disabled", "rollback", "paused", "expired", "aged listing"])(
	"publication after the final request with %s",
	async (mode) => {
		await using f = await openDelivery();
		const h = await completed(f);
		const shutdown = new AbortController();
		const writer = await h.take(h.pending[0]);
		if (mode === "aged listing")
			await f.db.use((db) =>
				db.run(sql`UPDATE provider_inventory SET checked_at=${h.clock() - inventoryFreshMs + 1}`),
			);
		let calls = 0;
		const result = await h.tracker.capture(
			writer,
			{
				resolve,
				async request() {
					calls++;
					if (mode === "abort") shutdown.abort();
					if (mode === "closed") h.tracker.clear();
					if (mode === "disabled") h.controls.enabled = false;
					if (mode === "rollback") h.controls.time--;
					if (mode === "paused")
						await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason='authorization'`));
					if (mode === "expired") h.controls.time = now + 300_000;
					if (mode === "aged listing") h.controls.time++;
					return new Response(frame);
				},
			},
			shutdown.signal,
		);
		expect(calls).toBe(1);
		const saved = mode === "expired" || mode === "aged listing";
		expect(result).toBe(saved ? "saved" : "fenced");
		expect((await members(f))[1]).toMatchObject({
			outcome: saved ? "captured" : "pending",
			attempt: null,
			tries: 0,
			bytes: saved ? null : 0,
		});
		expect(await privateFiles(f)).toHaveLength(saved ? 1 : 0);
	},
);

const afterInsert = (change: ReturnType<typeof sql>) =>
	sql`CREATE TRIGGER change_original AFTER INSERT ON gallery_original BEGIN ${change}; END`;

test.each([
	[
		"ignored charge deletion",
		sql`CREATE TRIGGER skip_change BEFORE DELETE ON gallery_staging BEGIN SELECT RAISE(IGNORE); END`,
	],
	["unreadable key", afterInsert(damageKey)],
	["incorrect size", afterInsert(sql`UPDATE gallery_original SET size=size-1`)],
	["incorrect file identity", afterInsert(sql`UPDATE gallery_original SET file_identity='1/1/1'`)],
] as const)("an %s rolls back the frame and removes its file", async (mode, trigger) => {
	await using f = await openDelivery();
	const h = await completed(f, models[1]);
	const before = await members(f);
	const writer = await h.take(h.pending[0]);
	await f.db.use((db) => db.run(trigger));
	const result = h.tracker.capture(writer, binary);
	if (mode === "ignored charge deletion")
		await expect(result).rejects.toThrow("Pair capture did not commit");
	else expect(await result).toBe("fenced");
	expect(await members(f)).toEqual(before);
	expect(await originalStorage(f.db).list(h.row.id)).toBeEmpty();
	expect(await privateFiles(f)).toBeEmpty();
	expect(h.permits.size).toBe(0);
	expect(h.tracker.ready(h.row, writer, h.clock())).toBeFalse();
});

test("an uncommitted deferral cannot renew the frame primary", async () => {
	await using f = await openDelivery();
	const h = await completed(f);
	const slot = h.pending[0];
	const writer = await h.take(slot);
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER skip_change BEFORE UPDATE OF tries ON gallery_pair_member
			BEGIN SELECT RAISE(IGNORE); END`),
	);
	await expect(h.tracker.capture(writer, { resolve, request: truncated })).rejects.toThrow(
		"Pair attempt was not settled",
	);
	expect(h.permits.size).toBe(0);
	expect(await h.slots()).toEqual(h.pending);
	expect(await privateFiles(f)).toBeEmpty();
	expect(h.tracker.ready(h.row, slot, h.clock())).toBeFalse();
	h.controls.time += 30_000;
	expect(h.tracker.ready(h.row, { ...slot, due: h.clock(), tries: 1 }, h.clock())).toBeFalse();
});
