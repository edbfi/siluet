import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { h264Aac } from "../../../../tests/fixtures/video/mp4-boxes";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import {
	complete,
	fallback,
	fixture,
	models,
	primary,
	receipt,
	sent,
} from "../services/jobs/seedance-extension.fixture";
import { blockWanRedirects, resultLinkStore, watchWanDisclosures } from "./job-result-links";
import { providerStore } from "./provider-store";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const rotated = "https://93.184.216.34/rotated.mp4";
const hop = "https://93.184.216.34/hop";
const echo = "http://UPLOADS.example.net.:8080/other?rotated";

async function record(f: Fixture, url: string, alternate: string, expiresAt?: number) {
	const job = await f.job();
	if (!job) throw Error("Missing extension");
	await f.installation.use((db) =>
		db.transaction((tx) =>
			resultLinkStore(f.installation, () => sent + 30000).record(tx, {
				job,
				origin: toapisOrigin,
				observedAt: sent + 30000,
				firstCompletion: false,
				expiresAt,
				links: [
					{ position: 1, role: "primary", url },
					{ position: 1, role: "alternate", url: alternate },
				],
			}),
		),
	);
}

const metadata = (f: Fixture) =>
	f.installation.use(async (db) =>
		(await resultLinkStore(f.installation, () => sent + 30000).metadata(db, [f.id])).get(f.id),
	);

test("direct extension link writes reject an echoed item before expiry or history changes", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	const window = () => f.installation.use((db) => db.get(sql`SELECT * FROM job_result_window`));
	const initial = await window();
	await record(f, receipt, rotated, sent + 15001);
	expect(await window()).toEqual(initial);
	expect((await f.link("alternate"))?.url).toBe(fallback);
	await record(f, rotated, receipt);
	expect(await f.link("primary")).toMatchObject({ url: rotated, watch: true });
	expect((await f.link("alternate"))?.url).toBe(fallback);
	await f.run(sql`UPDATE draft_member SET handoff_at=NULL`);
	await record(f, primary, rotated);
	expect(await f.link("primary")).toBeNull();
	expect(await metadata(f)).toEqual([]);
	await f.run(sql`UPDATE draft_member SET handoff_at=${sent}`);
	await providerStore(f.installation).remove("toapis");
	await f.restart();
	await record(f, primary, rotated);
	expect(await f.link("primary")).toMatchObject({ url: rotated, watch: true });
	await f.run(sql`UPDATE image_review_key SET secret=lower(hex(randomblob(32)))`);
	expect(await f.link("alternate")).toBeNull();
	expect(await metadata(f)).toEqual([]);
});

test("a hostless redirect refuses Save without disqualifying the extension links", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	f.media(() => Response.redirect("data:,invalid"));
	await f.start();
	expect(f.transfers).toEqual([primary]);
	expect(f.resolved).toEqual([]);
	expect((await f.link("alternate"))?.url).toBe(fallback);
	await f.restart();
	await record(f, rotated, fallback);
	expect((await f.link("primary"))?.url).toBe(rotated);
});

test.each(["primary", "alternate"] as const)(
	"an extension %s redirect revokes open links before receipt DNS and survives Refresh",
	async (role) => {
		await using f = await fixture(models[role === "primary" ? 0 : 1]);
		await f.refresh();
		expect(await f.link(role)).toMatchObject({ watch: true });
		let closed = false;
		const stop = watchWanDisclosures(
			f.installation,
			f.id,
			() => {
				closed = true;
			},
			{ position: 1, role },
		);
		f.media((url) => {
			if (role === "alternate" && url.href === primary) return new Response(null, { status: 404 });
			return Response.redirect(url.href === hop ? echo : hop);
		});
		await f.start();
		stop();
		expect(closed).toBeTrue();
		expect(f.resolved).toEqual([]);
		expect(f.transfers).toEqual(role === "primary" ? [primary, hop] : [primary, fallback, hop]);
		expect(await f.link("alternate")).toBeNull();
		expect((await f.link("primary"))?.url).toBe(role === "primary" ? undefined : primary);
		await f.restart();
		f.status({
			...f.task,
			...complete,
			result: {
				type: "video",
				data: [{ url: primary, fallback_url: role === "primary" ? rotated : `${hop}#again` }],
			},
		});
		await f.refreshDuringSave("status");
		await f.restart();
		expect(await f.link("alternate")).toBeNull();
		expect((await f.link("primary"))?.url).toBe(role === "primary" ? undefined : primary);
		if (role === "alternate") {
			await record(f, primary, rotated);
			expect((await f.link("alternate"))?.url).toBe(rotated);
		}
	},
);

test.each(["history", "capacity", "cutoff", "all writes"])(
	"extension link exclusions survive failed %s and restart",
	async (failure) => {
		await using f = await fixture(models[0]);
		await f.refresh();
		const job = await f.job();
		if (!job) throw Error("Missing extension");
		if (failure === "cutoff" || failure === "all writes") {
			await f.run(
				sql`CREATE TRIGGER full BEFORE UPDATE ON job_result_window BEGIN SELECT RAISE(IGNORE); END`,
			);
			await f.run(
				sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_cutoff BEGIN SELECT RAISE(IGNORE); END`,
			);
			if (failure === "all writes")
				await f.run(
					sql`CREATE TRIGGER closed BEFORE UPDATE OF link_expires_at ON image_job BEGIN SELECT RAISE(IGNORE); END`,
				);
		}
		const chain =
			failure === "capacity" ? Array.from({ length: 33 }, (_, i) => `${hop}${i}`) : [fallback];
		const pending = blockWanRedirects(f.installation, job, chain, "alternate");
		if (failure === "all writes") {
			await expect(pending).rejects.toThrow();
			expect(await f.link("primary")).toBeNull();
			await f.run(sql`DROP TRIGGER closed`);
			await resultLinkStore(f.installation, () => sent + 30000).drainWanExclusions();
		} else await pending;
		if (failure === "history") await f.run(sql`UPDATE job_result_window SET history='[]'`);
		if (failure === "cutoff" || failure === "all writes") {
			await f.run(sql`DROP TRIGGER full`);
			await f.run(sql`DROP TRIGGER blocked`);
			expect(await metadata(f)).toMatchObject([
				{ state: "expired", kind: "retention", deadline: 0 },
			]);
		}
		await f.restart();
		await record(f, primary, rotated);
		expect(await f.link("primary")).toBeNull();
		expect(await f.link("alternate")).toBeNull();
	},
);

test("Save rebuilds the receipt check even if a cached handoff accepts an echo", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	Object.assign(f.deliveries[0], { url: receipt, distinctOutput: () => true });
	await f.start();
	expect(f.resolved).toEqual([]);
	expect(f.transfers).toEqual([]);
	expect((await f.link("primary"))?.url).toBe(primary);
});

const file = () => new Response(new Uint8Array(h264Aac()));
/** Every try of the pending Save, then what the owner could still do. */
async function finishSave(f: Awaited<ReturnType<typeof fixture>>) {
	for (let i = 0; i < 4; i++) {
		for (let step = 0; step < 5; step++) f.advance();
		await f.refresh();
		await f.start();
	}
	const job = await f.job();
	return [job?.save_hold, job?.save_outcome && JSON.parse(job.save_outcome).reason];
}

test("an extension whose primary led to its upload saves nothing more", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	f.media(() => Response.redirect(echo));
	await f.start();
	expect(await finishSave(f)).toEqual(["unsupported", "excluded-link"]);
	f.media(file);
	await f.restart();
	await f.refresh();
	expect(await f.retry()).toBe(false);
	expect(f.transfers).toEqual([primary]);
	expect(await f.bytes()).toBeUndefined();
});

test("an extension backup that led to its upload stays closed to Retry download", async () => {
	await using f = await fixture(models[1]);
	await f.refresh();
	f.media((url) =>
		url.href === primary ? new Response(null, { status: 404 }) : Response.redirect(echo),
	);
	await f.start();
	expect(await finishSave(f)).toEqual(["failed", "excluded-link"]);
	expect(f.transfers.filter((url) => url === fallback)).toHaveLength(1);

	// The provider now offers that address as the result, and it serves a file.
	await f.restart();
	f.status({ ...f.task, ...complete, result: { type: "video", data: [{ url: fallback }] } });
	f.media(file);
	f.transfers.length = 0;
	f.advance();
	expect(await f.retry()).toBe(true);
	expect(await finishSave(f)).toEqual(["failed", "excluded-link"]);
	expect(f.transfers).toEqual([]);
	expect(await f.bytes()).toBeUndefined();

	// A distinct link still saves.
	f.status({ ...f.task, ...complete, result: { type: "video", data: [{ url: rotated }] } });
	expect(await f.retry()).toBe(true);
	await finishSave(f);
	expect(f.transfers).toEqual([rotated]);
	expect(await f.bytes()).toBeDefined();
});

test.each([true, false])(
	"cleanup keeps an extension closed only if it held an exclusion (%s)",
	async (excluded) => {
		await using f = await fixture(models[0]);
		const until = (ms: number, url: string, alternate?: string) =>
			f.status({
				...f.task,
				...complete,
				expires_at: Math.floor((sent + ms) / 1000),
				result: { type: "video", data: [{ url, ...(alternate && { fallback_url: alternate }) }] },
			});
		until(600_000, primary, fallback);
		await f.refresh();
		f.media((url) =>
			excluded && url.href === fallback
				? Response.redirect(echo)
				: new Response(null, { status: 404 }),
		);
		await f.start();
		expect(await finishSave(f)).toEqual(["failed", excluded ? "excluded-link" : null]);
		for (let i = 0; i < 40; i++) f.advance();
		await resultLinkStore(f.installation, () => sent + 900_000).sweep();
		const windows = await f.installation.use((db) =>
			db.all(sql`SELECT job_id FROM job_result_window`),
		);
		expect(windows).toEqual([]);

		await f.restart();
		until(36_000_000, excluded ? fallback : rotated);
		f.media(file);
		f.transfers.length = 0;
		await f.refresh();
		f.advance();
		expect(await f.retry()).toBe(true);
		const [hold, reason] = await finishSave(f);
		expect(f.transfers).toEqual(excluded ? [] : [rotated]);
		expect([hold, reason]).toEqual(excluded ? ["unsupported", "unverified-link"] : [null, null]);
		expect(!!(await f.bytes())).toBe(!excluded);
	},
);
