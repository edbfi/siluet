import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { nextProviderStart } from "../../db/provider-gate";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { pairFiles } from "../queue/happywan-pair.fixture";
import { setup } from "./pair-handoff.fixture";
import { refreshOfflinePair } from "./pair-status";
import { queryHolds } from "./query-holds";

const acknowledged = now + 1000;
const close = acknowledged + 600000;

async function automatic(f: DeliveryFixture) {
	const h = await setup(f);
	await h.jobs.close();
	const store = imageJobStore(f.db);
	const holds = queryHolds();
	const controls = {
		time: acknowledged,
		reads: 0,
		armed: [] as number[][],
		reply: async (id: string) =>
			Response.json({ id, model: "happywan", object: "generation.task", status: "in_progress" }),
	};
	const job = async () => {
		const row = await store.get(h.id);
		if (!row) throw Error("missing job");
		return row;
	};
	const due = (time: number | null) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET next_read_at=${time}`));
	await due(acknowledged);
	return {
		controls,
		job,
		due,
		async read(clock = () => controls.time, manual = false) {
			return refreshOfflinePair(
				f.db,
				await job(),
				(id) => {
					controls.reads++;
					return controls.reply(id);
				},
				() => true,
				clock,
				() => 0,
				holds,
				{ since: 0, readable: async () => true },
				({ completion }) => {
					if (completion?.armed) controls.armed.push(completion.armed.map((m) => m.position));
				},
				manual ? undefined : { kind: "automatic" },
			);
		},
	};
}

test("automatic pair reads require an explicit due time inside the acknowledged video span", async () => {
	await using f = await openDelivery();
	const { controls: c, job, due, read } = await automatic(f);
	c.time = close - 1;
	for (const time of [null, acknowledged + 0.5, -1]) {
		await due(time);
		await read();
	}
	await due(close);
	await read();
	await due(acknowledged - 1);
	c.time = acknowledged - 1;
	await read();
	c.time = acknowledged;
	await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason='authorization'`));
	await read();
	expect(c.reads).toBe(0);
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET pause_reason='temporary',poll_deadline=NULL`),
	);
	await read();
	expect(await job()).toMatchObject({
		state: "running",
		pause_reason: null,
		next_read_at: acknowledged + 5000,
	});
	c.time = close - 1;
	await read();
	expect((await job()).next_read_at).toBe(close);
	for (c.time of [close, close + 299999]) await read();
	expect(c.reads).toBe(2);
	c.time = close + 300000;
	await read();
	expect(c.reads).toBe(3);
	expect((await job()).next_read_at).toBe(c.time + 10000);
});

// Cross the deadline before the start is inserted or immediately before dispatch.
test.each([2, 3])(
	"automatic read crossing the span at clock check %i spends no start",
	async (crossing) => {
		await using f = await openDelivery();
		const { controls: c, job, read } = await automatic(f);
		let calls = 0;
		await read(() => (++calls >= crossing ? close : close - 1));
		expect(calls).toBe(crossing);
		expect(c.reads).toBe(0);
		expect(await job()).toMatchObject({
			next_read_at: acknowledged,
			read_token: null,
			video_observation_id: expect.any(String),
		});
		expect(await f.db.use((db) => db.all(sql`SELECT * FROM provider_start`))).toHaveLength(0);
	},
);

test("a late automatic reply caps only the ordinary wait, and Refresh retains its own spacing", async () => {
	await using f = await openDelivery();
	const { controls: c, job, read } = await automatic(f);
	c.time = close - 1;
	const reply = c.reply;
	c.reply = async (id) => {
		c.time = close + 1000;
		return reply(id);
	};
	await read();
	expect(await job()).toMatchObject({ state: "running", next_read_at: close });
	c.reply = reply;
	await read(undefined, true);
	expect(c.reads).toBe(2);
	expect((await job()).next_read_at).toBe(close + 11000);
});

test("Retry-After holds both the pair and the provider past the end of the span", async () => {
	await using f = await openDelivery();
	const { controls: c, job, read } = await automatic(f);
	c.time = close - 1;
	c.reply = async () => new Response(null, { status: 429, headers: { "retry-after": "360" } });
	await read();
	expect((await job()).next_read_at).toBe(c.time + 360000);
	expect(await f.db.use((db) => nextProviderStart(db, "toapis", "query", c.time))).toBe(
		c.time + 360000,
	);
});

test("an automatic reply cannot clear a newer pause or overwrite the next read", async () => {
	await using f = await openDelivery();
	const { controls: c, job, read } = await automatic(f);
	const reply = c.reply;
	c.reply = async (id) => {
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET pause_reason='authorization',next_read_at=${close}`),
		);
		return reply(id);
	};
	await read();
	expect(c.reads).toBe(1);
	expect(await job()).toMatchObject({
		state: "waiting",
		pause_reason: "authorization",
		next_read_at: close,
	});
});

test.each(["omitted", "later"])(
	"the active expiry still limits Save and Jobs with %s completion expiry",
	async (expiry) => {
		await using f = await openDelivery();
		const { controls: c, job, read } = await automatic(f);
		const end = acknowledged + 30000;
		let expires = end;
		c.reply = async (id) =>
			Response.json({
				id,
				model: "happywan",
				object: "generation.task",
				status: "in_progress",
				expires_at: expires / 1000,
			});
		await read(undefined, true);
		c.time += 15000;
		expires += 60000;
		await read();
		expect((await job()).expires_at).toBe(end);
		c.time = expiry === "later" ? end : end - 1;
		if (expiry === "later") {
			await read();
			expect(c.reads).toBe(2);
		}
		c.reply = async (id) =>
			Response.json({
				id,
				model: "happywan",
				object: "generation.task",
				status: "completed",
				expires_at: expiry === "later" ? expires / 1000 : undefined,
				result: { type: "video", data: [pairFiles] },
			});
		await read(undefined, true);
		expect(await job()).toMatchObject({ state: "completed", expires_at: end });
		expect(c.armed.flat()).toEqual(expiry === "later" ? [] : [2, 1]);
		const { id } = await job();
		const links = resultLinkStore(
			f.db,
			() => c.time,
			() => true,
		);
		const disclose = () =>
			f.db.use((db) =>
				db.transaction((tx) => links.disclose(tx, id, { position: 1, role: "primary" }), {
					behavior: "immediate",
				}),
			);
		if (expiry === "omitted") {
			expect(await disclose()).toMatchObject({ deadline: end });
			c.time = end;
		}
		expect(await disclose()).toBeNull();
	},
);

test("an automatic completion hands both positions to Save once", async () => {
	await using f = await openDelivery();
	const { controls: c, job, read } = await automatic(f);
	c.reply = async (id) =>
		Response.json({
			id,
			model: "happywan",
			object: "generation.task",
			status: "completed",
			result: { type: "video", data: [pairFiles] },
		});
	await read();
	expect((await job()).state).toBe("completed");
	c.time += 15000;
	await read();
	expect(c.reads).toBe(1);
	expect(c.armed).toEqual([[2, 1]]);
});

test.each(["disputed", "malformed"])("an active Refresh preserves a %s expiry", async (mode) => {
	await using f = await openDelivery();
	const { controls: c, job, read } = await automatic(f);
	const prior = mode === "disputed" ? acknowledged + 60000 : acknowledged + 60000.5;
	await f.db.use((db) => db.run(sql`UPDATE image_job SET expires_at=${prior}`));
	c.reply = async (id) => {
		if (mode === "disputed")
			await f.db.use((db) =>
				db.run(sql`INSERT INTO gallery_staging(job_id,media_position) SELECT id,0 FROM image_job`),
			);
		return Response.json({
			id,
			model: "happywan",
			object: "generation.task",
			status: "in_progress",
			expires_at: (acknowledged + 30000) / 1000,
		});
	};
	await read(undefined, true);
	expect(c.reads).toBe(1);
	expect(await job()).toMatchObject({ state: "running", expires_at: prior });
});
