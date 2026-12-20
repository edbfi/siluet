import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { setup } from "../jobs/pair-handoff.fixture";
import { pairFiles } from "../queue/happywan-pair.fixture";
import type { Transport } from "./download";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { deliveryRevision, originalStorage } from "./original-storage";

const images = Buffer.from([255, 216, 0, 1, 255, 217]);
const clip = Buffer.from([0, 0, 0, 8, 102, 116, 121, 112]);
const transport: Transport = {
	resolve: async () => "93.184.216.34",
	request: async (url) => new Response(url.pathname === "/clip" ? clip : images),
};
const members = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT m.position,m.outcome,m.attempt,m.tries,m.due,m.revision,s.bytes,s.position AS rank FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND s.media_position=m.position ORDER BY m.position`,
		),
	);

test.each([1, 2] as const)("position %d can commit while the sibling streams", async (first) => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const frame = await h.claim(2);
	const video = await h.claim(1);
	const [a, b] = first === 1 ? [video, frame] : [frame, video];
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const before = await members(f);
	const pending = h.jobs.capturePair?.(b, {
		...transport,
		request: async (url, init) => {
			started.resolve();
			await finish.promise;
			return transport.request(url, init);
		},
	});
	expect(pending).toBeDefined();
	await started.promise;
	try {
		expect(await h.jobs.capturePair?.(b, transport)).toBe("fenced");
		expect(await h.jobs.capturePair?.(a, transport)).toBe("saved");
		expect((await members(f))[b.position - 1]).toEqual(before[b.position - 1]);
	} finally {
		finish.resolve();
	}
	expect(await pending).toBe("saved");
	expect(await members(f)).toMatchObject(
		[1, 2].map((position) => ({
			position,
			outcome: "captured",
			attempt: null,
			tries: 0,
			due: null,
			revision: null,
			rank: null,
		})),
	);
	const store = originalStorage(f.db);
	expect(await store.pending()).toBeEmpty();
	const originals = await store.list(h.id);
	expect(originals).toHaveLength(2);
	for (const [i, claim] of [video, frame].entries()) {
		const row = originals[i];
		const bytes = i ? images : clip;
		const digest = createHash("sha256").update(bytes).digest("hex");
		expect(await readFile(row.path)).toEqual(bytes);
		expect(row).toMatchObject({
			position: i + 1,
			kind: i ? "image" : "video",
			writing_attempt: claim.token,
			classification: "pending",
			digest,
			revision: deliveryRevision(claim.job, claim.token, i + 1, digest),
		});
	}
	await providerStore(f.db).remove("toapis");
	h.controls.time = h.controls.expiry;
	expect(await h.reopen()).toBe(0);
	expect(await originalStorage(f.db).pendingPairs(() => true)).toHaveLength(2);
	await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test.each(["present", "missing"] as const)(
	"recovery with one %s captured frame only retrieves the pending clip",
	async (state) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		expect(await h.jobs.capturePair?.(await h.claim(2), transport)).toBe("saved");
		const [row] = await originalStorage(f.db).list(h.id);
		if (state === "missing") await rm(row.path);
		await h.reopen();
		expect((await members(f))[1]).toMatchObject({
			outcome: state === "missing" ? "unavailable" : "captured",
			due: null,
			tries: 0,
		});
		const [after] = await originalStorage(f.db).list(h.id);
		expect(after).toMatchObject({ revision: row.revision, available: state === "missing" ? 0 : 1 });
		await h.jobs.recoverPair?.(h.id);
		expect(h.controls.reads).toBe(2);
		expect(await h.jobs.capturePair?.(await h.claim(1), transport)).toBe("saved");
		await expect(h.claim(2)).rejects.toThrow("missing claim");
		await h.jobs.close();
	},
);

test.each(["held", "captured", "converged", "distinct query"] as const)(
	"redirect reservation respects a %s sibling",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		if (mode === "held") h.controls.item = { ...pairFiles, format: "mov" };
		await h.refresh();
		const frame = await h.claim(2);
		const calls: string[] = [];
		const address = "https://delivery.example.net/both?signature=1";
		const redirects: Transport = {
			resolve: async (host) => {
				calls.push(host);
				return "93.184.216.34";
			},
			request: async (url) => {
				if (url.pathname === "/both") return new Response(clip);
				if (mode === "held") return Response.redirect(`${pairFiles.url.split("#")[0]}#other`);
				if (mode === "captured") return Response.redirect(pairFiles.last_frame_url);
				return Response.redirect(
					mode === "distinct query" && url.pathname === "/clip" ? `${address}2` : address,
				);
			},
		};
		if (mode === "held") {
			expect(await h.jobs.capturePair?.(frame, redirects)).toBe("failed");
			expect((await members(f))[0]).toMatchObject({ outcome: "unsupported" });
		} else {
			expect(await h.jobs.capturePair?.(frame, mode === "captured" ? transport : redirects)).toBe(
				"saved",
			);
			expect(await h.jobs.capturePair?.(await h.claim(1), redirects)).toBe(
				mode === "distinct query" ? "saved" : "failed",
			);
			expect((await members(f))[1]).toMatchObject({ outcome: "captured" });
		}
		if (mode !== "distinct query") {
			expect(calls).toEqual(
				mode === "converged"
					? ["cdn.example.net", "delivery.example.net", "cdn.example.net"]
					: ["cdn.example.net"],
			);
			expect((await members(f))[mode === "held" ? 1 : 0]).toMatchObject({
				due: null,
				rank: null,
				outcome: "failed",
			});
		}
		expect(h.controls.reads).toBe(1);
		await h.jobs.close();
	},
);

test.each([
	"expiry in DNS",
	"withdrawn key in DNS",
	"expired redirect",
	"pause",
	"unlisted",
	"removed key",
	"rollback",
	"rollback after Refresh",
	"invalid deadline",
	"withdrawn in commit",
	"changed rank",
	"changed tries",
	"changed due",
	"aged listing",
] as const)("capture authority at %s", async (mode) => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const frame = await h.claim(2);
	const { controls } = h;
	let requests = 0;
	const result = await h.jobs.capturePair?.(frame, {
		async resolve() {
			if (mode === "expiry in DNS") controls.time = controls.expiry;
			if (mode === "withdrawn key in DNS") await providerStore(f.db).remove("toapis");
			return "93.184.216.34";
		},
		async request() {
			requests++;
			switch (mode) {
				case "changed rank":
					await f.db.use((db) =>
						db.run(sql`UPDATE gallery_staging SET position=100 WHERE media_position=2`),
					);
					break;
				case "changed tries":
					await f.db.use((db) =>
						db.run(
							sql`UPDATE gallery_pair_member SET tries=1,due=due+30000,claimed_at=claimed_at+30000 WHERE position=2`,
						),
					);
					controls.time += 30000;
					break;
				case "changed due":
					await f.db.use((db) =>
						db.run(sql`UPDATE gallery_pair_member SET due=due-1 WHERE position=2`),
					);
					break;
				case "expired redirect":
					controls.time = controls.expiry;
					return Response.redirect("https://cdn.example.net/other");
				case "pause":
					await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason='authorization'`));
					break;
				case "removed key":
					await providerStore(f.db).remove("toapis");
					break;
				case "rollback":
					controls.time--;
					break;
				case "rollback after Refresh":
					await h.refresh();
					controls.time--;
					break;
				case "invalid deadline":
					await f.db.use((db) =>
						db.run(sql`UPDATE image_job SET expires_at=${controls.time + 0.5}`),
					);
					break;
				case "withdrawn in commit":
					controls.afterRead = (value) => {
						if (
							value &&
							typeof value === "object" &&
							"revision" in value &&
							Object.keys(value).length === 1
						)
							controls.enabled = false;
					};
					break;
				case "unlisted":
				case "aged listing":
					if (mode === "unlisted")
						await f.db.use((db) => db.run(sql`UPDATE provider_inventory SET models='[]'`));
					controls.time += 86_400_000;
					break;
			}
			return new Response(images);
		},
	});
	expect(requests).toBe(mode.endsWith("DNS") ? 0 : 1);
	const saved = mode === "aged listing";
	expect(result).toBe(saved ? "saved" : "fenced");
	expect((await members(f))[1]).toMatchObject({
		attempt: mode.startsWith("changed") ? frame.token : null,
		tries: mode === "changed tries" ? 1 : 0,
		outcome: saved ? "captured" : "pending",
	});
	expect(
		(await readdir(f.db.directory)).filter((name) => /^(capture-|original-)/.test(name)),
	).toHaveLength(saved ? 1 : 0);
	await h.jobs.close();
});

test.each(["gallery_original", "gallery_pair_member", "gallery_staging"] as const)(
	"an ignored %s write rolls back capture and retires only its private file",
	async (table) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		const frame = await h.claim(2);
		const before = (await members(f))[0];
		const change =
			table === "gallery_original"
				? "INSERT"
				: table === "gallery_pair_member"
					? "UPDATE OF outcome"
					: "DELETE";
		await f.db.use((db) =>
			db.run(
				sql.raw(
					`CREATE TRIGGER skip_change BEFORE ${change} ON ${table} BEGIN SELECT RAISE(IGNORE); END`,
				),
			),
		);
		await expect(h.jobs.capturePair?.(frame, transport)).rejects.toThrow(
			"Pair capture did not commit",
		);
		expect((await members(f))[0]).toEqual(before);
		expect((await members(f))[1]).toMatchObject({
			attempt: null,
			outcome: "pending",
			tries: 0,
			bytes: 0,
		});
		expect(await originalStorage(f.db).list(h.id)).toBeEmpty();
		expect(
			(await readdir(f.db.directory)).filter((name) => /^(capture-|original-)/.test(name)),
		).toBeEmpty();
		await h.jobs.close();
	},
);

test.each([
	["wrong role", sql`UPDATE gallery_original SET kind='image'`],
	["crossed revision", sql`UPDATE gallery_original SET revision=${"c".repeat(32)}`],
	["candidate", sql`UPDATE gallery_original SET candidate=1`],
	["availability mismatch", sql`UPDATE gallery_original SET available=0`],
	["missing row", sql`DELETE FROM gallery_original`],
] as const)("a captured clip with %s closes both handoffs", async (_, change) => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	expect(await h.jobs.capturePair?.(await h.claim(1, (slot) => slot === 1), transport)).toBe(
		"saved",
	);
	await f.db.use((db) => db.run(change));
	await h.reopen();
	await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(1);
	expect(await originalStorage(f.db).pendingPairs(() => true)).toBeEmpty();
	await expect(h.claim(2)).rejects.toThrow("missing claim");
	await h.jobs.close();
});

test("recovery discards a pending clip handoff if its captured sibling disappears during the read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	expect(await h.jobs.capturePair?.(await h.claim(2), transport)).toBe("saved");
	const [row] = await originalStorage(f.db).list(h.id);
	await h.reopen();
	h.controls.beforeReply = async () => {
		await rm(row.path);
		expect(await originalStorage(f.db).pendingPairs(() => true)).toBeEmpty();
	};
	await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(2);
	expect((await members(f))[1]).toMatchObject({ outcome: "unavailable" });
	expect(await h.jobs.capturePair?.(await h.claim(1), transport)).toBe("fenced");
	expect(await originalStorage(f.db).list(h.id)).toHaveLength(1);
	await h.jobs.close();
});

test("an ignored unavailability write rolls back the original change", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	expect(await h.jobs.capturePair?.(await h.claim(2), transport)).toBe("saved");
	const store = originalStorage(f.db);
	const [row] = await store.list(h.id);
	await rm(row.path);
	await f.db.use((db) =>
		db.run(
			sql`CREATE TRIGGER skip_change BEFORE UPDATE OF outcome ON gallery_pair_member BEGIN SELECT RAISE(IGNORE); END`,
		),
	);
	await expect(store.pendingPairs(() => true)).rejects.toThrow(
		"Pair availability was not recorded",
	);
	expect((await store.list(h.id))[0]).toMatchObject({ available: 1 });
	expect((await members(f))[1]).toMatchObject({ outcome: "captured" });
	await h.jobs.close();
});

test("reopening during capture cancels the writer without spending a try", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const frame = await h.claim(2);
	const video = await h.claim(1);
	const started = Promise.withResolvers<void>();
	const blocked = Promise.withResolvers<Response>();
	const pending = h.jobs.capturePair?.(frame, {
		...transport,
		request: async (_, { signal }) => {
			signal?.addEventListener("abort", () => blocked.reject(Error("cancelled")), { once: true });
			started.resolve();
			return blocked.promise;
		},
	});
	await started.promise;
	const reopening = h.reopen();
	const late = h.jobs.capturePair?.(video, transport);
	expect(await reopening).toBe(0);
	expect(await Promise.all([pending, late])).toEqual(["fenced", "fenced"]);
	expect((await members(f))[1]).toMatchObject({ attempt: null, tries: 0, bytes: 0 });
	await h.jobs.close();
});
