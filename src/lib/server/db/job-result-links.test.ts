import { expect, spyOn, test } from "bun:test";
import { chmod, cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { legacyToapisOrigin, toapisOrigin } from "../../shared/providers/toapis-origin";
import { createResultExpiry } from "../services/jobs/result-expiry";
import { createResultLinkDisclosure } from "../services/jobs/result-link-disclosure";
import { createOwnerAccess } from "../services/owner/access";
import { createBearers } from "../services/owner/bearers";
import { toapisVideoJobContract, videoJobContract } from "../services/queue/contract";
import { poyoBinding, videoInputGuard } from "../services/queue/contracts/poyo-input";
import { wanBinding } from "../services/queue/contracts/wan-input";
import type { ImageJob } from "./image-job-store";
import { openInstallation } from "./installation";
import {
	blockWanRedirects,
	type ResultLink,
	type ResultObservation,
	resultLinkStore,
	watchWanDisclosures,
} from "./job-result-links";
import { blockExclusionWrites } from "./job-result-links.fixture";
import * as proofs from "./owner-proofs";
import { providerKeyFilename } from "./provider-key";
import { providerStore } from "./provider-store";
import { reviewSignerIn } from "./review-signature";

const day = 86_400_000;
const submitted = 1_800_000_000_000;
const observed = submitted + 6000;
const primary = { position: 1, role: "primary" } as const;
const url = "https://media.example.com/file?sig=QUERY_MARKER%2f+ab#FRAGMENT_MARKER";
const link = { ...primary, url };

async function fixture(provider: "poyo" | "toapis" = "poyo") {
	const directory = await createOwnerDirectory();
	const key = join(directory, providerKeyFilename);
	let installation = await openInstallation(directory);
	let time = observed;
	const store = (clock = () => time) => resultLinkStore(installation, clock);
	await providerStore(installation).save(provider, "fixture", submitted, true, 0);
	const origin = provider === "poyo" ? "https://api.poyo.ai" : toapisOrigin;
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,created_at,submission_recorded_at,task_id,save_due)
		VALUES ('a','binding',${provider},1,'{}','waiting','model',${submitted - 1000},${submitted},'task-a',NULL),
		('b','binding',${provider},1,'{}','waiting','model',${submitted - 1000},${submitted},'task-b',NULL)`),
	);
	return {
		directory,
		key,
		get installation() {
			return installation;
		},
		at(now: number) {
			time = now;
		},
		async restart() {
			await installation.close();
			installation = await openInstallation(directory);
		},
		async [Symbol.asyncDispose]() {
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		},
		async record(
			links: readonly ResultLink[] = [link],
			id = "a",
			observedAt = time,
			gaps?: ResultObservation["gaps"],
			clock?: () => number,
		) {
			await installation.use((db) =>
				db.transaction(
					async (tx) => {
						const previous = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
						const job =
							await tx.get<ImageJob>(sql`UPDATE image_job SET state='completed',completion_seen=1,
					save_due=COALESCE(save_due,${time}),billing='{}' WHERE id=${id} RETURNING *`);
						if (!job || !previous) throw new Error("Missing fixture");
						await store(clock).record(tx, {
							job,
							origin,
							gaps,
							links,
							observedAt,
							firstCompletion: !previous.completion_seen,
						});
					},
					{ behavior: "immediate" },
				),
			);
		},
		metadata: (id = "a") =>
			installation.use(async (db) => (await store().metadata(db, [id])).get(id) ?? []),
		disclose: (position = 1, role: ResultLink["role"] = "primary", id = "a") =>
			installation.use((db) =>
				db.transaction((tx) => store().disclose(tx, id, { position, role }), {
					behavior: "immediate",
				}),
			),
		sweep: () => store().sweep(),
	};
}

const wanId = "1f0c4e6a-4a2d-6d10-8012-f393fe129a12";

test.each(["wan2.6", "other"])(
	"Wan audio delivery cannot be inferred from a missing binding and contract (%s)",
	async (model) => {
		await using f = await fixture("toapis");
		await f.installation.use((db) =>
			db.run(sql`UPDATE image_job SET id=${wanId},model=${model},operation='text-to-video',
			binding=${"b".repeat(64)} WHERE id='a'`),
		);
		await f.record([link], wanId);
		expect((await f.metadata(wanId)).some((row) => row.state === "available")).toBe(false);
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
	},
);

const audio = "http://audio.example.net/voice.wav?key=private#verse";
const alternate = {
	...link,
	role: "alternate",
	url: url.replace("QUERY_MARKER", "other"),
} as const;

const operationKey = {
	provider: "toapis",
	model: "wan2.6",
	operation: "text-to-video",
	route: "POST /v1/videos/generations",
} as const;

async function wanJob(f: Awaited<ReturnType<typeof fixture>>) {
	const contract = JSON.stringify({
		operationKey,
		rowDigest: "d".repeat(64),
		wanInputs: { v: 1, audio: true },
	});
	await f.installation.use(async (db) => {
		const binding = wanBinding(
			await reviewSignerIn(db),
			wanId,
			contract,
			"b".repeat(64),
			undefined,
			audio,
		);
		await db.run(sql`UPDATE image_job SET id=${wanId},model='wan2.6',operation='text-to-video',
			contract=${contract},binding=${binding} WHERE id='a'`);
	});
	await f.record([link, alternate], wanId);
	const job = await f.installation.use((db) =>
		db.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${wanId}`),
	);
	if (!job) throw Error("Missing Wan fixture");
	return job;
}

test("Wan blocks every known redirect to an input across fragments, roles, Refresh and restart", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	const initial = await f.disclose(1, "primary", wanId);
	expect(initial).toMatchObject({ url, watch: true });
	expect((await f.metadata(wanId)).some((row) => "watch" in row)).toBe(false);
	const secondary = await f.disclose(1, "alternate", wanId);
	expect(secondary?.url).toBe(alternate.url);
	const intermediate = "https://cdn.example.net/next?sig=second";
	await blockWanRedirects(f.installation, { ...job, task_id: "stale" }, [url]);
	expect(await f.disclose(1, "primary", wanId)).toEqual(initial);
	await blockWanRedirects(f.installation, job, [url.replace("#FRAGMENT_MARKER", ""), intermediate]);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	expect(await f.disclose(1, "alternate", wanId)).toEqual(secondary);
	const metadata = await f.metadata(wanId);
	expect(metadata.find((entry) => entry.role === "primary")).toEqual({
		...primary,
		state: "unavailable",
		deadline: submitted + 30 * day,
		kind: "retention",
	});
	const window = await f.installation.use((db) => db.get(sql`SELECT * FROM job_result_window`));
	expect(JSON.stringify(window)).not.toMatch(/QUERY_MARKER|second|example\./);
	await f.restart();
	await f.record(
		[
			{ ...link, url: `${intermediate}#later` },
			{ ...alternate, url: `${url}changed` },
		],
		wanId,
	);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	expect(await f.disclose(1, "alternate", wanId)).toEqual(secondary);
	await f.record([{ ...link, url: alternate.url }], wanId);
	expect((await f.disclose(1, "primary", wanId))?.url).toBe(alternate.url);
	f.at(submitted + 30 * day);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	await f.sweep();
	expect(await f.installation.use((db) => db.all(sql`SELECT * FROM job_result_window`))).toEqual(
		[],
	);
});

test("Wan closes only active watchers for that installation and job, before storage", async () => {
	await using f = await fixture("toapis");
	await using other = await fixture("toapis");
	const job = await wanJob(f);
	const closed: string[] = [];
	const detached = watchWanDisclosures(f.installation, wanId, () => closed.push("detached"));
	detached();
	const another = watchWanDisclosures(other.installation, wanId, () =>
		closed.push("other installation"),
	);
	const sibling = watchWanDisclosures(f.installation, "b", () => closed.push("other job"));
	const broken = watchWanDisclosures(f.installation, wanId, () => {
		throw Error("disconnected");
	});
	const leave = watchWanDisclosures({ ...f.installation }, wanId, () => {
		closed.push("first");
		leave();
	});
	const stop = watchWanDisclosures(f.installation, wanId, () => closed.push("second"));
	const pending = blockWanRedirects(f.installation, job, [url]);
	expect(closed).toEqual(["first", "second"]);
	await pending;
	stop();
	broken();
	leave();
	await blockWanRedirects(f.installation, job, [url]);
	expect(closed).toEqual(["first", "second"]);
	another();
	sibling();
});

test("Wan blocks disclosure already queued ahead of redirect storage", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	const queued = f.disclose(1, "primary", wanId);
	const metadata = f.metadata(wanId);
	const first = blockWanRedirects({ ...f.installation }, job, [url]);
	const between = f.disclose(1, "alternate", wanId);
	const second = blockWanRedirects(f.installation, job, ["https://example.net/hop"]);
	await Promise.all([first, second]);
	expect(await queued).toBeNull();
	expect((await metadata).some((item) => item.state === "available" || item.revision)).toBe(false);
	expect(await between).toBeNull();
	expect((await f.disclose(1, "alternate", wanId))?.url).toBe(alternate.url);
});

async function startExpiry(f: Awaited<ReturnType<typeof fixture>>, now = () => observed) {
	const timers = new Map<number, () => Promise<void>>();
	const expiry = createResultExpiry(f.installation, now, (run, delay) => {
		const at = now() + delay;
		timers.set(at, run);
		return () => timers.delete(at);
	});
	await expiry.start();
	expect([...timers.keys()]).toEqual([submitted + 30 * day]);
	return { timers, expiry };
}

test.each(["job_result_cutoff", "image_job"])(
	"Save wakes expiry for a Wan redirect cutoff committed to %s",
	async (table) => {
		await using f = await fixture("toapis");
		const job = await wanJob(f);
		const { timers, expiry } = await startExpiry(f);
		if (table === "image_job")
			await f.installation.use((db) =>
				db.run(sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_cutoff
					BEGIN SELECT RAISE(ABORT,'disk full'); END`),
			);
		const key = await readFile(f.key);
		await rm(f.key);
		await blockWanRedirects({ ...f.installation }, job, [url]);
		await writeFile(f.key, key, { mode: 0o600 });
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect((await f.metadata(wanId))[0]).toMatchObject({ state: "expired", kind: "retention" });
		expect([...timers.keys()]).toEqual([observed]);
		await timers.get(observed)?.();
		expect([...timers.keys()]).toEqual([submitted + 30 * day]);
		expect(
			await f.installation.use((db) =>
				db.get(sql`SELECT count(ciphertext) AS live FROM job_result_link WHERE job_id=${wanId}`),
			),
		).toEqual({ live: 0 });
		await expiry.close();
	},
);

test.each(["timer", "shutdown"])(
	"Wan exclusion survives restart when storage recovers before the expiry %s",
	async (recovery) => {
		await using f = await fixture("toapis");
		const job = await wanJob(f);
		let now = observed;
		const { timers, expiry } = await startExpiry(f, () => now);
		const recover = await blockExclusionWrites(f);
		await expect(blockWanRedirects({ ...f.installation }, job, [url])).rejects.toThrow();
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		if (recovery === "timer") {
			// A later failure must not postpone the first retry.
			now += 1000;
			await expect(blockWanRedirects(f.installation, job, [alternate.url])).rejects.toThrow();
			// Storage stays full through one retry. A second failure must back off too.
			for (const attempt of [1, 2]) {
				if (attempt === 2) await recover();
				now = observed + attempt * 30_000;
				f.at(now);
				expect([...timers.keys()]).toEqual([now]);
				const fire = timers.get(now);
				if (!fire) throw Error("Missing exclusion retry");
				timers.delete(now);
				await fire();
			}
			// Verify persistence before close can repair a missed retry.
			expect(
				await f.installation.use((db) =>
					db.get(sql`SELECT deadline FROM job_result_cutoff
				WHERE job_id=${wanId}`),
				),
			).toEqual({ deadline: 0 });
			expect([...timers.keys()]).toEqual([submitted + 30 * day]);
		} else await recover();
		await expiry.close();
		expect(timers.size).toBe(0);
		await f.restart();
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toBeNull();
	},
);

test("shutdown reports a still-unwritable Wan exclusion and stops retrying", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	let scheduled = 0;
	const expiry = createResultExpiry(
		f.installation,
		() => observed,
		() => {
			scheduled++;
			return () => scheduled--;
		},
	);
	await expiry.start();
	await blockExclusionWrites(f);
	await expect(blockWanRedirects(f.installation, job, [url])).rejects.toThrow();
	await expect(expiry.close()).rejects.toThrow("Could not save result link exclusions.");
	expect(scheduled).toBe(0);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
});

test.each([
	["abort", "redirect"],
	["ignore", "redirect"],
	["abort", "Refresh"],
	["abort", "sweep"],
] as const)(
	"Wan holds all links if all three exclusion writes %s and storage recovers at the next %s",
	async (failure, recovery) => {
		await using f = await fixture("toapis");
		const job = await wanJob(f);
		const recover = await blockExclusionWrites(f, failure);
		const first = blockWanRedirects({ ...f.installation }, job, [url]);
		const recovered = recover();
		const second =
			recovery === "redirect"
				? blockWanRedirects(f.installation, job, [alternate.url])
				: recovery === "sweep"
					? f.sweep()
					: f.record([link, alternate], wanId);
		await expect(first).rejects.toThrow();
		await Promise.all([recovered, second]);
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toBeNull();
		expect(
			(await f.metadata(wanId)).some((item) => item.state === "available" || item.revision),
		).toBe(false);
		// Restart before any other write can repair the previous failure.
		await f.restart();
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toBeNull();
		await f.record([link, alternate], wanId);
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toBeNull();
	},
);

test("an ignored Wan window update cannot remove the redirect cutoff on Refresh", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	await f.installation.use((db) =>
		db.run(sql`CREATE TRIGGER ignored BEFORE UPDATE ON job_result_window
		BEGIN SELECT RAISE(IGNORE); END`),
	);
	await blockWanRedirects(f.installation, job, [url]);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	await f.record([link, alternate], wanId);
	await f.installation.use((db) => db.run(sql`DROP TRIGGER ignored`));
	await f.restart();
	await f.record([link, alternate], wanId);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	expect(await f.disclose(1, "alternate", wanId)).toBeNull();
});

async function legacyWanJob(f: Awaited<ReturnType<typeof fixture>>) {
	const id = crypto.randomUUID();
	const priorTextDigest = "ffe2fa192f4fe98c3fc3985129892ee9006668d4b924d3c3763c627a5a639295";
	const contract = toapisVideoJobContract(
		operationKey,
		priorTextDigest,
		"a8a3e900f582e23b42b687a8b9fc5a61a35d16dc71e39c80cc6f4080819f90c9",
		undefined,
		{ uncorrelated: true, submitObjects: ["video", "generation.task"], containerChecked: true },
	);
	await f.installation.use((db) =>
		db.run(sql`UPDATE image_job SET id=${id},model='wan2.6',operation='text-to-video',
			contract=${contract},binding=${"b".repeat(64)} WHERE id='a'`),
	);
	await f.record([link], id);
	return id;
}

test.each([
	["missing", "legacy"],
	["damaged", "legacy"],
	["missing", "new"],
	["damaged", "new"],
] as const)(
	"Wan text after %s history uses the %s input rules on Refresh",
	async (damage, generation) => {
		await using f = await fixture("toapis");
		const id = generation === "legacy" ? await legacyWanJob(f) : (await wanJob(f)).id;
		expect((await f.disclose(1, "primary", id))?.url).toBe(url);
		await f.installation.use(async (db) => {
			if (damage === "missing") {
				await db.run(sql`DELETE FROM job_result_link`);
				await db.run(sql`DELETE FROM job_result_window`);
			} else await db.run(sql`UPDATE job_result_window SET history='[]'`);
		});
		await f.restart();
		f.at(submitted + day);
		await f.record([{ ...link, url: alternate.url }], id);
		const refreshed = await f.disclose(1, "primary", id);
		if (generation === "legacy")
			expect(refreshed).toMatchObject({ url: alternate.url, deadline: submitted + 30 * day });
		else expect(refreshed).toBeNull();
		f.at(submitted + 30 * day);
		expect(await f.disclose(1, "primary", id)).toBeNull();
	},
);

test.each(["binding", "task", "binding and key"] as const)(
	"Wan remembers redirects seen while the %s changed after Save started",
	async (damage) => {
		await using f = await fixture("toapis");
		const job = await wanJob(f);
		const secondary = await f.disclose(1, "alternate", wanId);
		expect(secondary?.url).toBe(alternate.url);
		const key = await readFile(f.key);
		await f.installation.use((db) =>
			db.run(
				damage === "task"
					? sql`UPDATE image_job SET task_id='changed' WHERE id=${wanId}`
					: sql`UPDATE image_job SET binding='changed' WHERE id=${wanId}`,
			),
		);
		if (damage === "binding and key") await rm(f.key);
		await blockWanRedirects(f.installation, job, [url]);
		if (damage === "binding and key") await writeFile(f.key, key, { mode: 0o600 });
		await f.installation.use((db) =>
			db.run(
				sql`UPDATE image_job SET binding=${job.binding},task_id=${job.task_id} WHERE id=${wanId}`,
			),
		);
		await f.restart();
		const expected = damage === "binding and key" ? null : secondary;
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toEqual(expected);
		await f.record([{ ...link, url: `${url}new` }, alternate], wanId);
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toEqual(expected);
	},
);

test("a late redirect report preserves a replacement without readmitting the original", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	const changed = { ...link, url: "https://cdn.example.net/replacement" };
	await f.record([changed], wanId);
	const replacement = await f.disclose(1, "primary", wanId);
	expect(replacement?.url).toBe(changed.url);
	await blockWanRedirects(f.installation, job, [url]);
	await f.restart();
	await f.record([link], wanId);
	expect(await f.disclose(1, "primary", wanId)).toEqual(replacement);
});

test("an older signed Wan window cannot restore a redirecting URL", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	const old = await f.installation.use((db) =>
		db.get<{ history: string; heads: string; seal: string }>(
			sql`SELECT history,heads,seal FROM job_result_window`,
		),
	);
	if (!old) throw Error("Missing Wan window");
	await blockWanRedirects(f.installation, job, [url]);
	await f.installation.use((db) =>
		db.run(
			sql`UPDATE job_result_window SET history=${old.history},heads=${old.heads},seal=${old.seal}`,
		),
	);
	await f.restart();
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	await f.record([link], wanId);
	expect(await f.disclose(1, "primary", wanId)).toBeNull();
	expect((await f.disclose(1, "alternate", wanId))?.url).toBe(alternate.url);
});

test("Wan metadata and disclosure require the current signer and a distinct retained URL", async () => {
	await using f = await fixture("toapis");
	await wanJob(f);
	const echo = audio.replace("http:", "https:").replace("#verse", "#result");
	await f.record(
		[
			{ ...link, url: echo },
			{ ...alternate, url: "https://cdn.example.org/new" },
		],
		wanId,
	);
	expect((await f.disclose(1, "primary", wanId))?.url).toBe(url);
	expect((await f.disclose(1, "alternate", wanId))?.url).toBe(alternate.url);
	await f.installation.use((db) =>
		db.run(sql`UPDATE image_review_key SET secret=lower(hex(randomblob(32)))`),
	);
	await f.restart();
	expect((await f.metadata(wanId)).some((row) => row.state === "available")).toBe(false);
	expect(await f.disclose(1, "alternate", wanId)).toBeNull();
});

test.each(["write", "key", "history", "cutoff"])(
	"Wan closes disclosure if redirect exclusion loses its %s",
	async (failure) => {
		await using f = await fixture("toapis");
		const job = await wanJob(f);
		const key = await readFile(f.key);
		if (failure === "write" || failure === "cutoff") {
			if (failure === "cutoff")
				await f.installation.use((db) =>
					db.run(
						sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_cutoff BEGIN SELECT RAISE(ABORT,'disk full'); END`,
					),
				);
			await f.installation.use((db) =>
				db.run(sql`CREATE TRIGGER full BEFORE UPDATE ON job_result_window
			BEGIN SELECT RAISE(ABORT,'disk full'); END`),
			);
		} else if (failure === "key") await rm(f.key);
		await blockWanRedirects(f.installation, job, [url]);
		if (failure === "write" || failure === "cutoff") {
			await f.installation.use((db) => db.run(sql`DROP TRIGGER full`));
			if (failure === "cutoff") await f.installation.use((db) => db.run(sql`DROP TRIGGER blocked`));
		} else if (failure === "key") await writeFile(f.key, key, { mode: 0o600 });
		else await f.installation.use((db) => db.run(sql`UPDATE job_result_window SET history='[]'`));
		await f.restart();
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		await f.record([link, alternate], wanId);
		expect((await f.metadata(wanId)).some((row) => row.state === "available")).toBe(false);
		expect(await f.disclose(1, "primary", wanId)).toBeNull();
		expect(await f.disclose(1, "alternate", wanId)).toBeNull();
		expect(
			await f.installation.use((db) =>
				db.get(sql`SELECT state,billing FROM image_job WHERE id=${wanId}`),
			),
		).toEqual({ state: "completed", billing: "{}" });
	},
);

test("Jobs keeps rejected positions after restart without displacing usable siblings", async () => {
	await using f = await fixture();
	await f.record([link], "a", observed, [
		{ ...primary, position: 2, state: "missing" },
		{ ...primary, position: 3, state: "invalid" },
		{ ...primary, position: 4, state: "failed" },
	]);
	await f.restart();
	expect((await f.metadata()).map((m) => [m.position, m.state])).toEqual([
		[1, "available"],
		[2, "missing"],
		[3, "invalid"],
		[4, "failed"],
	]);
	await f.record([{ ...link, position: 2 }], "a", observed + 1, [{ ...primary, state: "failed" }]);
	expect((await f.metadata()).map((m) => [m.position, m.state])).toEqual([
		[1, "available"],
		[2, "available"],
		[3, "invalid"],
		[4, "failed"],
	]);
	expect(await f.disclose(3)).toBeNull();
	expect((await f.disclose())?.url).toBe(url);
});

test("restart preserves exact links privately, independent of Save and credential removal", async () => {
	await using f = await fixture();
	await f.record([
		link,
		{ ...link, position: 3, url: `${url}3` },
		{ ...link, role: "alternate", url: `${url}alt` },
	]);
	await providerStore(f.installation).remove("poyo");
	await f.installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=NULL,save_hold='removed'`),
	);
	await f.restart();
	const metadata = await f.metadata();
	expect(metadata).toMatchObject([
		{ ...primary, role: "alternate", state: "available", deadline: observed + day, kind: "expiry" },
		{ ...primary, state: "available", deadline: observed + day, kind: "expiry" },
		{ ...primary, position: 3, state: "available", deadline: observed + day, kind: "expiry" },
	]);
	expect((await f.disclose())?.url).toBe(url);
	expect((await f.disclose(1, "alternate"))?.url).toBe(`${url}alt`);
	expect((await f.disclose(3))?.url).toBe(`${url}3`);
	expect(await f.disclose(2)).toBeNull();
	for (const name of await readdir(f.directory)) {
		if (!name.startsWith("studio.db")) continue;
		const bytes = await readFile(join(f.directory, name));
		for (const marker of ["media.example.com", "QUERY_MARKER", "FRAGMENT_MARKER"])
			expect(bytes.includes(marker)).toBe(false);
	}
});

test("Jobs can discard a reply for a link replaced under the same deadline", async () => {
	await using f = await fixture("toapis");
	await f.record();
	const [before] = await f.metadata();
	expect(before.revision).toMatch(/^[a-f0-9]{32}$/);
	expect((await f.disclose())?.revision).toBe(before.revision);
	expect(await f.disclose()).not.toHaveProperty("watch");
	await f.record([{ ...link, url: `${url}new` }]);
	const [after] = await f.metadata();
	expect(after.deadline).toBe(before.deadline);
	expect(after.revision).not.toBe(before.revision);
});

test("failed link write keeps completion, billing and Save, but cannot renew that URL after restart", async () => {
	await using f = await fixture();
	await f.installation.use((db) =>
		db.run(sql`CREATE TRIGGER full BEFORE INSERT ON job_result_link
		BEGIN SELECT RAISE(ABORT,'disk full'); END`),
	);
	await f.record();
	await f.installation.use(async (db) => {
		await db.run(sql`DROP TRIGGER full`);
		expect(
			await db.get(
				sql`SELECT state,billing,save_due,save_hold,save_tries FROM image_job WHERE id='a'`,
			),
		).toEqual({
			state: "completed",
			billing: "{}",
			save_due: observed,
			save_hold: null,
			save_tries: 0,
		});
		expect(await db.get(sql`SELECT deadline AS cutoff FROM job_result_cutoff`)).toEqual({
			cutoff: observed + day,
		});
	});
	await f.restart();
	f.at(observed + day);
	await f.record();
	expect(await f.disclose()).toBeNull();
	expect(await f.metadata()).toEqual([
		{ ...primary, deadline: observed + day, kind: "retention", state: "expired" },
	]);
});

test("rotation, cleanup, restart and a change of position cannot reset a URL's clock", async () => {
	await using f = await fixture();
	await f.record();
	f.at(observed + 500);
	await f.record([{ ...link, url: `${url}new` }]);
	await f.record([]);
	expect((await f.disclose())?.url).toBe(`${url}new`);
	await f.restart();
	f.at(observed + day);
	await f.sweep();
	await f.record([{ ...link, position: 2, role: "alternate" }]);
	expect(await f.disclose(2, "alternate")).toBeNull();
	expect((await f.disclose())?.url).toBe(`${url}new`);
	f.at(observed + day + 500);
	await f.sweep();
	await f.record([{ ...link, url: `${url}new` }]);
	expect(await f.disclose()).toBeNull();
	await f.record([{ ...link, url: `${url}fresh` }]);
	expect((await f.disclose())?.deadline).toBe(observed + 2 * day + 500);
	f.at(submitted + 3 * day - 500);
	await f.record([{ ...link, url: `${url}last` }]);
	expect((await f.disclose())?.deadline).toBe(submitted + 3 * day);
	f.at(submitted + 3 * day);
	expect(await f.disclose()).toBeNull();
});

test("a full history keeps 32 distinct records per slot and the earliest untracked cutoff", async () => {
	await using f = await fixture();
	for (let index = 0; index < 35; index++) {
		f.at(observed + 100 * index);
		await f.record([
			{ ...link, url: url + index },
			{ ...link, role: "alternate" },
		]);
	}
	expect(
		await f.installation.use((db) =>
			db.get(sql`SELECT cutoff,json_array_length(history) AS records FROM job_result_window`),
		),
	).toEqual({ cutoff: observed + day + 3200, records: 33 });
	await f.restart();
	f.at(observed + day);
	await f.record([{ ...link, url: url + 34 }]);
	expect(await f.disclose()).toMatchObject({ deadline: observed + day + 3200, kind: "retention" });
	f.at(observed + day + 3200);
	await f.record([{ ...link, url: url + 35 }]);
	expect(await f.disclose()).toBeNull();
	expect((await f.metadata()).find((row) => row.role === "primary")).toMatchObject({
		state: "expired",
		kind: "retention",
	});
});

test("same URL is independent across jobs, and a repeated write uses a fresh nonce", async () => {
	await using f = await fixture();
	await f.record();
	const ciphertext = () =>
		f.installation.use((db) =>
			db.get<{ ciphertext: string }>(sql`SELECT ciphertext FROM job_result_link WHERE job_id='a'`),
		);
	const old = await ciphertext();
	f.at(observed + 500);
	await f.record();
	await f.record([link], "b");
	expect(await ciphertext()).not.toEqual(old);
	expect((await f.disclose())?.deadline).toBe(observed + day);
	expect((await f.disclose(1, "primary", "b"))?.deadline).toBe(observed + day + 500);
});

test("an earlier result window wins on commit, disclosure and cleanup", async () => {
	await using f = await fixture("toapis");
	await f.record();
	expect((await f.disclose())?.deadline).toBe(submitted + 30 * day);
	await f.installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=${observed + 1000}`));
	expect(await f.disclose()).toMatchObject({ deadline: observed + 1000, kind: "expiry" });
	await f.record([]);
	await f.installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=NULL`));
	f.at(observed + 1000);
	expect(await f.disclose()).toBeNull();
	await f.sweep();
	expect(await f.metadata()).toEqual([
		{ ...primary, state: "expired", kind: "expiry", deadline: observed + 1000, windowClosed: true },
	]);
	await f.restart();
	await f.record();
	expect(await f.disclose()).toBeNull();
});

test("a missing acknowledgement uses creation and a local cutoff is distinct from provider expiry", async () => {
	await using f = await fixture("toapis");
	await f.installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET submission_recorded_at=NULL, expires_at=${submitted + 31 * day}`,
		),
	);
	await f.record();
	expect(await f.disclose()).toMatchObject({
		kind: "retention",
		deadline: submitted - 1000 + 30 * day,
	});
	f.at(submitted - 1000 + 30 * day);
	expect((await f.metadata())[0]).toMatchObject({ state: "expired", kind: "retention" });
	expect(await f.disclose()).toBeNull();
});

test("a changed installation key, missing key and unsafe permissions deny access, including metadata", async () => {
	await using f = await fixture();
	await f.record();
	await f.record([link], "b");
	const states = () =>
		f.installation.use(async (db) => {
			const page = await resultLinkStore(f.installation, () => observed).metadata(db, ["a", "b"]);
			return [...page.values()].map(([file]) => file.state);
		});
	expect(await states()).toEqual(["available", "available"]);
	const original = await readFile(f.key);
	await chmod(f.key, 0o644);
	expect(await states()).toEqual(["unavailable", "unavailable"]);
	expect(await f.disclose()).toBeNull();
	await chmod(f.key, 0o600);
	await writeFile(f.key, Buffer.alloc(32, 7));
	expect(await f.disclose()).toBeNull();
	await rm(f.key);
	expect(await f.disclose()).toBeNull();
	await writeFile(f.key, original, { mode: 0o600 });
	expect(await states()).toEqual(["available", "available"]);
	expect((await f.disclose())?.url).toBe(url);
	await rm(f.key);
	f.at(observed + day);
	await f.sweep();
	expect(
		await f.installation.use((db) => db.get(sql`SELECT ciphertext FROM job_result_link`)),
	).toEqual({ ciphertext: null });
	expect((await f.metadata())[0].state).toBe("expired");
	f.at(submitted + 3 * day);
	await f.sweep();
	await f.installation.use(async (db) => {
		expect(await db.all(sql`SELECT * FROM job_result_link`)).toEqual([]);
		expect(await db.all(sql`SELECT * FROM job_result_window`)).toEqual([]);
		expect(await db.get(sql`SELECT state FROM image_job WHERE id='a'`)).toEqual({
			state: "completed",
		});
	});
});

for (const [label, statement] of [
	["different job", sql`UPDATE job_result_link SET job_id='b' WHERE position=1`],
	["different position", sql`UPDATE job_result_link SET position=3`],
	["different role", sql`UPDATE job_result_link SET role='alternate'`],
	["later deadline", sql`UPDATE job_result_link SET deadline=deadline+1`],
	["replaced task", sql`UPDATE image_job SET task_id='swapped'`],
	["changed origin", sql`UPDATE job_result_window SET origin=${legacyToapisOrigin}`],
	["changed binding", sql`UPDATE image_job SET binding='different'`],
	["damaged ciphertext", sql`UPDATE job_result_link SET ciphertext='damaged'`],
] as const)
	test(`metadata and disclosure reject ${label}`, async () => {
		await using f = await fixture();
		await f.record();
		await f.record([], "b");
		await f.installation.use((db) => db.run(statement));
		const id = label === "different job" ? "b" : "a";
		const [meta] = await f.metadata(id);
		expect(meta.state).toBe("unavailable");
		expect(await f.disclose(meta.position, meta.role, id)).toBeNull();
	});

for (const damage of ["missing", "damaged"] as const)
	test(`${damage} history bounds a later Refresh from submission`, async () => {
		await using f = await fixture();
		await f.record();
		await f.installation.use(async (db) => {
			if (damage === "missing") {
				await db.run(sql`DELETE FROM job_result_link`);
				await db.run(sql`DELETE FROM job_result_window`);
			} else await db.run(sql`UPDATE job_result_window SET history='[]'`);
		});
		await f.restart();
		f.at(submitted + day);
		await f.record();
		expect(await f.disclose()).toBeNull();
	});

test("a failed or stale delivery cannot replace a valid earlier link", async () => {
	await using f = await fixture();
	await f.record();
	f.at(observed + 1000);
	await f.record([{ ...link, url: "https://127.0.0.1/file" }]);
	await f.record([{ ...link, url: `${url}older` }], "a", observed - 100);
	expect((await f.disclose())?.url).toBe(url);
	await providerStore(f.installation).remove("poyo");
	await f.record([{ ...link, url: `${url}late` }]);
	expect((await f.disclose())?.url).toBe(url);
});

test.each(["before", "after"])(
	"a crash %s commit binds the recovered task, Save and link atomically",
	async (cut) => {
		const directory = await createOwnerDirectory();
		const backup = await createOwnerDirectory();
		try {
			const child = Bun.spawn(
				[process.execPath, "tests/fixtures/db/result-link-process.ts", directory, cut],
				{ stdout: "pipe", stderr: "pipe" },
			);
			await child.exited;
			expect(child.signalCode).toBe("SIGKILL");
			expect(await new Response(child.stdout).text()).toBe("");
			expect(await new Response(child.stderr).text()).toBe("");
			for (const name of await readdir(directory)) {
				if (!name.startsWith("studio.db")) continue;
				const bytes = await readFile(join(directory, name));
				for (const marker of ["media.example.com", "QUERY_MARKER", "FRAGMENT_MARKER"])
					expect(bytes.includes(marker)).toBe(false);
			}
			await cp(directory, backup, { recursive: true });
			const restored = await openInstallation(backup);
			try {
				const store = resultLinkStore(restored, () => 501);
				await restored.use((db) =>
					db.transaction(async (tx) => {
						const row = await tx.get(sql`SELECT state,task_id,save_due,billing FROM image_job`);
						const value = await store.disclose(tx, "recovered", primary);
						if (cut === "before") {
							expect(row).toEqual({
								state: "unknown",
								task_id: null,
								save_due: null,
								billing: null,
							});
							expect(value).toBeNull();
						} else {
							expect(row).toEqual({
								state: "completed",
								task_id: "recovered-task",
								save_due: 500,
								billing: "{}",
							});
							expect(value?.url).toBe(
								"https://media.example.com/recovered?QUERY_MARKER#FRAGMENT_MARKER",
							);
						}
					}),
				);
			} finally {
				await restored.close();
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
			await rm(backup, { recursive: true, force: true });
		}
	},
);

test("key loss while recording a second delivery cannot erase an intact first delivery", async () => {
	await using f = await fixture();
	await f.record();
	const original = await readFile(f.key);
	await rm(f.key);
	f.at(observed + 1000);
	await f.record([{ ...link, url: `${url}other` }]);
	await writeFile(f.key, original, { mode: 0o600 });
	await f.restart();
	expect((await f.disclose())?.url).toBe(url);
	f.at(observed + day + 1000);
	await f.record([{ ...link, url: `${url}other` }]);
	expect(await f.disclose()).toBeNull();
});

test("failed cleanup at commit or sweep preserves the cutoff until cleanup can retry", async () => {
	await using f = await fixture();
	await f.record();
	f.at(observed + day);
	await f.installation.use((db) =>
		db.run(sql`CREATE TRIGGER blocked BEFORE UPDATE ON job_result_link
		BEGIN SELECT RAISE(ABORT,'disk full'); END`),
	);
	await f.record([]);
	expect(
		await f.installation.use((db) => db.get(sql`SELECT covers_first FROM job_result_cutoff`)),
	).toEqual({ covers_first: 0 });
	await expect(f.sweep()).rejects.toThrow();
	expect(await f.disclose()).toBeNull();
	await f.installation.use((db) => db.run(sql`DROP TRIGGER blocked`));
	await f.sweep();
	expect(
		await f.installation.use((db) => db.get(sql`SELECT ciphertext FROM job_result_link`)),
	).toEqual({ ciphertext: null });
});

test("cleanup racing a new authorized URL cannot clear the replacement", async () => {
	await using f = await fixture();
	await f.record();
	f.at(observed + day);
	await Promise.all([f.record([{ ...link, url: `${url}new` }]), f.sweep()]);
	expect((await f.disclose())?.url).toBe(`${url}new`);
});

test("failed storage of an earlier result end still purges all private history on time", async () => {
	await using f = await fixture("toapis");
	await f.record();
	await f.installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=${observed + 1000}`));
	await rm(f.key);
	await f.record();
	f.at(observed + 1000);
	await f.sweep();
	for (const name of ["job_result_cutoff", "job_result_window", "job_result_link"]) {
		expect(
			await f.installation.use((db) => db.all(sql`SELECT * FROM ${sql.identifier(name)}`)),
		).toEqual([]);
	}
});

test("a missing installation key on the first observation keeps the earliest cutoff across failures", async () => {
	await using f = await fixture();
	const original = await readFile(f.key);
	await rm(f.key);
	await f.record();
	f.at(observed + 5000);
	await f.record([{ ...link, url: `${url}other` }]);
	await f.restart();
	await writeFile(f.key, original, { mode: 0o600 });
	f.at(observed + day);
	await f.record();
	expect(await f.disclose()).toBeNull();
});

test("after a whole transaction fails, neither a partial delivery nor its Save intent survives", async () => {
	await using f = await fixture();
	await f.installation.use(async (db) => {
		await db.run(sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_link
			WHEN NEW.position=2 BEGIN SELECT RAISE(ABORT,'disk full'); END`);
		await db.run(sql`CREATE TRIGGER blocked2 BEFORE INSERT ON job_result_cutoff
			BEGIN SELECT RAISE(ABORT,'disk full'); END`);
	});
	await expect(f.record([link, { ...link, position: 2 }])).rejects.toThrow();
	await f.installation.use(async (db) => {
		expect(await db.get(sql`SELECT state,save_due,billing FROM image_job WHERE id='a'`)).toEqual({
			state: "waiting",
			save_due: null,
			billing: null,
		});
		expect(await db.all(sql`SELECT * FROM job_result_link`)).toEqual([]);
	});
});

test.each([1, 2])(
	"expiry while writing slot %i clears the whole set before commit",
	async (count) => {
		await using f = await fixture();
		await f.installation.use((db) =>
			db.transaction(async (tx) => {
				const job = await tx.get<ImageJob>(
					sql`UPDATE image_job SET state='completed' WHERE id='a' RETURNING *`,
				);
				if (!job) throw new Error("Missing fixture");
				let ticks = 0;
				const store = resultLinkStore(f.installation, () =>
					++ticks < 2 * count + 1 ? observed : observed + day,
				);
				await store.record(tx, {
					job,
					origin: "https://api.poyo.ai",
					links: Array.from({ length: count }, (_, i) => ({ ...link, position: i + 1 })),
					observedAt: observed,
					firstCompletion: true,
				});
				expect(
					await tx.get(
						sql`SELECT COUNT(*) AS slots, COUNT(ciphertext) AS live FROM job_result_link`,
					),
				).toEqual({ slots: count, live: 0 });
			}),
		);
	},
);

test("a later failure cannot stand in for missing first-completion history", async () => {
	await using f = await fixture();
	await f.record();
	const original = await readFile(f.key);
	await rm(f.key);
	f.at(observed + 1000);
	await f.record();
	await writeFile(f.key, original, { mode: 0o600 });
	await f.installation.use(async (db) => {
		await db.run(sql`DELETE FROM job_result_link`);
		await db.run(sql`DELETE FROM job_result_window`);
	});
	await f.restart();
	f.at(observed + day);
	await f.record();
	expect(await f.disclose()).toBeNull();
	expect((await f.metadata())[0]).toMatchObject({
		deadline: submitted + day,
		state: "expired",
		kind: "retention",
	});
});

test.each(["before", "after"])("a restored superseded row is rejected %s a sweep", async (when) => {
	await using f = await fixture();
	const replacement = { ...link, url: `${url}new` };
	await f.record([{ ...replacement, position: 2 }]);
	f.at(observed + 1000);
	await f.record([link, { ...link, role: "alternate" }]);
	const old = await f.installation.use((db) =>
		db.get<{
			observed_at: number;
			deadline: number;
			kind: string;
			ciphertext: string;
			seal: string;
		}>(sql`SELECT * FROM job_result_link WHERE position=1 AND role='primary'`),
	);
	if (!old) throw new Error("Missing old link");
	await f.record([replacement]);
	expect((await f.disclose())?.url).toBe(replacement.url);
	if (when === "after") {
		f.at(observed + day);
		await f.sweep();
	}
	await f.installation.use((db) =>
		db.run(sql`UPDATE job_result_link SET
		observed_at=${old.observed_at},deadline=${old.deadline},kind=${old.kind},
		ciphertext=${old.ciphertext},seal=${old.seal} WHERE position=1 AND role='primary'`),
	);
	await f.restart();
	expect(await f.disclose()).toBeNull();
	await f.record([]);
	expect(await f.disclose()).toBeNull();
	expect(
		(await f.metadata()).find((row) => row.position === 1 && row.role === "primary")?.state,
	).toBe("unavailable");
	expect((await f.disclose(1, "alternate"))?.url).toBe(url);
});

test("an earlier failed observation imposes a local cutoff on an existing row", async () => {
	await using f = await fixture();
	f.at(observed + 1000);
	await f.record();
	const original = await readFile(f.key);
	await rm(f.key);
	await f.record([{ ...link, position: 2 }], "a", observed);
	await writeFile(f.key, original, { mode: 0o600 });
	expect(await f.disclose()).toMatchObject({ deadline: observed + day, kind: "retention" });
	f.at(observed + day);
	await f.record([]);
	expect((await f.metadata())[0]).toMatchObject({ state: "expired", kind: "retention" });
	expect(
		await f.installation.use((db) => db.get(sql`SELECT ciphertext FROM job_result_link`)),
	).toEqual({ ciphertext: null });
});

test("a shorter result window clears earlier deliveries even on an empty observation", async () => {
	await using f = await fixture("toapis");
	await f.record();
	await f.installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=${observed}`));
	await f.record([]);
	expect(
		await f.installation.use((db) => db.get(sql`SELECT ciphertext FROM job_result_link`)),
	).toEqual({ ciphertext: null });
});

test("failed storage preserves the reason for the ToAPIs result deadline", async () => {
	await using f = await fixture("toapis");
	const original = await readFile(f.key);
	await rm(f.key);
	await f.record();
	await f.installation.use((db) =>
		db.run(sql`UPDATE image_job SET expires_at=${observed + 1000} WHERE id='b'`),
	);
	await f.record([link], "b");
	await f.installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=NULL`));
	await writeFile(f.key, original, { mode: 0o600 });
	await f.record();
	await f.record([link], "b");
	expect(await f.disclose()).toMatchObject({ deadline: submitted + 30 * day, kind: "retention" });
	expect(await f.disclose(1, "primary", "b")).toMatchObject({
		deadline: observed + 1000,
		kind: "expiry",
	});
});

test.each([
	["no sweep", 1000],
	["sweep after restore", 0],
	["sweep before restore", 0],
] as const)(
	"an older signed window cannot renew a repeat (%s, %i ms between deliveries)",
	async (when, delta) => {
		await using f = await fixture();
		await f.record();
		const old = await f.installation.use((db) =>
			db.get<{ history: string; heads: string; seal: string }>(
				sql`SELECT history,heads,seal FROM job_result_window`,
			),
		);
		if (!old) throw new Error("Missing first window");
		const replacement = { ...link, url: `${url}new` };
		f.at(observed + delta);
		await f.record([replacement]);
		f.at(observed + day + delta);
		if (when === "sweep before restore") await f.sweep();
		await f.installation.use((db) =>
			db.run(sql`UPDATE job_result_window SET
				history=${old.history},heads=${old.heads},seal=${old.seal}`),
		);
		await f.restart();
		if (when === "sweep after restore") await f.sweep();
		await f.record([replacement]);
		expect(await f.disclose()).toBeNull();
		expect(await f.metadata()).toEqual([
			{ ...primary, state: "expired", deadline: submitted + day, kind: "retention" },
		]);
		await f.restart();
		await f.record([{ ...replacement, position: 2 }]);
		expect(await f.disclose(2)).toBeNull();
	},
);

test("a keyless sweep keeps the original deadline and allows a genuinely new URL", async () => {
	await using f = await fixture();
	await f.record();
	const original = await readFile(f.key);
	await rm(f.key);
	f.at(observed + day);
	await f.sweep();
	await writeFile(f.key, original, { mode: 0o600 });
	await f.restart();
	await f.record([{ ...link, url: `${url}new` }]);
	expect(await f.disclose()).toMatchObject({ url: `${url}new`, deadline: observed + 2 * day });
	await f.record([link]);
	expect((await f.disclose())?.url).toBe(`${url}new`);
});

test.each([5, 6])(
	"an expiry on tick %i during a repeat preserves the live delivery and new sibling",
	async (crossing) => {
		await using f = await fixture();
		await f.record();
		f.at(observed + 1000);
		const replacement = { ...link, url: `${url}new` };
		await f.record([replacement]);
		const sibling = { ...link, position: 2, url: `${url}sibling` };
		const expiry = observed + day;
		// After the initial check and two preparations, expiry crosses during
		// the second upsert or at the final check, after slot 1 was written.
		let ticks = 0;
		await f.record([link, sibling], "a", expiry - 1, undefined, () =>
			++ticks < crossing ? expiry - 1 : expiry,
		);
		f.at(expiry);
		await f.restart();
		await f.sweep();
		expect(await f.disclose()).toMatchObject({ url: replacement.url, deadline: expiry + 1000 });
		expect((await f.disclose(2))?.url).toBe(sibling.url);
		await f.record();
		expect((await f.disclose())?.url).toBe(replacement.url);
		f.at(expiry + 1000);
		await f.sweep();
		await f.record([replacement]);
		expect(await f.disclose()).toBeNull();
		expect((await f.disclose(2))?.url).toBe(sibling.url);
	},
);

test.each(["before", "after"] as const)(
	"Refresh %s the fallback after a partial restore preserves the signed alternate",
	async (when) => {
		await using f = await fixture();
		await f.record();
		const previous = await f.installation.use((db) =>
			db.get<{ ciphertext: string; seal: string }>(
				sql`SELECT ciphertext,seal FROM job_result_link`,
			),
		);
		if (!previous) throw new Error("Missing original delivery");
		const replacement = { ...link, url: `${url}new` };
		const alternate = { ...link, role: "alternate", url: `${url}alt` } as const;
		// The two primary deliveries have identical clocks. Only the seal distinguishes them.
		await f.record([replacement]);
		f.at(observed + 1000);
		await f.record([alternate]);
		const live = await f.disclose(1, "alternate");
		expect(live).toMatchObject({ url: alternate.url, deadline: observed + 1000 + day });
		await f.installation.use((db) =>
			db.run(sql`UPDATE job_result_link SET ciphertext=${previous.ciphertext},seal=${previous.seal}
				WHERE role='primary'`),
		);
		await f.restart();
		f.at(when === "before" ? observed + 2000 : observed + day);
		expect(await f.disclose()).toBeNull();
		expect(await f.disclose(1, "alternate")).toEqual(live);
		await f.record(when === "before" ? [replacement, alternate] : [replacement]);
		expect(await f.disclose(1, "alternate")).toEqual(live);
		if (when === "before") {
			expect(await f.disclose()).toMatchObject({
				url: replacement.url,
				deadline: submitted + day,
				kind: "retention",
			});
		}
		const key = await readFile(f.key);
		await rm(f.key);
		f.at(observed + day);
		await f.sweep();
		await writeFile(f.key, key, { mode: 0o600 });
		await f.restart();
		expect(await f.disclose()).toBeNull();
		expect(await f.disclose(1, "alternate")).toEqual(live);
		// Replacing the suspect row reconciled the heads. Keep the admission bound.
		await f.record([]);
		await f.record([{ ...link, position: 2, url: `${url}unknown` }]);
		expect(await f.disclose(2)).toBeNull();
		expect(await f.disclose(1, "alternate")).toEqual(live);
		f.at(observed + 1000 + day);
		await f.sweep();
		expect(await f.disclose(1, "alternate")).toBeNull();
	},
);

test("Wan redirects during the final session check withhold an already decrypted link", async () => {
	using _clock = spyOn(Date, "now").mockReturnValue(observed);
	await using f = await fixture("toapis");
	const bearers = createBearers();
	const access = createOwnerAccess(f.installation, Date.now, undefined, bearers);
	const { bearer } = await access.claim(
		access.rotate(),
		"owner",
		"a local fixture password",
		"browser",
	);
	const digest = bearers.session(bearer);
	if (!digest) throw Error("Missing session");
	const job = await wanJob(f);
	const disclose = createResultLinkDisclosure(f.installation, bearers);
	const selection = { id: wanId, ...primary };
	expect((await disclose(digest, bearer, selection))?.url).toBe(url);
	const check = proofs.requireSession;
	let checks = 0;
	let blocked: Promise<void> | undefined;
	const session = spyOn(proofs, "requireSession").mockImplementation(async (...args) => {
		if (++checks === 2) blocked = blockWanRedirects(f.installation, job, [url]);
		await check(...args);
	});
	try {
		const response = await disclose(digest, bearer, selection);
		expect(checks).toBe(2);
		expect(response).toBeNull();
	} finally {
		session.mockRestore();
		await blocked;
	}
	expect(await disclose(digest, bearer, selection)).toBeNull();
});

test("Wan Refresh closes only the replaced slot, leaving rejected observations and siblings alone", async () => {
	await using f = await fixture("toapis");
	await wanJob(f);
	const closed: string[] = [];
	const first = watchWanDisclosures(f.installation, wanId, () => closed.push("primary"), primary);
	const other = watchWanDisclosures(
		f.installation,
		wanId,
		() => closed.push("alternate"),
		alternate,
	);
	const replacement = { ...link, url: url.replace("QUERY_MARKER", "changed") };
	await f.record([replacement], wanId, observed - 1);
	await f.record([], wanId);
	expect(closed).toEqual([]);
	const sibling = await f.disclose(1, "alternate", wanId);
	expect(sibling?.url).toBe(alternate.url);
	await f.record([replacement, alternate], wanId, observed + 1);
	expect((await f.disclose(1, "primary", wanId))?.url).toBe(replacement.url);
	expect(closed).toEqual(["primary"]);
	expect(await f.disclose(1, "alternate", wanId)).toEqual(sibling);
	await f.record([{ ...alternate, url }], wanId, observed);
	expect(closed).toEqual(["primary"]);
	expect(await f.disclose(1, "alternate", wanId)).toEqual(sibling);
	first();
	other();
});

test.each([
	["pixverse-v7", "first-frame-to-video"],
	["pixverse-v7", "reference-to-video"],
	["muse-video-2", "reference-to-video"],
])("a missing %s input proof withholds %s links", async (model, operation) => {
	await using f = await fixture("poyo");
	await f.installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET model=${model},operation=${operation},video_terms='[]' WHERE id='a'`,
		),
	);
	await f.record();
	expect(
		await f.installation.use((db) =>
			db.get(sql`SELECT count(ciphertext) AS live FROM job_result_link WHERE job_id='a'`),
		),
	).toEqual({ live: 0 });
	expect(await f.disclose()).toBeNull();
});

test("Poyo reference tags bind every position, including repeats, to the job and its contract", async () => {
	await using f = await fixture();
	const sign = await f.installation.use(reviewSignerIn);
	const key = {
		provider: "poyo",
		model: "muse-video-2",
		operation: "reference-to-video",
		route: "POST /api/generate/submit",
	} as const;
	const contract = videoJobContract(key, "a".repeat(64), { references: 3 });
	const input = "http://example.org/ref?private#first";
	const slots = [input, url, input];
	const binding = poyoBinding(sign, "a", contract, "b".repeat(64), slots);
	expect(binding).not.toMatch(/private|example|QUERY_MARKER/);
	expect(() => poyoBinding(sign, "a", contract, "b".repeat(64), slots.slice(1))).toThrow();
	const job = { ...key, id: "a", contract, binding, save_seconds: 30 };
	const distinct = videoInputGuard(job, sign)?.distinctOutput;
	expect(distinct?.("https://example.org/ref?private#other")).toBe(false);
	expect(distinct?.(url)).toBe(false);
	expect(distinct?.("https://example.org/ref?different")).toBe(true);
	const parts = binding.split(".");
	[parts[2], parts[3]] = [parts[3], parts[2]];
	for (const damage of [
		{ binding: parts.join(".") },
		{ contract: `${contract} ` },
		{ model: "other" },
		{ id: "b" },
		{ save_seconds: 60 },
	])
		expect(videoInputGuard({ ...job, ...damage }, sign)).toEqual({ distinctOutput: undefined });
});

test("Poyo Refresh retains a distinct result but cannot reopen a redirect to a starting frame", async () => {
	await using f = await fixture();
	const key = {
		provider: "poyo",
		model: "pixverse-v7",
		operation: "first-frame-to-video",
		route: "POST /api/generate/submit",
	} as const;
	const contract = videoJobContract(key, "d".repeat(64), { frames: ["start"] });
	const input = "https://media.example.com/first?upload";
	const binding = poyoBinding(
		await f.installation.use(reviewSignerIn),
		"a",
		contract,
		"b".repeat(64),
		[input],
	);
	await f.installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET model=${key.model},operation=${key.operation},binding=${binding},contract=${contract},video_terms='[]',save_seconds=60 WHERE id='a'`,
		),
	);
	await f.record();
	await f.restart();
	await f.record([{ ...link, url: `${input}#echo` }]);
	expect(await f.disclose()).toMatchObject({ url, watch: true });
	const job = await f.installation.use((db) =>
		db.get<ImageJob>(sql`SELECT * FROM image_job WHERE id='a'`),
	);
	if (!job) throw Error("Missing Poyo fixture");
	await blockWanRedirects(f.installation, job, [url]);
	await f.restart();
	await f.record();
	expect(await f.disclose()).toBeNull();
	await f.record([{ ...link, url: alternate.url }]);
	expect((await f.disclose())?.url).toBe(alternate.url);
	await f.installation.use((db) =>
		db.run(sql`UPDATE image_review_key SET secret=${"c".repeat(64)}`),
	);
	expect(await f.disclose()).toBeNull();
});

test("a shared contract on a plain ID blocks new links and hides an earlier link", async () => {
	await using f = await fixture("toapis");
	await f.installation.use((db) =>
		db.run(sql`UPDATE image_job SET model='happywan',operation='text-to-video'`),
	);
	await f.record([link], "b");
	expect(await f.disclose(1, "primary", "b")).toMatchObject({ url });
	const contract = JSON.stringify({
		delivery: { issuer: "shared-original", kind: "video-and-last-frame", version: 1 },
	});
	await f.installation.use((db) => db.run(sql`UPDATE image_job SET contract=${contract}`));
	await f.record();
	expect(
		await f.installation.use((db) =>
			db.get(sql`SELECT count(ciphertext) AS live FROM job_result_link WHERE job_id='a'`),
		),
	).toEqual({ live: 0 });
	expect(await f.disclose(1, "primary", "b")).toBeNull();
});

test.each(["member", "staging"])(
	"paired %s blocks ordinary result links even after the binding is restored",
	async (evidence) => {
		await using f = await fixture("toapis");
		await f.record();
		expect((await f.disclose())?.url).toBe(url);
		await f.installation.use(async (db) => {
			await db.run(
				sql`UPDATE image_job SET binding=${`original-shared-pair-v1:${"a".repeat(64)}`} WHERE id='a'`,
			);
			await db.run(
				evidence === "staging"
					? sql`INSERT INTO gallery_staging(job_id,media_position) VALUES('a',2)`
					: sql`INSERT INTO gallery_pair_member(job_id,position,generation,due) VALUES('a',1,1,1)`,
			);
			await db.run(sql`UPDATE image_job SET binding='binding' WHERE id='a'`);
		});
		expect(await f.metadata()).toEqual([]);
		expect(await f.disclose()).toBeNull();
		await f.record([alternate]);
		expect(
			await f.installation.use((db) =>
				db.get(sql`SELECT 1 FROM job_result_link WHERE job_id='a' AND role='alternate'`),
			),
		).toBeUndefined();
	},
);

test("cleanup of one job does not wait for another whose closure is refused", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	await blockWanRedirects(f.installation, job, [url]);
	await f.record([link], "b");
	await f.installation.use((db) =>
		db.run(sql`CREATE TRIGGER refuse BEFORE UPDATE OF link_expires_at ON image_job
			WHEN OLD.id=${sql.raw(`'${wanId}'`)} BEGIN SELECT RAISE(ABORT,'refused'); END`),
	);
	const left = () =>
		f.installation.use((db) =>
			db.all(sql`SELECT job_id,history LIKE '%redirects%' AS excluded FROM job_result_window`),
		);
	expect(await left()).toHaveLength(2);
	f.at(submitted + 31 * day);
	expect(await f.sweep()).toEqual([]);
	expect(await left()).toEqual([{ job_id: wanId, excluded: 1 }]);
	await f.installation.use((db) => db.run(sql`DROP TRIGGER refuse`));
	await f.sweep();
	expect(await left()).toEqual([]);
	expect(
		await f.installation.use((db) =>
			db.all(sql`SELECT id,link_expires_at AS closed FROM image_job WHERE link_expires_at=0`),
		),
	).toEqual([{ id: wanId, closed: 0 }]);
});

test("an unstored exclusion is kept past expiry and forgotten once its job is gone", async () => {
	await using f = await fixture("toapis");
	const job = await wanJob(f);
	await blockExclusionWrites(f);
	await expect(blockWanRedirects(f.installation, job, [url])).rejects.toThrow();
	f.at(submitted + 31 * day);
	const drain = () => resultLinkStore(f.installation).drainWanExclusions();
	await expect(drain()).rejects.toThrow("Could not save result link exclusions.");
	await f.installation.use(async (db) => {
		for (const table of ["job_result_link", "job_result_window"])
			await db.run(sql`DELETE FROM ${sql.identifier(table)} WHERE job_id=${wanId}`);
		await db.run(sql`DELETE FROM image_job WHERE id=${wanId}`);
	});
	await drain();
});

test("without the installation key, cleanup keeps only a history it cannot judge", async () => {
	for (const [history, end, waits] of [
		['{"entries":[]}', null, true],
		['{"entries":[],"redirects":{}}', null, false],
		["null", null, false],
		['{"entries":[]}', 0, false],
	] as const) {
		await using f = await fixture("toapis");
		await wanJob(f);
		await f.installation.use(async (db) => {
			await db.run(sql`UPDATE job_result_window SET history=${history}`);
			await db.run(sql`UPDATE image_job SET link_expires_at=${end} WHERE id=${wanId}`);
		});
		await rm(f.key);
		f.at(submitted + 31 * day);
		expect(await f.sweep()).toEqual(waits ? [wanId] : []);
		const left = await f.installation.use((db) =>
			db.get(sql`SELECT (SELECT COUNT(*) FROM job_result_window) AS windows,
				(SELECT COUNT(*) FROM job_result_link) AS links, link_expires_at AS closed
				FROM image_job WHERE id=${wanId}`),
		);
		expect(left).toEqual({ windows: waits ? 1 : 0, links: 0, closed: waits ? null : 0 });
	}
});
