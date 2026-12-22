import { expect, test } from "bun:test";
import { type SQL, sql } from "drizzle-orm";
import type { Installation, StudioDatabase } from "../../db/installation";
import { recordProviderStart, recordQueryHold } from "../../db/provider-gate";
import {
	acceptedTrial,
	addDraftMember,
	due,
	expectReserved,
	finished,
	key,
	limited,
	openDelivery,
	resultUrl,
	sentAt,
	stampedSuite,
	status,
	statusPath,
	task,
} from "./seedance-pro.fixture";
import type { TrialRead } from "./seedance-status";

const reported = JSON.stringify({ status: "reported", credits: "43" });

// Throw inside Drizzle after the callback, so the tentative writes really roll back.
// The fallback hold then runs through the same connection.
function rollbackAfterSend(
	db: Installation,
	sent: () => boolean,
	holds: { failFirst?: boolean; failSecond?: boolean },
): Installation {
	let injected = false;
	return {
		...db,
		use: async (work) => {
			if (injected && holds.failSecond) throw Error("second hold failed");
			return db.use(async (connection) => {
				const wrapped = Object.create(connection) as StudioDatabase;
				wrapped.transaction = (fn, options) =>
					connection.transaction(async (tx) => {
						const answer = await fn(tx);
						if (!sent()) return answer;
						if (options?.behavior !== "immediate") throw Error("Expected immediate transaction");
						if (!injected) {
							injected = true;
							throw Error("rollback after handoff");
						}
						if (holds.failFirst) {
							holds.failFirst = false;
							throw Error("first hold failed");
						}
						return answer;
					}, options);
				return work(wrapped);
			});
		},
	};
}

stampedSuite("Seedance Pro status", () => {
	test("a withdrawn completed reply spends a start and reserves the job until takeover", async () => {
		await using f = await openDelivery();
		const { job, current, control, read, starts, observations } = await acceptedTrial(f);
		control.reply = async () => {
			control.enabled = false;
			return finished();
		};
		control.time = due - 1;
		expect(await read()).toEqual({ later: due });
		control.time = due;
		expect(await read()).toBe("sent");
		expect(observations).toMatchObject([{ kind: "observed", state: "completed", resultUrl }]);
		expect(await starts()).toEqual([{ started: due }]);
		const held = await current();
		expectReserved(held, job);
		const results = await f.db.use((db) =>
			db.get(sql`SELECT (SELECT COUNT(*) FROM job_result_link)+(SELECT COUNT(*) FROM job_result_window)+
				(SELECT COUNT(*) FROM job_result_cutoff)+(SELECT COUNT(*) FROM gallery_image)+
				(SELECT COUNT(*) FROM gallery_original) AS count`),
		);
		expect(results).toEqual({ count: 0 });
		control.enabled = true;
		control.time = due + 9999;
		expect(await read(held)).toEqual({ later: due + 10_000 });
		control.time++;
		expect(await read(job)).toBe("refused");
		expect(await read(held)).toBe("sent");
		expectReserved(await current(), held, control.time);
		expect((await starts()).at(-1)).toEqual({ started: control.time });
		expect(f.calls).toEqual([statusPath, statusPath]);
	});

	test("provider holds and two ordinary starts block the read without moving its due time", async () => {
		await using f = await openDelivery();
		const { job, current, control, read, starts, next } = await acceptedTrial(f);
		await f.db.use((db) => recordQueryHold(db, "poyo", due + 100));
		expect(await read()).toEqual({ later: due + 100 });
		expect(await current()).toEqual(job);
		control.time += 100;
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				await recordProviderStart(tx, "poyo", "query", control.time);
				await recordProviderStart(tx, "poyo", "query", control.time + 50);
			}),
		);
		control.time += 999;
		expect(await read()).toEqual({ later: due + 1100 });
		expect(await current()).toEqual(job);
		control.time++;
		expect(await read()).toBe("sent");
		expect(await next()).toBe(control.time + 50);
		expect(await starts()).toEqual([
			{ started: due + 100 },
			{ started: due + 150 },
			{ started: control.time },
		]);
		expect(f.calls).toEqual([statusPath]);
	});

	test.each([false, true])(
		"a delayed read counts from its handoff, failed retime=%s",
		async (fail) => {
			await using f = await openDelivery();
			const { current, control, read, starts, next } = await acceptedTrial(f);
			control.credentialDelay = 800;
			control.beforeVeto = () => {
				control.credentialDelay = 0;
				control.time += 900;
			};
			if (fail)
				await f.db.use((db) =>
					db.run(
						sql`CREATE TRIGGER stop_retime BEFORE UPDATE OF started ON provider_start BEGIN SELECT RAISE(ABORT,'no'); END`,
					),
				);
			expect(await read()).toBe("sent");
			expect(f.calls).toEqual([statusPath]);
			expect(await current()).toMatchObject({
				state: "completed",
				read_token: null,
				updated_at: control.time,
			});
			expect(await starts()).toEqual([{ started: fail ? due + 800 : control.time }]);
			if (fail) await f.db.use((db) => db.run(sql`DROP TRIGGER stop_retime`));
			else
				await f.db.use((db) =>
					db.transaction((tx) => recordProviderStart(tx, "poyo", "query", control.time)),
				);
			await f.reopenInstallation();
			expect(await next(control.time + 101)).toBe(control.time + 1000);
		},
	);

	test("a veto at handoff rolls back the start and reservation, even at the pause boundary", async () => {
		await using f = await openDelivery();
		const { job, current, control, read, starts } = await acceptedTrial(f);
		const closes = sentAt + 600_000;
		const unsent = async (want: TrialRead) => {
			expect(await read()).toEqual(want);
			Object.assign(control, { enabled: true, closed: false, failClock: false });
			expect(await current()).toEqual(job);
			expect(await starts()).toEqual([]);
		};
		const retry = { later: due + 2000 };
		const vetoes: [() => unknown, TrialRead][] = [
			[() => Object.assign(control, { enabled: false }), "refused"],
			[() => Object.assign(control, { closed: true }), "refused"],
			[() => control.time--, retry],
			[() => Object.assign(control, { failClock: true }), retry],
			[() => (control.time += 5001), { later: due + 7001 }],
		];
		for (const [veto, want] of vetoes) {
			control.time = due;
			control.beforeVeto = () => void veto();
			await unsent(want);
		}
		control.beforeVeto = () => void control.time++;
		control.time = closes - 1;
		await unsent({ later: closes + 300_000 });
		control.time = closes;
		await unsent({ later: closes + 300_000 });
		expect(f.calls).toEqual([]);
		control.time = closes + 300_000;
		control.beforeVeto = () => {
			control.time += 5000;
		};
		expect(await read()).toBe("sent");
		expect(f.calls).toEqual([statusPath]);
	});

	test("a slow credential that crosses into the pause refuses before sending", async () => {
		await using f = await openDelivery();
		const { job, current, control, read, starts } = await acceptedTrial(f);
		control.time = sentAt + 599_999;
		control.credentialDelay = 1;
		expect(await read()).toEqual({ later: sentAt + 900_000 });
		expect(await current()).toEqual(job);
		expect(await starts()).toEqual([]);
		expect(f.calls).toEqual([]);
	});

	test("a refused fixture or unusable credential never spends a start", async () => {
		await using f = await openDelivery();
		const { job, current, control, read, starts, creds } = await acceptedTrial(f);
		const { revision } = job;
		expect(await read(job, { fixture: { enabled: () => true, request: () => null } })).toBe(
			"refused",
		);
		// Storage may recover, so the caller tries again. A missing or changed key ends the checks.
		await expect(
			read(job, { credential: () => Promise.reject(Error("unreadable")) }),
		).rejects.toThrow("unreadable");
		for (const credential of [
			async () => ({ key: "", revision }),
			async () => ({ key, revision: revision + 1 }),
			async () => ({ key, revision, origin: "https://api.toapis.com" }),
		])
			expect(await read(job, { credential })).toBe("refused");
		await creds.remove("poyo", false, control.time);
		expect(await read(job, { credential: async () => ({ key, revision }) })).toBe("refused");
		expect(await current()).toEqual(job);
		expect(await starts()).toEqual([]);
		expect(f.calls).toEqual([]);
	});

	test("a stale snapshot, changed row or invalid history never reaches the transport", async () => {
		await using f = await openDelivery();
		const { id, job, current, change, read, starts } = await acceptedTrial(f);
		let requests = 0;
		// The fake transport refuses a different task itself. Check the service refuses first.
		const fixture = {
			enabled: () => true,
			request: () => {
				requests++;
				return null;
			},
		};
		expect(await read({ ...job, next_read_at: due - 1 }, { fixture })).toBe("refused");
		const { contract } = job;
		const refusals: [SQL, SQL][] = [
			[sql`task_id='different'`, sql`task_id=${task}`],
			[sql`save_claimed_at=${due}`, sql`save_claimed_at=NULL`],
			[sql`link_expires_at=${due + 1000}`, sql`link_expires_at=NULL`],
			[sql`retry_state='done'`, sql`retry_state=NULL`],
			[sql`skipped='interrupted'`, sql`skipped=NULL`],
			[sql`rejection='quota'`, sql`rejection=NULL`],
			[sql`save_outcome='{"pairRemoved":null}'`, sql`save_outcome=NULL`],
			[sql`billing='{'`, sql`billing=NULL`],
			[sql`billing='null'`, sql`billing=NULL`],
			[sql`read_failures=-1`, sql`read_failures=0`],
			[sql`read_failures=0.1`, sql`read_failures=0`],
			[sql`contract='{}'`, sql`contract=${contract}`],
		];
		const refused = async () => {
			const snapshot = await current();
			expect(await read(snapshot, { fixture })).toBe("refused");
			expect(await current()).toEqual(snapshot);
		};
		for (const [set, undo] of refusals) {
			await change(set);
			await refused();
			await change(undo);
			expect(await current()).toEqual(job);
		}
		await addDraftMember(f, id);
		await refused();
		expect(requests).toBe(0);
		await f.db.use((db) => db.run(sql`DELETE FROM draft_member`));
		await f.db.use((db) =>
			db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},0)`),
		);
		await refused();
		expect(requests).toBe(0);
		await f.db.use((db) => db.run(sql`DELETE FROM gallery_staging`));
		// Restored, the same row does reach the transport.
		await read(await current(), { fixture });
		expect(requests).toBe(1);
		expect(await starts()).toEqual([]);
		expect(f.calls).toEqual([]);
	});

	test("a throttled read keeps its provider hold through withdrawal and restart", async () => {
		await using f = await openDelivery();
		const { current, change, control, read, next, observations } = await acceptedTrial(f);
		await change(sql`state='running',pause_reason='temporary',read_failures=1`);
		const before = await current();
		control.reply = async () => {
			control.enabled = false;
			control.closed = true;
			control.time--;
			return limited();
		};
		expect(await read(before)).toBe("sent");
		expect(observations).toMatchObject([{ kind: "temporary", limited: true, retryAfter: "90" }]);
		await f.reopenInstallation();
		expect(await next(due + 10_000)).toBe(due + 90_000);
		expectReserved(await current(), before);
		expect(f.calls).toEqual([statusPath]);
	});

	test.each([
		["a late limit", { time: 1500, reply: limited, held: 91_500 }],
		["a lost first hold", { time: -1, reply: limited, held: 90_000, failFirst: true }],
		["a completed reply", { time: -1, reply: finished, held: 1000 }],
	])("a rollback after handoff holds queries through %s", async (_name, mode) => {
		await using f = await openDelivery();
		const { job, current, control, creds, read, next, starts, observations } =
			await acceptedTrial(f);
		const { failFirst } = mode as { failFirst?: boolean };
		const sent = Promise.withResolvers<void>();
		const response = Promise.withResolvers<Response>();
		control.installation = rollbackAfterSend(f.db, () => f.calls.length === 1, { failFirst });
		control.beforeVeto = () => {
			control.time += 900;
		};
		control.reply = () => {
			sent.resolve();
			return response.promise;
		};
		let settled = false;
		const flight = read()
			.then(
				() => null,
				(error: Error) => error,
			)
			.finally(() => {
				settled = true;
			});
		const handed = due + 900;
		try {
			await Promise.race([sent.promise, flight]);
			expect(f.calls).toEqual([statusPath]);
			// This writer must finish while the provider reply is still pending.
			control.enabled = false;
			control.closed = true;
			await creds.remove("poyo", false, control.time);
			expect(await creds.credential("poyo", job.revision, "poyo-balance")).toBeNull();
			expect(settled).toBe(false);
			expect(await starts()).toEqual([]);
			expect(await current()).toEqual(job);
			expect(await next()).toBe(failFirst ? 0 : handed + 1000);
			control.time = handed + mode.time;
			response.resolve(mode.reply());
			expect((await flight)?.message).toContain("rollback after handoff");
			expect(observations).toHaveLength(1);
			await f.reopenInstallation();
			expect(await next(handed + 100)).toBe(handed + mode.held);
			expect(await current()).toEqual(job);
			expect(await starts()).toEqual([]);
		} finally {
			response.resolve(limited());
			await flight;
		}
	});

	test("the commit failure surfaces even when both holds fail", async () => {
		await using f = await openDelivery();
		const { control, read } = await acceptedTrial(f);
		control.installation = rollbackAfterSend(f.db, () => f.calls.length === 1, {
			failFirst: true,
			failSecond: true,
		});
		await expect(read()).rejects.toThrow("rollback after handoff");
		expect(f.calls).toEqual([statusPath]);
	});

	test("active replies advance the task and a failure closes its balance interval", async () => {
		await using f = await openDelivery();
		const { job, current, control, read } = await acceptedTrial(f);
		let row = job;
		for (const [incoming, state] of [
			["not_started", "waiting"],
			["running", "running"],
			["failed", "failed"],
		] as const) {
			const failed = state === "failed";
			control.reply = async () => status(incoming);
			expect(await read(row)).toBe("sent");
			const fresh = await current();
			expect(fresh).toMatchObject({
				state,
				read_token: null,
				read_failures: 0,
				pause_reason: null,
				next_read_at: control.time + 2000,
				updated_at: control.time,
				phase_changed_at: failed ? control.time : job.phase_changed_at,
				wallet_open: failed ? 0 : 1,
				wallet_after: null,
				completion_seen: 0,
				save_due: null,
				save_hold: null,
				save_outcome: null,
				billing: reported,
			});
			expect(fresh.video_observation_id).not.toBe(row.video_observation_id);
			row = fresh;
			control.time += 2000;
		}
		expect(await read(row)).toBe("refused");
		expect(f.calls).toEqual([statusPath, statusPath, statusPath]);
	});

	test("a limit delays the task and provider, then a crossed identity pauses only the task", async () => {
		await using f = await openDelivery();
		const { current, control, next, read } = await acceptedTrial(f);
		control.reply = async () => limited();
		expect(await read()).toBe("sent");
		const throttled = await current();
		expect(await next()).toBe(due + 90_000);
		expect(throttled).toMatchObject({
			state: "waiting",
			pause_reason: "temporary",
			read_token: null,
			read_failures: 1,
			next_read_at: due + 90_000,
		});
		control.time += 90_000;
		control.reply = async () => status("running", "wrong-task");
		expect(await read(throttled)).toBe("sent");
		expect(await next()).toBeLessThanOrEqual(control.time);
		const paused = await current();
		expect(paused).toMatchObject({
			state: "waiting",
			pause_reason: "unknown-status",
			read_token: null,
			read_failures: 0,
			billing: null,
		});
		control.time += 90_000;
		expect(await read(paused)).toBe("refused");
	});

	test.each([
		[401, "authorization"],
		[404, "missing-task"],
	])("HTTP %d pauses the task without a provider hold", async (code, reason) => {
		await using f = await openDelivery();
		const { current, control, next, read } = await acceptedTrial(f);
		control.reply = async () => Response.json({ code }, { status: code });
		expect(await read()).toBe("sent");
		expect(await current()).toMatchObject({
			state: "waiting",
			pause_reason: reason,
			read_token: null,
			billing: null,
		});
		expect(await next()).toBeLessThanOrEqual(control.time);
	});

	test("a lost reply backs off and an active reply keeps the original status deadline", async () => {
		await using f = await openDelivery();
		const { current, control, read } = await acceptedTrial(f);
		control.reply = () => Promise.reject(Error("lost"));
		expect(await read()).toBe("sent");
		const paused = await current();
		expect(paused).toMatchObject({
			pause_reason: "temporary",
			read_failures: 1,
			next_read_at: due + 4000,
		});
		const closes = sentAt + 600_000;
		control.time = closes - 1;
		control.reply = async () => {
			control.time += 50;
			return status("running");
		};
		expect(await read(paused)).toBe("sent");
		const fresh = await current();
		expect(fresh).toMatchObject({
			pause_reason: null,
			state: "running",
			read_failures: 0,
			updated_at: closes + 49,
			next_read_at: closes,
		});
		expect(await read(fresh)).toEqual({ later: closes + 300_000 });
	});

	type Late = Awaited<ReturnType<typeof acceptedTrial>> & {
		run: (statement: SQL) => Promise<unknown>;
	};
	const ignored: [string, (trial: Late) => unknown][] = [
		["a replaced reservation", ({ change }) => change(sql`read_token='changed'`)],
		["a recorded rejection", ({ change }) => change(sql`rejection='quota'`)],
		["a phase change", ({ change }) => change(sql`phase_changed_at=phase_changed_at+1`)],
		[
			"a replaced signing key",
			({ run }) => run(sql`UPDATE image_review_key SET secret=lower(hex(randomblob(32)))`),
		],
		[
			"a new key revision",
			({ run }) => run(sql`UPDATE provider_credential SET revision=revision+1`),
		],
		["key removal", ({ run }) => run(sql`DELETE FROM provider_credential`)],
		["withdrawal", ({ control }) => Object.assign(control, { enabled: false })],
		["shutdown", ({ control }) => Object.assign(control, { closed: true })],
		["a clock failure", ({ control }) => Object.assign(control, { failClock: true })],
		[
			"a takeover",
			async ({ control, read, current }) => {
				control.time += 10_000;
				control.reply = async () => status("failed");
				expect(await read(await current())).toBe("sent");
				expect((await current()).state).toBe("failed");
			},
		],
	];
	const settled: typeof ignored = [
		["a closed balance interval", ({ change }) => change(sql`wallet_open=0,wallet_overlap=1`)],
		[
			"an expired reservation",
			({ control }) => {
				control.time += 11_000;
			},
		],
	];
	test.each([
		...ignored.map(([name, alter]) => [name, "is ignored", alter] as const),
		...settled.map(([name, alter]) => [name, "still settles", alter] as const),
	])("a reply after %s %s", async (_name, outcome, alter) => {
		await using f = await openDelivery();
		const trial = await acceptedTrial(f);
		const { job, current, control, read } = trial;
		const ready = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		control.reply = async () => {
			ready.resolve();
			await release.promise;
			return status("running");
		};
		const pending = read();
		await ready.promise;
		expectReserved(await current(), job);
		try {
			await alter({ ...trial, run: (statement) => f.db.use((db) => db.run(statement)) });
		} finally {
			release.resolve();
		}
		const before = await current();
		expect(await pending).toBe("sent");
		expect(await current()).toEqual(
			outcome === "is ignored"
				? before
				: {
						...before,
						state: "running",
						updated_at: control.time,
						read_token: null,
						billing: reported,
						next_read_at: control.time + 2000,
					},
		);
	});

	test("a different key at settlement leaves the reservation", async () => {
		await using f = await openDelivery();
		const { job, current, control, read } = await acceptedTrial(f);
		control.reply = async () => status("running");
		let checks = 0;
		const credential = async () => ({
			key: ++checks === 2 ? "other" : key,
			revision: job.revision,
		});
		expect(await read(job, { credential })).toBe("sent");
		expect(checks).toBe(2);
		expectReserved(await current(), job);
	});

	test("withdrawal after the status write rolls it back", async () => {
		await using f = await openDelivery();
		const { job, current, control, read } = await acceptedTrial(f);
		control.reply = async () => status("running");
		let written = false;
		control.installation = {
			...f.db,
			use: (work) =>
				f.db.use((db) => {
					const wrapped = Object.create(db);
					const transaction: StudioDatabase["transaction"] = (fn, options) =>
						db.transaction((tx) => {
							const writer = Object.create(tx);
							writer.get = async (statement: SQL) => {
								const row = await tx.get(statement);
								if (
									!written &&
									(await tx.get(sql`SELECT 1 FROM image_job WHERE state='running'`))
								) {
									written = true;
									control.enabled = false;
								}
								return row;
							};
							return fn(writer);
						}, options);
					wrapped.transaction = transaction;
					return work(wrapped);
				}),
		};
		expect(await read()).toBe("sent");
		expect(written).toBe(true);
		expectReserved(await current(), job);
	});

	test.each([1, 2, 3, 4])(
		"a clock rollback at step %d after the reply settles nothing",
		async (step) => {
			await using f = await openDelivery();
			const { job, current, control, next, read } = await acceptedTrial(f);
			let steps = 0;
			let replied = false;
			control.reply = async () => {
				replied = true;
				return limited();
			};
			const now = () => (replied && ++steps === step ? due - 1 : due);
			expect(await read(job, { now })).toBe("sent");
			expect(steps).toBeGreaterThanOrEqual(step);
			expectReserved(await current(), job);
			expect(await next()).toBe(due + 90_000);
		},
	);
});
