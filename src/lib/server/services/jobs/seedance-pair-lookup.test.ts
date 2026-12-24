import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import type { PairSlot } from "../../db/pair-staging";
import { reviewSignerIn } from "../../db/review-signature";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { validSeedancePairAgreement } from "../queue/contracts/seedance-pair-claim";
import { claimOfflineSeedancePair } from "../queue/derived-video/seedance-pair-lock";
import { models, owner, storedReview } from "../queue/seedance-pair.fixture";
import { seedanceReadiness } from "./pair-handoff";
import { queryHolds } from "./query-holds";
import { lookupOfflineSeedancePair, pollOfflineSeedancePair } from "./seedance-pair-lookup";

const item = {
	url: "https://cdn.example.net/clip",
	last_frame_url: "https://cdn.example.net/frame",
};

async function setup(f: DeliveryFixture, model = models[0]) {
	const { id, fixture, click, job, record } = await storedReview(f, model);
	const controls = { time: now, enabled: true, posts: 0, reads: [] as string[] };
	const clock = () => controls.time;
	const claim = (respond: () => Response | Promise<Response> = () => Response.error()) =>
		claimOfflineSeedancePair(f.db, owner, click, {
			...fixture,
			now: clock,
			send: {
				enabled: () => true,
				respond() {
					controls.posts++;
					return respond();
				},
			},
		});
	const task = {
		id: "pair_task",
		object: "generation.task",
		model,
		client_business_id: `siluet-${id}`,
		status: "completed",
		progress: 100,
		billing: { status: "settled", credits: "5.5" },
		usage: { total_tokens: 123 },
		expires_at: now / 1000 + 300,
		result: { type: "video", data: [item] },
	};
	const holdQuery = queryHolds();
	const wakes: string[] = [];
	const timers = new Map<() => Promise<void>, number>();
	const tracker = seedanceReadiness(
		() => controls.enabled,
		clock,
		(run, delay) => {
			timers.set(run, controls.time + delay);
			return () => timers.delete(run);
		},
		(jobId) => wakes.push(jobId),
	);
	const slots = () =>
		f.db.use((db) =>
			db.all<PairSlot>(
				sql`SELECT m.position,m.generation,m.cause,m.due,m.tries,s.position AS rank
			FROM gallery_pair_member m JOIN gallery_staging s
			ON s.job_id=m.job_id AND s.media_position=m.position
			WHERE m.job_id=${id} ORDER BY s.position`,
			),
		);
	const read =
		(reader: typeof lookupOfflineSeedancePair) =>
		(reply: () => Response | Promise<Response> = () => Response.json(task), readTime = clock) =>
			reader(f.db, id, {
				enabled: () => controls.enabled,
				now: readTime,
				random: () => 0,
				committed: tracker.committed,
				holdQuery,
				respond(target) {
					controls.reads.push(target);
					return reply();
				},
			});
	const ranks = () =>
		f.db.use((db) => db.all(sql`SELECT media_position FROM gallery_staging ORDER BY position`));
	return {
		id,
		task,
		job,
		record,
		claim,
		wakes,
		timers,
		tracker,
		slots,
		lookup: read(lookupOfflineSeedancePair),
		poll: read(pollOfflineSeedancePair),
		controls,
		ranks,
	};
}

test.each(["lookup", "poll"] as const)(
	"only the first %s completion arms the two stored positions",
	async (mode) => {
		await using f = await openDelivery();
		const { id, task, claim, controls, lookup, poll, job, slots, tracker, timers, wakes } =
			await setup(f, mode === "lookup" ? models[1] : models[0]);
		if (mode === "poll")
			await claim(() => Response.json({ id: task.id, model: task.model, object: task.object }));
		else await claim();
		controls.time += 5000;
		const complete = mode === "poll" ? poll : lookup;
		await Promise.all([complete(), complete()]);
		const row = await job();
		if (!row) throw Error("No completed pair");
		const pending = await slots();
		expect(pending.map((m) => m.position)).toEqual([2, 1]);
		expect(wakes).toEqual([id]);
		expect([...timers.values()]).toEqual([task.expires_at * 1000]);
		for (const slot of pending) {
			expect(tracker.ready(row, slot, controls.time)).toBeTrue();
			expect(tracker.ready({ ...row, task_id: "other" }, slot, controls.time)).toBeFalse();
			expect(tracker.ready({ ...row, business_id: "other" }, slot, controls.time)).toBeFalse();
			expect(tracker.ready(row, { ...slot, generation: 2 }, controls.time)).toBeFalse();
		}
		controls.enabled = false;
		expect(tracker.ready(row, pending[0], controls.time)).toBeFalse();
		controls.enabled = true;
		controls.time = task.expires_at * 1000;
		for (const run of [...timers.keys()]) await run();
		expect(timers.size).toBe(0);
		for (const slot of pending) expect(tracker.ready(row, slot, controls.time - 1)).toBeFalse();
		expect(controls.posts).toBe(1);
		expect(controls.reads).toHaveLength(1);
	},
);

test("closing the offline tracker cancels a queued wake and rejects a late handoff", async () => {
	await using f = await openDelivery();
	const { claim, controls, lookup, tracker, timers, wakes } = await setup(f);
	const publish = tracker.committed;
	let armed = false;
	tracker.committed = (result) => {
		publish(result);
		armed = timers.size === 1;
		tracker.clear();
		publish(result);
	};
	await claim();
	controls.time += 5000;
	await lookup();
	expect(armed).toBeTrue();
	expect(wakes).toBeEmpty();
	expect(timers.size).toBe(0);
});

test("only the genuine handoff wakes the tracker, even on replay", async () => {
	await using f = await openDelivery();
	const { id, claim, controls, lookup, tracker, timers, wakes, slots } = await setup(f);
	const publish = tracker.committed;
	tracker.committed = (result) => {
		publish({ ...result, reply: { ...result.reply } });
		for (const change of [{ task_id: "other" }, { business_id: "other" }, { model: models[1] }])
			publish({ ...result, row: { ...result.row, ...change } });
		expect(timers.size).toBe(0);
		publish(result);
		publish(result);
	};
	await claim();
	controls.time += 5000;
	await lookup();
	expect(await slots()).toHaveLength(2);
	expect(timers.size).toBe(1);
	expect(wakes).toEqual([id]);
});

test.each([
	["held video", { ...item, format: "mov", fallback_url: "https://cdn.example.net/other" }, 2],
	["missing frame", { url: item.url, fallback_last_frame_url: item.last_frame_url }, 1],
] as const)("a %s leaves only the sibling primary ready", async (_, result, position) => {
	await using f = await openDelivery();
	const { task, claim, controls, lookup, job, slots, tracker, timers } = await setup(f);
	await claim();
	controls.time += 5000;
	await lookup(() => Response.json({ ...task, result: { type: "video", data: [result] } }));
	const row = await job();
	if (!row) throw Error("No completed pair");
	const pending = await slots();
	expect(pending.map((m) => m.position)).toEqual([position]);
	expect(tracker.ready(row, pending[0], controls.time)).toBeTrue();
	expect(
		tracker.ready(row, { ...pending[0], position: position === 1 ? 2 : 1 }, controls.time),
	).toBeFalse();
	tracker.clear();
	expect(timers.size).toBe(0);
	expect(tracker.ready(row, pending[0], controls.time)).toBeFalse();
});

test.each(models)(
	"%s attaches the matching business lookup and both positions once after restart",
	async (model) => {
		await using f = await openDelivery();
		const { id, task, job, claim, lookup, controls, ranks } = await setup(f, model);
		await claim();
		expect(await job()).toMatchObject({ state: "unknown", task_id: null });
		await f.reopenInstallation();
		controls.time += 60_000;
		await Promise.all([lookup(), lookup()]);
		const attached = await job();
		if (!attached) throw Error("No attached task");
		expect(attached).toMatchObject({
			state: "completed",
			task_id: task.id,
			completion_seen: 1,
			read_token: null,
			submission_recorded_at: controls.time,
			video_poll_deadline: controls.time + 600_000,
			video_progress: 100,
			expires_at: now + 300_000,
			pause_reason: null,
			save_due: null,
		});
		expect(JSON.parse(attached.billing ?? "{}")).toMatchObject({
			status: "settled",
			credits: "5.5",
			totalTokens: 123,
		});
		expect(validSeedancePairAgreement(attached, await f.db.use(reviewSignerIn))).toBeTrue();
		expect(JSON.stringify(attached)).not.toContain("cdn.example.net");
		expect(await ranks()).toEqual([{ media_position: 2 }, { media_position: 1 }]);
		controls.time += 60_000;
		await lookup();
		expect(await claim()).toEqual({ jobId: id, replay: true });
		expect(controls.reads).toEqual([`siluet-${id}`]);
		expect(controls.posts).toBe(1);
	},
);

test.each([
	["lookup", "match"],
	["receipt", "match"],
	["lookup", "conflict"],
	["receipt", "conflict"],
	["lookup", "miss"],
	["receipt", "miss"],
	["lookup", "unreadable"],
	["lookup", "unauthorized"],
	["receipt", "unauthorized"],
	["receipt", "refused"],
	["lookup", "refused after miss"],
	["lookup", "refused after rollback"],
	["lookup", "refused after key change"],
] as const)(
	"an interrupted Mini handoff attaches at most one task (%s first, %s)",
	async (first, result) => {
		await using f = await openDelivery();
		const { id, claim, controls, task, job, lookup, poll, ranks } = await setup(f, models[1]);
		const sent = Promise.withResolvers<void>();
		const receipt = Promise.withResolvers<Response>();
		const sending = claim(() => {
			sent.resolve();
			return receipt.promise;
		});
		await sent.promise;
		controls.time += 6_000;
		await lookup();
		expect(controls.reads).toBeEmpty();
		await imageJobStore(f.db).recover(controls.time);
		const started = Promise.withResolvers<void>();
		const status = Promise.withResolvers<Response>();
		const reading = lookup(() => {
			started.resolve();
			return status.promise;
		});
		await started.promise;
		const unauthorized = result === "unauthorized";
		const finishRead = async () => {
			status.resolve(
				unauthorized
					? new Response(null, { status: 401 })
					: result === "miss" || result === "refused after miss"
						? new Response(null, { status: 404 })
						: result === "unreadable"
							? new Response("Not JSON")
							: Response.json(task),
			);
			await reading;
		};
		const conflict = result === "conflict";
		const refused = result.startsWith("refused");
		const finishSend = async () => {
			if (refused) {
				receipt.resolve(Response.json({ error: { code: "invalid_request" } }, { status: 400 }));
				await sending;
				return;
			}
			receipt.resolve(
				Response.json({
					id: conflict ? "different" : task.id,
					model: task.model,
					object: task.object,
					client_business_id: task.client_business_id,
				}),
			);
			await sending;
		};
		const firstReply = ++controls.time;
		const lookupFirst = first === "lookup";
		const delivered = result === "match" || (lookupFirst && conflict);
		const attachedAt = lookupFirst && !delivered ? firstReply + 1 : firstReply;
		if (lookupFirst) await finishRead();
		else await finishSend();
		controls.time++;
		if (result === "refused after rollback") controls.time = now - 1;
		if (result === "refused after key change")
			await f.db.use((db) =>
				db.run(sql`UPDATE image_job SET pause_reason='credential-changed' WHERE id=${id}`),
			);
		if (lookupFirst) await finishSend();
		else await finishRead();
		if (refused) {
			const attached = lookupFirst && result !== "refused after miss";
			expect(await job()).toMatchObject({
				state: attached ? "completed" : "rejected",
				task_id: attached ? task.id : null,
				read_token: null,
				pause_reason:
					result === "refused after key change"
						? "credential-changed"
						: attached
							? "unknown-status"
							: null,
				billing: attached ? expect.stringContaining("settled") : null,
			});
			expect(await ranks()).toHaveLength(attached ? 2 : 0);
			expect(controls.posts).toBe(1);
			return;
		}
		expect(await job()).toMatchObject({
			task_id: conflict && !lookupFirst ? "different" : task.id,
			state: delivered ? "completed" : "waiting",
			submission_recorded_at: attachedAt,
			video_poll_deadline: attachedAt + 600_000,
			pause_reason: unauthorized ? "authorization" : conflict ? "unknown-status" : null,
			billing: delivered ? expect.stringContaining("settled") : null,
			expires_at: delivered ? now + 300_000 : null,
		});
		if (unauthorized) {
			controls.time += 60_000;
			await poll();
		}
		expect(await ranks()).toHaveLength(delivered ? 2 : 0);
		expect(controls.reads).toEqual([`siluet-${id}`]);
		expect(controls.posts).toBe(1);
	},
);

test("a delayed handoff cannot outlive its reserved lookup and cooldown", async () => {
	await using f = await openDelivery();
	const { claim, lookup, controls, job } = await setup(f);
	await claim();
	controls.time += 5_000;
	let ticks = 0;
	await lookup(undefined, () => (++ticks === 1 ? controls.time : now + 19_999));
	expect(controls.reads).toBeEmpty();
	expect((await job())?.read_token).toBeNull();
	controls.time = now + 20_000;
	await lookup();
	expect(controls.reads).toHaveLength(1);
	expect((await job())?.state).toBe("completed");
});

test("a miss, a conflicting echo and a rate limit preserve the uncertain claim and its cooldown", async () => {
	await using f = await openDelivery();
	const { task, job, claim, lookup, controls, ranks } = await setup(f);
	await claim();
	const contract = (await job())?.contract;
	controls.time += 5000;
	await lookup(() => new Response(null, { status: 404 }));
	expect(await job()).toMatchObject({
		state: "unknown",
		task_id: null,
		pause_reason: "missing-task",
	});
	await f.reopenInstallation();
	controls.time += 4999;
	await lookup();
	expect(controls.reads).toHaveLength(1);
	controls.time++;
	await lookup(() => Response.json({ ...task, client_business_id: "different" }));
	expect(await job()).toMatchObject({
		contract,
		state: "unknown",
		task_id: null,
		pause_reason: "unknown-status",
		billing: null,
		expires_at: null,
	});
	expect(await ranks()).toBeEmpty();
	controls.time += 5000;
	await lookup(() => {
		controls.enabled = false;
		return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
	});
	await f.reopenInstallation();
	controls.enabled = true;
	controls.time += 59999;
	await lookup();
	expect(controls.reads).toHaveLength(3);
	controls.time++;
	await lookup(() =>
		Response.json({ ...task, status: "in_progress", progress: 37, result: undefined }),
	);
	expect(await job()).toMatchObject({
		state: "running",
		video_progress: 37,
		task_id: task.id,
		video_poll_deadline: controls.time + 600_000,
		completion_seen: 0,
		pause_reason: null,
	});
	expect(await ranks()).toBeEmpty();
});

test.each(["listing", "signer", "provider", "clock", "key", "superseded"] as const)(
	"the lookup cannot attach after losing authority (%s)",
	async (reason) => {
		await using f = await openDelivery();
		const { claim, job, record, task, controls, ranks, lookup } = await setup(f);
		await claim();
		controls.time += 5000;
		const contract = (await job())?.contract;
		await lookup(async () => {
			switch (reason) {
				case "listing":
					await record(2, [models[1]]);
					break;
				case "signer":
					await f.db.use((db) =>
						db.run(sql`UPDATE image_review_key SET secret=lower(hex(randomblob(32)))`),
					);
					break;
				case "provider":
					controls.enabled = false;
					break;
				case "clock":
					controls.time--;
					break;
				case "key":
					await f.db.use((db) =>
						db.run(
							sql`UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'`,
						),
					);
					break;
				case "superseded":
					await f.db.use((db) => db.run(sql`UPDATE image_job SET read_token='another'`));
					break;
			}
			return Response.json(task);
		});
		expect(controls.reads).toHaveLength(1);
		expect(await job()).toMatchObject({
			contract,
			state: "unknown",
			task_id: null,
			completion_seen: 0,
			billing: null,
			expires_at: null,
		});
		expect(await ranks()).toBeEmpty();
	},
);

test("a failed second staging reservation rolls back the task seal, charge, expiry and both members", async () => {
	await using f = await openDelivery();
	const { claim, job, controls, lookup, ranks, task, timers, wakes } = await setup(f);
	await claim();
	controls.time += 5000;
	const contract = (await job())?.contract;
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER stop_clip BEFORE INSERT ON gallery_staging
		WHEN NEW.media_position=1 BEGIN SELECT RAISE(IGNORE); END`),
	);
	await expect(lookup()).rejects.toThrow("Pair staging position was not recorded");
	expect(await job()).toMatchObject({
		contract,
		state: "unknown",
		task_id: null,
		billing: null,
		expires_at: null,
		completion_seen: 0,
	});
	expect(await ranks()).toBeEmpty();
	expect(timers.size).toBe(0);
	expect(wakes).toBeEmpty();
	expect(await f.db.use((db) => db.all(sql`SELECT position FROM gallery_pair_member`))).toBeEmpty();
	await f.db.use((db) => db.run(sql`DROP TRIGGER stop_clip`));
	controls.time += 15000;
	await lookup(() =>
		Response.json({
			...task,
			result: { type: "video", data: [{ last_frame_url: item.last_frame_url }] },
		}),
	);
	expect(await ranks()).toEqual([{ media_position: 2 }]);
});

test("the stored business ID, readable key and query limits must still hold before handoff", async () => {
	await using f = await openDelivery();
	const { id, claim, controls, lookup, job } = await setup(f);
	await claim();
	controls.time += 5_000;
	await f.db.use((db) => db.run(sql`UPDATE image_job SET business_id='other'`));
	await lookup();
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE image_job SET business_id=${`siluet-${id}`}`);
		await db.run(sql`CREATE TRIGGER hold_pair_query AFTER UPDATE OF read_token ON image_job
			WHEN NEW.read_token IS NOT NULL BEGIN
			UPDATE provider_gate SET query_after=NEW.created_at+90000 WHERE provider='toapis'; END`);
	});
	await lookup();
	expect((await job())?.read_token).toBeNull();
	await f.db.use(async (db) => {
		await db.run(sql`DROP TRIGGER hold_pair_query`);
		await db.run(
			sql`UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'`,
		);
	});
	controls.time += 90_000;
	await lookup();
	expect(controls.reads).toBeEmpty();
	expect(
		await f.db.use((db) => db.all(sql`SELECT 1 FROM provider_start WHERE kind='query'`)),
	).toBeEmpty();
});

test.each(["key", "job", "ownership"] as const)(
	"a change to %s at the last staging write rolls back the attachment",
	async (change) => {
		await using f = await openDelivery();
		const { claim, controls, lookup, job, ranks, timers, wakes } = await setup(f);
		await claim();
		controls.time += 5_000;
		const action = {
			key: sql`UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'`,
			job: sql`UPDATE image_job SET video_progress=42 WHERE id=NEW.job_id`,
			ownership: sql`INSERT INTO gallery_original_removal(job_id,revision) VALUES(NEW.job_id,'0123456789abcdef0123456789abcdef')`,
		} as const;
		await f.db.use((db) =>
			db.run(sql`CREATE TRIGGER dispute AFTER INSERT ON gallery_staging
		WHEN NEW.media_position=1 BEGIN ${action[change]}; END`),
		);
		if (change === "ownership")
			await expect(lookup()).rejects.toThrow("Pair staging lost Gallery ownership");
		else await lookup();
		expect(controls.reads).toHaveLength(1);
		expect((await job())?.task_id).toBeNull();
		expect(await ranks()).toBeEmpty();
		expect(timers.size).toBe(0);
		expect(wakes).toBeEmpty();
	},
);

test("a failed lookup result attaches the refund without scheduling either file", async () => {
	await using f = await openDelivery();
	const { id, claim, controls, lookup, task, job, ranks, timers, wakes } = await setup(f);
	await claim();
	controls.time += 5000;
	await lookup(() =>
		Response.json({
			...task,
			status: "failed",
			result: undefined,
			billing: { status: "refunded", credits: "0", cost_usd: "0" },
		}),
	);
	expect(await job()).toMatchObject({
		state: "failed",
		task_id: task.id,
		billing: expect.stringContaining("refunded"),
		expires_at: null,
	});
	expect(await ranks()).toBeEmpty();
	expect(await claim()).toEqual({ jobId: id, replay: true });
	expect(controls.posts).toBe(1);
	expect(timers.size).toBe(0);
	expect(wakes).toBeEmpty();
});

test("an ambiguous Fast result attaches the charge but grants neither file", async () => {
	await using f = await openDelivery();
	const { task, claim, controls, lookup, job, ranks, timers, wakes } = await setup(f);
	await claim();
	controls.time += 5_000;
	await lookup(() => Response.json({ ...task, result: { type: "video", data: [item, item] } }));
	expect(await job()).toMatchObject({
		task_id: task.id,
		state: "completed",
		billing: expect.stringContaining("settled"),
	});
	expect(await ranks()).toBeEmpty();
	expect(timers.size).toBe(0);
	expect(wakes).toBeEmpty();
	expect(
		await f.db.use((db) =>
			db.all(sql`SELECT position,hold FROM gallery_pair_member ORDER BY position`),
		),
	).toEqual([
		{ position: 1, hold: "unsupported" },
		{ position: 2, hold: "unsupported" },
	]);
});

test.each(models)("%s polls its attached task through first completion only", async (model) => {
	await using f = await openDelivery();
	const { task, claim, controls, job, lookup, poll, ranks, timers } = await setup(f, model);
	const { id, object, client_business_id } = task;
	const receipt = { id, object, model, client_business_id };
	const running = { ...receipt, status: "in_progress", progress: 35, expires_at: now / 1000 + 120 };
	const direct = model === "seedance-2-fast";
	if (direct) await claim(() => Response.json(receipt));
	else {
		await claim();
		controls.time += 5000;
		await poll();
		expect(controls.reads).toBeEmpty();
		await lookup(() => Response.json(running));
	}
	const attached = await job();
	expect(attached?.state).toBe(direct ? "waiting" : "running");
	await f.reopenInstallation();
	controls.time += 4999;
	await poll();
	controls.time++;
	await Promise.all([poll(() => Response.json(running)), poll(() => Response.json(running))]);
	const wait = direct ? 5000 : 10000;
	expect(await job()).toMatchObject({
		state: "running",
		video_progress: 35,
		next_read_at: controls.time + wait,
		expires_at: now + 120000,
	});
	controls.time += wait;
	await poll(() => Response.json({ ...task, client_business_id: undefined }));
	expect(await job()).toMatchObject({
		task_id: id,
		state: "completed",
		completion_seen: 1,
		contract: attached?.contract,
		pause_reason: null,
		submission_recorded_at: attached?.submission_recorded_at,
		video_poll_deadline: attached?.video_poll_deadline,
		video_progress: 100,
		billing: expect.stringContaining("settled"),
		expires_at: now + 120000,
		read_token: null,
		save_due: null,
	});
	expect(await ranks()).toEqual([{ media_position: 2 }, { media_position: 1 }]);
	expect([...timers.values()]).toEqual([now + 120000]);
	controls.time += 20000;
	await poll();
	expect(controls.reads).toEqual(direct ? [id, id] : [client_business_id, id, id]);
	expect(controls.posts).toBe(1);
});

test("a Seedance poll must start in its reserved span, but the reply may arrive later", async () => {
	await using f = await openDelivery();
	const { task, claim, controls, poll, job } = await setup(f);
	const { id, model, object } = task;
	await claim(() => Response.json({ id, model, object }));
	const close = now + 600_000;
	controls.time = close - 1;
	let ticks = 0;
	await poll(undefined, () => (++ticks === 3 ? close : controls.time));
	expect(controls.reads).toBeEmpty();
	expect((await job())?.read_token).toBeNull();
	expect(
		await f.db.use((db) => db.all(sql`SELECT 1 FROM provider_start WHERE kind='query'`)),
	).toBeEmpty();
	await poll(() => {
		controls.time = close + 1;
		return Response.json({ id, model, object, status: "in_progress" });
	});
	expect(await job()).toMatchObject({ state: "running", next_read_at: close });
	controls.time = close + 299_999;
	await poll();
	expect(controls.reads).toEqual([id]);
	controls.time++;
	await poll(() => new Response(null, { status: 429, headers: { "retry-after": "360" } }));
	expect(await job()).toMatchObject({
		pause_reason: "temporary",
		next_read_at: controls.time + 360_000,
	});
	controls.time += 360_000;
	await poll();
	expect(controls.reads).toEqual([id, id]);
	controls.time = close + 900_000;
	await poll(() => Response.json({ id, model, object, status: "in_progress" }));
	expect(controls.reads).toEqual([id, id, id]);
	expect(await job()).toMatchObject({ pause_reason: null, read_failures: 0 });
});

test("a completion arriving at the earlier task expiry settles billing but arms neither file", async () => {
	await using f = await openDelivery();
	const { task, claim, controls, job, poll, ranks, timers, wakes } = await setup(f);
	const { id, model, object } = task;
	await claim(() => Response.json({ id, model, object }));
	controls.time += 5000;
	await poll(() =>
		Response.json({ id, model, object, status: "in_progress", expires_at: now / 1000 + 20 }),
	);
	await f.reopenInstallation();
	controls.time = now + 19_999;
	await poll(() => {
		controls.time++;
		return Response.json(task);
	});
	expect(await job()).toMatchObject({
		state: "completed",
		expires_at: now + 20_000,
		billing: expect.stringContaining("settled"),
	});
	expect(await ranks()).toBeEmpty();
	expect(timers.size).toBe(0);
	expect(wakes).toBeEmpty();
});

test("a conflicting status echo pauses the attached task before settlement", async () => {
	await using f = await openDelivery();
	const { task, claim, controls, job, poll, ranks } = await setup(f);
	const { id, model, object } = task;
	await claim(() => Response.json({ id, model, object }));
	controls.time += 5000;
	await poll(() => Response.json({ ...task, client_business_id: "different" }));
	expect(await job()).toMatchObject({
		task_id: id,
		state: "waiting",
		pause_reason: "unknown-status",
		billing: null,
	});
	controls.time += 20_000;
	await poll();
	expect(controls.reads).toEqual([id]);
	expect(await ranks()).toBeEmpty();
});

test.each(["during poll", "after denial"])(
	"a late conflicting receipt preserves the attached task (%s)",
	async (phase) => {
		await using f = await openDelivery();
		const { task, claim, controls, job, lookup, poll, ranks } = await setup(f);
		const sent = Promise.withResolvers<void>();
		const receipt = Promise.withResolvers<Response>();
		const sending = claim(() => {
			sent.resolve();
			return receipt.promise;
		});
		await sent.promise;
		controls.time += 6000;
		await imageJobStore(f.db).recover(controls.time);
		const { id, model, object, client_business_id } = task;
		await lookup(() =>
			Response.json({ id, model, object, client_business_id, status: "in_progress" }),
		);
		controls.time += 5000;
		const conflict = async () => {
			receipt.resolve(Response.json({ id: "other", model, object, client_business_id }));
			await sending;
		};
		if (phase === "after denial") {
			await poll(() => new Response(null, { status: 401 }));
			await conflict();
		} else {
			await poll(async () => {
				await conflict();
				return Response.json(task);
			});
		}
		expect(controls.reads).toEqual([client_business_id, id]);
		expect(await job()).toMatchObject({
			task_id: id,
			state: "running",
			pause_reason: phase === "after denial" ? "authorization" : "unknown-status",
			completion_seen: 0,
		});
		expect(await ranks()).toBeEmpty();
	},
);

test.each(["poll", "lookup"])(
	"a Gallery conflict during %s preserves the charge and freezes Save",
	async (mode) => {
		await using f = await openDelivery();
		const { id, task, controls, claim, job, poll, lookup, ranks, timers, wakes } = await setup(f);
		if (mode === "poll")
			await claim(() => Response.json({ id: task.id, model: task.model, object: task.object }));
		else await claim();
		controls.time += 5000;
		await (mode === "poll" ? poll : lookup)(async () => {
			await f.db.use((db) => db.run(sql`UPDATE image_job SET save_tries=1 WHERE id=${id}`));
			return Response.json(task);
		});
		expect(await job()).toMatchObject({
			state: "completed",
			task_id: task.id,
			billing: expect.stringContaining("settled"),
			expires_at: null,
			save_tries: 1,
			read_token: null,
		});
		expect(await ranks()).toBeEmpty();
		expect(timers.size).toBe(0);
		expect(wakes).toBeEmpty();
		expect(await f.db.use((db) => db.all(sql`SELECT * FROM gallery_pair_member`))).toBeEmpty();
	},
);
