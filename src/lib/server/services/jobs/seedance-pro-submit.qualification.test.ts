import { expect, test } from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { seedancePreloadReady } from "../../../../../tests/fixtures/seedance-preload";
import { withSeedanceRequest } from "../../../../../tests/fixtures/seedance-request";
import { imageJobStore } from "../../db/image-job-store";
import type { providerStore } from "../../db/provider-store";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import {
	acknowledged,
	addDraftMember,
	balance,
	balancePath,
	claimTrial,
	created,
	key,
	limited,
	model,
	openDelivery,
	proTarget,
	sentAt,
	stampedSuite,
	submitPath,
	task,
	trackJobs,
	wire,
	withJobs,
} from "./seedance-pro.fixture";

type Creds = ReturnType<typeof providerStore>;
type Credential = Awaited<ReturnType<Creds["credential"]>>;
type Read = () => Promise<Credential>;
type Stage = "opening" | "final" | "other";

/** Written independently of the request builder, in wire order. */
const wireBody = (duration: number) =>
	`{"model":"seedance-1.0-pro","input":{"prompt":"harbour","duration":${duration},"resolution":"1080p","enable_safety_checker":false}}`;

/** One claimed trial with a hook at each boundary the submission crosses. */
async function submission(f: DeliveryFixture, duration = 5) {
	const trial = await claimTrial(f, duration);
	const control = {
		time: sentAt,
		enabled: true,
		target: trial.target,
		proof: trial.proof as string | undefined,
		now: (): number => control.time,
		balance: async () => balance(),
		post: async () => acknowledged(),
		accepts: (_path: string) => true,
		handoff: (_path: string) => {},
		credential: (read: Read, _stage: Stage) => read(),
	};
	const bodies: unknown[] = [];
	wire.send = async (url, init) => {
		f.calls.push(new URL(url).pathname);
		if (init.method === "GET") return control.balance();
		bodies.push(init.body);
		return control.post();
	};
	const starts = () =>
		f.db.use((db) =>
			db.all<{ started: number }>(sql`SELECT started FROM provider_start WHERE kind='submit'`),
		);
	let checks = 0;
	const credential: Creds["credential"] = async (...args) => {
		checks++;
		// Check two precedes the opening balance. Only the last one follows the reserved start.
		const stage = (await args[4]?.get(sql`SELECT 1 FROM provider_start WHERE kind='submit'`))
			? "final"
			: checks === 2
				? "opening"
				: "other";
		return control.credential(() => trial.creds.credential(...args), stage);
	};
	const jobs = trackJobs(
		f,
		() => control.now(),
		{
			enabled: () => control.enabled && seedancePreloadReady(),
			request: (invoke, allow) => {
				const path = f.calls.length ? submitPath : balancePath;
				if (!control.accepts(path)) return null;
				return withSeedanceRequest(invoke, () => {
					control.handoff(path);
					return allow();
				});
			},
		},
		{ ...trial.creds, credential },
	);
	const dispatch = () => jobs.dispatchVideo(trial.id, key, control.target, control.proof);
	/** Reopen the studio and let ordinary Jobs recover whatever was left behind. */
	const restart = async () => {
		await jobs.close();
		await f.reopenInstallation();
		await withJobs(
			trackJobs(f, () => sentAt + 5000),
			(resumed) => resumed.resume(),
		);
		return trial.current();
	};
	/** Whether this trial's unresolved charge overlaps the next Poyo.ai job. */
	const overlapsNext = async () => {
		const next = crypto.randomUUID();
		await f.db.use((db) =>
			db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline,operation)
				VALUES(${next},'binding','poyo',2,'{}','submitting',${sentAt},${model},${sentAt + 300_000},'text-to-video')`),
		);
		const store = imageJobStore(f.db);
		await store.beginDispatch(next, "poyo", sentAt + 100);
		return !!(await store.get(next))?.wallet_overlap;
	};
	return { ...trial, control, bodies, jobs, starts, dispatch, restart, overlapsNext };
}
type Submission = Awaited<ReturnType<typeof submission>>;
type Arrange = (s: Submission, f: DeliveryFixture) => unknown;

const interrupted = { state: "rejected", skipped: "interrupted", wallet_open: 0 };
const unreadable = () => Promise.reject(Error("unreadable"));

stampedSuite("Seedance Pro submission", () => {
	const beforeBalance: [string, Arrange][] = [
		["missing proof", ({ control }) => Object.assign(control, { proof: undefined })],
		["withdrawn fixture", ({ control }) => Object.assign(control, { enabled: false })],
		["refused transport", ({ control }) => Object.assign(control, { accepts: () => false })],
		[
			"unreadable credential",
			({ control }) =>
				Object.assign(control, {
					credential: (read: Read, stage: Stage) => (stage === "opening" ? unreadable() : read()),
				}),
		],
		[
			"shutdown at handoff",
			({ control, jobs }) => Object.assign(control, { handoff: () => void jobs.close() }),
		],
		["draft membership", ({ id }, f) => addDraftMember(f, id)],
		["batched job", ({ change }) => change(sql`batch_id='batch'`)],
		[
			"signed request for another size",
			({ control, prove }) => {
				control.target = proTarget(5, "720p");
				control.proof = prove(control.target);
			},
		],
	];
	test.each(beforeBalance)("%s stops before the opening balance", async (_name, arrange) => {
		await using f = await openDelivery();
		const s = await submission(f);
		await arrange(s, f);
		await withJobs(s.jobs, s.dispatch);
		expect(f.calls).toEqual([]);
		expect(await s.starts()).toEqual([]);
		expect(await s.current()).toMatchObject(interrupted);
	});

	test("a stamped archive without the trial transport never uses the ordinary one", async () => {
		await using f = await openDelivery();
		const { id, target, proof, current } = await claimTrial(f);
		await withJobs(
			trackJobs(f, () => sentAt),
			(jobs) => jobs.dispatchVideo(id, key, target, proof),
		);
		expect(f.calls).toEqual([]);
		expect(await current()).toMatchObject(interrupted);
	});

	const atPost = (change: (s: Submission) => void): Arrange => {
		return (s) =>
			Object.assign(s.control, { handoff: (path: string) => path === submitPath && change(s) });
	};
	const beforePost: [string, Arrange][] = [
		[
			"key removed during the balance",
			({ control, creds }) =>
				Object.assign(control, {
					balance: async () => {
						await creds.remove("poyo", false, control.time);
						return balance();
					},
				}),
		],
		[
			"pair staging added during the balance",
			({ id, control }, f) =>
				Object.assign(control, {
					balance: async () => {
						await f.db.use((db) =>
							db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},1)`),
						);
						return balance();
					},
				}),
		],
		[
			"clock rollback during the balance",
			({ control }) =>
				Object.assign(control, {
					balance: async () => {
						control.time--;
						return balance();
					},
				}),
		],
		[
			"refused transport",
			({ control }) => Object.assign(control, { accepts: (path: string) => path !== submitPath }),
		],
		["shutdown at handoff", atPost(({ jobs }) => void jobs.close())],
		["withdrawal at handoff", atPost(({ control }) => Object.assign(control, { enabled: false }))],
		["clock rollback at handoff", atPost(({ control }) => void control.time--)],
		[
			"unreadable final credential",
			({ control }) =>
				Object.assign(control, {
					credential: (read: Read, stage: Stage) => (stage === "final" ? unreadable() : read()),
				}),
		],
		[
			"different final key",
			({ control }) =>
				Object.assign(control, {
					credential: async (read: Read, stage: Stage) => {
						const value = await read();
						return value && stage === "final" ? { ...value, key: "other" } : value;
					},
				}),
		],
		[
			"replaced credential file",
			({ control }, f) =>
				Object.assign(control, {
					credential: async (read: Read, stage: Stage) => {
						if (stage === "final")
							await Bun.write(
								join(f.db.directory, "provider-credentials.key"),
								crypto.getRandomValues(new Uint8Array(32)),
							);
						return read();
					},
				}),
		],
	];
	test.each(beforePost)("%s withdraws the unsent start", async (_name, arrange) => {
		await using f = await openDelivery();
		const s = await submission(f);
		await arrange(s, f);
		await withJobs(s.jobs, s.dispatch);
		expect(f.calls).toEqual([balancePath]);
		expect(await s.starts()).toEqual([]);
		expect(await s.current()).toMatchObject(interrupted);
	});

	const fillStarts = (f: DeliveryFixture, count: number) =>
		f.db.use(async (db) => {
			for (let i = 0; i < count; i++)
				await db.run(
					sql`INSERT INTO provider_start(provider,kind,started) VALUES('poyo','submit',${sentAt})`,
				);
		});
	test("a full provider window refuses the submission without adding a start", async () => {
		await using f = await openDelivery();
		const s = await submission(f);
		await fillStarts(f, 20);
		await withJobs(s.jobs, s.dispatch);
		expect(f.calls).toEqual([balancePath]);
		expect(await s.starts()).toHaveLength(20);
		expect(await s.current()).toMatchObject({ ...interrupted, skipped: "cooldown" });
	});

	test.each([
		["dispatch", []],
		["the balance is recorded", [balancePath]],
	])("a clock that slips back while %s keeps the latest time", async (_name, calls) => {
		await using f = await openDelivery();
		const s = await submission(f);
		let reads = 0;
		s.control.now = () => {
			if (f.calls.length < calls.length) return sentAt;
			reads++;
			return sentAt + (reads === 1 ? 0 : reads === 2 ? 10 : 5);
		};
		await withJobs(s.jobs, s.dispatch);
		expect(f.calls).toEqual(calls);
		expect(await s.starts()).toEqual([]);
		expect(await s.current()).toMatchObject({
			...interrupted,
			updated_at: sentAt + 10,
			submission_recorded_at: sentAt + 10,
			phase_changed_at: sentAt + 10,
			wallet_before: null,
			wallet_before_at: null,
		});
	});

	test("a clock that slips back for one reading still blocks the paid request", async () => {
		await using f = await openDelivery();
		const s = await submission(f);
		let reads = 0;
		s.control.now = () => (f.calls.length && ++reads === 1 ? sentAt - 1 : sentAt);
		await withJobs(s.jobs, s.dispatch);
		expect(f.calls).toEqual([balancePath]);
		expect(await s.starts()).toEqual([]);
		expect(await s.current()).toMatchObject(interrupted);
	});

	test.each([-1, created - 1])(
		"an invalid start time %d leaves the claim unsent, also after a restart",
		async (at) => {
			await using f = await openDelivery();
			const s = await submission(f);
			s.control.time = at;
			await withJobs(s.jobs, async () => {
				await s.dispatch();
				expect(await s.current()).toMatchObject({ dispatch_started_at: null });
				expect(await s.starts()).toEqual([]);
				expect(await s.overlapsNext()).toBe(false);
				expect(await s.restart()).toMatchObject(interrupted);
			});
			expect(f.calls).toEqual([]);
		},
	);

	const rejected = () =>
		Response.json(
			{ code: 402, error: { type: "insufficient_credits_error", message: "empty" } },
			{ status: 402 },
		);
	const lost = () => Promise.reject(Error("lost"));
	const accepted = { state: "waiting", task_id: task, wallet_open: 1 };
	const uncertain = { state: "unknown", wallet_open: 1 };
	const quota = { state: "rejected", wallet_open: 0, rejection: "quota", wallet_after: null };
	const reply = (post: () => Response | Promise<never>, late = false): Arrange => {
		return ({ control }) =>
			Object.assign(control, {
				post: async () => {
					if (late) control.time--;
					return post();
				},
			});
	};
	const delayed = atPost(({ control }) => {
		control.time += 900;
	});
	type Sent = { row: object; overlaps: boolean; at?: number; start?: number; held?: boolean };
	const sent: [string, Arrange, Sent][] = [
		["accepted reply", () => {}, { row: accepted, overlaps: true }],
		["rejected reply", reply(rejected), { row: quota, overlaps: false }],
		["lost reply", reply(lost), { row: uncertain, overlaps: true }],
		["throttled reply", reply(limited), { row: uncertain, overlaps: true, held: true }],
		[
			"accepted reply after a clock rollback",
			reply(acknowledged, true),
			{ row: accepted, overlaps: true },
		],
		[
			"rejected reply after a clock rollback",
			reply(rejected, true),
			{ row: quota, overlaps: false },
		],
		[
			"throttled reply after a clock rollback",
			reply(limited, true),
			{ row: uncertain, overlaps: true, held: true },
		],
		[
			"lost opening balance",
			({ control }) => Object.assign(control, { balance: lost }),
			{ row: { ...accepted, wallet_before: null }, overlaps: true },
		],
		["delayed handoff", delayed, { row: accepted, overlaps: true, at: sentAt + 900 }],
		[
			"delayed handoff whose start cannot move",
			async (s, f) => {
				await delayed(s, f);
				await f.db.use((db) =>
					db.run(
						sql`CREATE TRIGGER no_update BEFORE UPDATE OF started ON provider_start BEGIN SELECT RAISE(ABORT,'no'); END`,
					),
				);
			},
			{ row: accepted, overlaps: true, at: sentAt + 900, start: sentAt },
		],
	];
	test.each(sent)(
		"%s keeps one start and settles the signed receipt",
		async (_name, arrange, want) => {
			await using f = await openDelivery();
			const s = await submission(f);
			await arrange(s, f);
			const { at = sentAt, start = at } = want;
			await withJobs(s.jobs, async () => {
				await s.dispatch();
				// Only an accepted task gets a first check.
				const armed = "task_id" in want.row ? ["schedule"] : [];
				expect(f.calls).toEqual([balancePath, submitPath, ...armed]);
				expect(s.bodies).toEqual([wireBody(5)]);
				expect(await s.starts()).toEqual([{ started: start }]);
				expect(await s.current()).toMatchObject({
					wallet_before: "5",
					submission_recorded_at: at,
					...want.row,
				});
				const gate = await f.db.use((db) =>
					db.get<{ submit_after: number }>(
						sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
					),
				);
				expect(gate?.submit_after === sentAt + 90_000).toBe(!!want.held);
				expect(await s.overlapsNext()).toBe(want.overlaps);
			});
		},
	);

	test("a 10 second trial takes the last free start and stays idle without the trial transport", async () => {
		await using f = await openDelivery();
		const s = await submission(f, 10);
		await fillStarts(f, 19);
		await withJobs(s.jobs, async () => {
			await s.dispatch();
			expect(s.bodies).toEqual([wireBody(10)]);
			expect(await s.starts()).toHaveLength(20);
			expect(await s.restart()).toMatchObject({ ...accepted, read_token: null });
		});
		expect(f.calls).toEqual([balancePath, submitPath, "schedule"]);
	});

	test.each(["key removal", "shutdown"])(
		"%s cannot lose a reply already in flight",
		async (change) => {
			await using f = await openDelivery();
			const s = await submission(f);
			const posted = Promise.withResolvers<void>();
			const response = Promise.withResolvers<Response>();
			s.control.post = () => {
				posted.resolve();
				return response.promise;
			};
			await withJobs(s.jobs, async () => {
				const flight = s.dispatch();
				let closing: Promise<unknown> | undefined;
				try {
					await Promise.race([posted.promise, flight]);
					expect(f.calls).toEqual([balancePath, submitPath]);
					expect((await s.current()).state).toBe("submitting");
					if (change === "shutdown") closing = s.jobs.close();
					else {
						// Removal must not wait for the reply.
						await s.creds.remove("poyo", false, s.control.time);
						expect(await s.creds.credential("poyo", 2, "poyo-balance")).toBeNull();
					}
				} finally {
					response.resolve(acknowledged());
					await flight;
					await closing;
				}
				expect(await s.current()).toMatchObject(accepted);
				expect(await s.starts()).toHaveLength(1);
			});
		},
	);

	test("a key removal queued at the final check waits until the request is sent", async () => {
		await using f = await openDelivery();
		const s = await submission(f);
		const order: string[] = [];
		let removal: Promise<unknown> | undefined;
		s.control.credential = (read, stage) => {
			if (stage === "final")
				removal = s.creds
					.remove("poyo", false, s.control.time)
					.then(() => void order.push("removed"));
			return read();
		};
		s.control.post = async () => {
			order.push("sent");
			return acknowledged();
		};
		await withJobs(s.jobs, s.dispatch);
		await removal;
		expect(order).toEqual(["sent", "removed"]);
		expect(await s.current()).toMatchObject(accepted);
	});

	test("a start that cannot be withdrawn is kept and recovered without another request", async () => {
		await using f = await openDelivery();
		const s = await submission(f);
		s.control.credential = (read, stage) => (stage === "final" ? unreadable() : read());
		await f.db.use((db) =>
			db.run(
				sql`CREATE TRIGGER no_undo BEFORE DELETE ON provider_start BEGIN SELECT RAISE(ABORT,'no'); END`,
			),
		);
		await withJobs(s.jobs, async () => {
			await expect(s.dispatch()).rejects.toThrow();
			expect(await s.starts()).toHaveLength(1);
			await f.db.use((db) => db.run(sql`DROP TRIGGER no_undo`));
			expect((await s.restart()).state).toBe("unknown");
		});
		expect(f.calls).toEqual([balancePath]);
	});
});
