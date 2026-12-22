import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { nextProviderStart } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { inClaim } from "../file-edit/in-claim.fixture";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { setup } from "./pair-handoff.fixture";
import { createJobTracking } from "./tracking";

test("ordinary and paired reads share starts, 429 backoff and resets, separately from task delays", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.jobs.close();
	const store = imageJobStore(f.db);
	for (const id of ["a", "b"]) {
		await f.db.use((db) =>
			db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline)
				VALUES(${id},'binding','toapis',1,'{"status":"unknown","reason":"missing-feed","maxAttempts":1}','submitting',${now},'doubao-seedream-5-5',${now + 300000})`),
		);
		await store.beginDispatch(id, "toapis", now);
		await store.recordSubmission(id, { kind: "accepted", taskId: id }, now, 0);
	}
	let time = now + 15000;
	let limited = false;
	const reads: string[] = [];
	const throttle = () => new Response(null, { status: 429 });
	const jobs = createJobTracking(f.db, providerStore(f.db), {
		now: () => time,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url) => {
			const id = url.slice(url.lastIndexOf("/") + 1);
			reads.push(id);
			return limited ? throttle() : Response.json({ id, status: "in_progress" });
		},
		offlinePair: {
			enabled: () => true,
			respond: () => {
				throw Error("unexpected send");
			},
			status: async (id) => {
				reads.push("pair");
				return limited
					? throttle()
					: Response.json({ object: "generation.task", model: "happywan", id, status: "queued" });
			},
		},
	});
	const gate = () => f.db.use((db) => nextProviderStart(db, "toapis", "query", time));
	try {
		await jobs.resume();
		await jobs.refresh("a");
		await jobs.refresh(h.id, "status");
		await jobs.refresh("b");
		expect(reads).toEqual(["a", "pair"]);
		expect(await gate()).toBe(time + 1000);
		time += 1000;
		limited = true;
		await jobs.refresh("b");
		expect(await gate()).toBe(time + 10000);
		time += 10000;
		await jobs.refresh(h.id, "status");
		expect(await gate()).toBe(time + 20000);
		expect((await store.get(h.id))?.next_read_at).toBe(time + 10000);
		expect(await f.db.use((db) => nextProviderStart(db, "poyo", "query", time))).toBe(0);
		time += 20000;
		limited = false;
		await jobs.refresh(h.id, "status");
		limited = true;
		await jobs.refresh("a");
		expect(await gate()).toBe(time + 10000);
		expect(reads).toEqual(["a", "pair", "b", "pair", "pair", "a"]);
	} finally {
		await jobs.close();
	}
});

const holds = [
	"key replaced",
	"clock reversed",
	"depleted bucket",
	"failed retime",
	"delayed success",
	"ignored retime",
	"failed fallback",
];

test.each(holds)(
	"the shared paired query hold survives reopening the installation after %s",
	async (reason) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.jobs.close();
		const started = now + 15000;
		let time = started;
		const credentials = providerStore(f.db);
		const success = reason === "delayed success" || reason === "ignored retime";
		const retimeFails = success || reason === "failed retime" || reason === "failed fallback";
		// The reversed clock case also proves a successful retime to the delayed handoff.
		const delay = retimeFails || reason === "clock reversed" ? 900 : 0;
		if (retimeFails)
			await f.db.use((db) =>
				db.run(
					reason === "ignored retime"
						? sql`CREATE TRIGGER no_retime BEFORE UPDATE OF started ON provider_start BEGIN SELECT RAISE(IGNORE); END`
						: sql`CREATE TRIGGER no_retime BEFORE UPDATE OF started ON provider_start BEGIN SELECT RAISE(ABORT,'no'); END`,
				),
			);
		if (reason === "failed fallback")
			await f.db.use((db) =>
				db.run(
					sql`CREATE TRIGGER no_fallback BEFORE UPDATE OF query_after ON provider_gate
            WHEN NEW.query_after < ${started + 5000} BEGIN SELECT RAISE(ABORT,'no'); END`.inlineParams(),
				),
			);
		// Delay the INSERT returning its numeric provider_start rowid.
		const delayed = inClaim("get", (row) => {
			if (row && typeof row === "object" && "id" in row && typeof row.id === "number")
				time += delay;
		})(f.db);
		const jobs = createJobTracking(delayed, credentials, {
			now: () => time,
			random: () => 0,
			offlinePair: {
				enabled: () => true,
				respond: () => {
					throw Error("unexpected send");
				},
				status: async (id) => {
					if (reason === "key replaced")
						await credentials.save("toapis", "replacement", time, false, 1);
					if (reason === "clock reversed") time--;
					const queued = { object: "generation.task", model: "happywan", id, status: "queued" };
					if (success) return Response.json(queued);
					if (reason === "depleted bucket")
						return Response.json(queued, {
							headers: {
								"X-RateLimit-Category": "async_query",
								"X-RateLimit-Remaining": "0",
								"X-RateLimit-Reset": String((time + 90000) / 1000),
							},
						});
					return new Response(null, { status: 429, headers: { "retry-after": "90" } });
				},
			},
		});
		try {
			await jobs.resume();
			await jobs.refresh(h.id, "status");
		} finally {
			await jobs.close();
		}
		if (retimeFails) await f.db.use((db) => db.run(sql`DROP TRIGGER no_retime`));
		if (reason === "failed fallback") await f.db.use((db) => db.run(sql`DROP TRIGGER no_fallback`));
		await f.reopenInstallation();
		const sent = started + delay;
		if (success)
			expect(await imageJobStore(f.db).get(h.id)).toMatchObject({
				state: "waiting",
				read_token: null,
				updated_at: sent,
			});
		expect(
			await f.db.use((db) => db.get(sql`SELECT started FROM provider_start WHERE kind='query'`)),
		).toEqual({ started: retimeFails ? started : sent });
		expect(await f.db.use((db) => nextProviderStart(db, "toapis", "query", sent))).toBe(
			sent + (success ? 1000 : 90000),
		);
	},
);

test("a query hold imposed after reservation prevents handoff and releases the read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	try {
		await f.db.use((db) =>
			db.run(sql`CREATE TRIGGER hold_query AFTER UPDATE OF read_token ON image_job
			WHEN NEW.read_token IS NOT NULL BEGIN
			UPDATE provider_gate SET query_after=NEW.created_at+90000 WHERE provider='toapis'; END`),
		);
		await h.refresh();
		expect(h.controls.reads).toBe(0);
		expect(await f.db.use((db) => nextProviderStart(db, "toapis", "query", now))).toBe(now + 90000);
		expect((await imageJobStore(f.db).get(h.id))?.read_token).toBeNull();
		expect(
			await f.db.use((db) => db.all(sql`SELECT started FROM provider_start WHERE kind='query'`)),
		).toBeEmpty();
	} finally {
		await h.jobs.close();
	}
});
