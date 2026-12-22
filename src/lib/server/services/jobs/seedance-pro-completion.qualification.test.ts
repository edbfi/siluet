import { expect, test } from "bun:test";
import { type SQL, sql } from "drizzle-orm";
import { currentOriginal } from "../../db/gallery-original";
import type { StudioDatabase } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import type { TaskObservation } from "../../providers/image-job";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import {
	acceptedTrial,
	clip,
	day,
	due,
	expectReserved,
	finished,
	openDelivery,
	type Reader,
	resultUrl,
	sentAt,
	stampedSuite,
	statusPath,
	task,
} from "./seedance-pro.fixture";
import type { OriginalDelivery } from "./tracking";

const end = sentAt + 3 * day;
const origin = "https://api.poyo.ai";
type Reply = Reader["control"]["reply"];
const missingFile = async () => finished([{ file_type: "video" }]);
const noHistory = { staged: [], windows: [], links: [], cutoffs: [] };
const staged = [{ media_position: 0, bytes: 0, attempt: null }];
const handoff = (job: { id: string }, expiresAt = due + day) => ({
	jobId: job.id,
	taskId: task,
	url: resultUrl,
	observedAt: due,
	expiresAt,
	fallback: null,
});

const history = (f: DeliveryFixture) =>
	f.db.use(async (db) => ({
		staged: await db.all(sql`SELECT media_position,bytes,attempt FROM gallery_staging`),
		windows: await db.all(sql`SELECT origin,end_at FROM job_result_window`),
		links: await db.all(
			sql`SELECT position,role,observed_at,deadline,ciphertext FROM job_result_link`,
		),
		cutoffs: await db.all(sql`SELECT covers_first,deadline,end_at FROM job_result_cutoff`),
	}));

async function expectUnsettled(f: DeliveryFixture, { job, current, starts }: Reader) {
	expect(f.calls).toEqual([statusPath]);
	expectReserved(await current(), job);
	expect(await starts()).toEqual([{ started: due }]);
	expect(await history(f)).toEqual(noHistory);
}

const addTrigger = (f: DeliveryFixture, name: string, body: string) =>
	f.db.use((db) => db.run(sql.raw(`CREATE TRIGGER ${name} ${body}; END`)));
const abort = (event: string) => `BEFORE ${event} BEGIN SELECT RAISE(ABORT,'refused')`;
const ignore = (event: string) => `BEFORE ${event} BEGIN SELECT RAISE(IGNORE)`;
const window = "INSERT ON job_result_window";
const cutoff = "INSERT ON job_result_cutoff";
const link = "INSERT ON job_result_link";
const staging = "INSERT ON gallery_staging";

// Fire after a write succeeds on the same connection, without counting clock calls.
type Work = Parameters<StudioDatabase["transaction"]>[0];
type Options = Parameters<StudioDatabase["transaction"]>[1];
type Phase = "staging" | "link" | "history" | "savepoint" | "commit";
function interruptAfter(f: DeliveryFixture, { control }: Reader, phase: Phase, change: () => void) {
	let hit = false;
	function fire(when: Phase) {
		if (phase !== when || hit) return;
		hit = true;
		change();
	}
	const anyStaged = sql`SELECT 1 FROM gallery_staging`;
	const anyLink = sql`SELECT 1 FROM job_result_link`;
	const liveLink = sql`SELECT 1 FROM job_result_link WHERE ciphertext IS NOT NULL`;
	control.installation = {
		...f.db,
		use: (work) =>
			f.db.use(async (db) => {
				const wrapped = Object.create(db);
				wrapped.transaction = async (fn: Work, options: Options) => {
					const result = await db.transaction(async (tx) => {
						const writer = Object.create(tx);
						writer.all = async (statement: SQL) => {
							const rows = await tx.all(statement);
							if (await tx.get(liveLink)) fire("history");
							return rows;
						};
						writer.run = async (statement: SQL) => {
							const answer = await tx.run(statement);
							if (await tx.get(anyStaged)) fire("staging");
							return answer;
						};
						writer.transaction = async (nested: Work) => {
							const saved = await tx.transaction(async (inner) => {
								const linkWriter = Object.create(inner);
								linkWriter.get = async (statement: SQL) => {
									const row = await inner.get(statement);
									if (await inner.get(liveLink)) fire("link");
									return row;
								};
								return nested(linkWriter);
							});
							if (await tx.get(anyLink)) fire("savepoint");
							return saved;
						};
						return fn(writer);
					}, options);
					if (await db.get(anyStaged)) fire("commit");
					return result;
				};
				return work(wrapped);
			}),
	};
	return () => expect(hit).toBe(true);
}

stampedSuite("Seedance Pro first completion", () => {
	test.each([5, 10])(
		"a %i second result commits its history and Save intent together",
		async (duration) => {
			await using f = await openDelivery();
			const { id, job, current, read } = await acceptedTrial(f, duration);
			const sent: OriginalDelivery[] = [];
			expect(await read(job, { deliver: (file) => sent.push(file) })).toBe(true);
			expect(f.calls).toEqual([statusPath]);
			const completed = await current();
			expect(completed).toMatchObject({
				state: "completed",
				completion_seen: 1,
				read_token: null,
				updated_at: due,
				phase_changed_at: due,
				save_due: due,
				save_hold: null,
				save_tries: 0,
				wallet_open: 0,
				wallet_after: null,
				save_outcome: JSON.stringify({ retryUntil: due + day }),
			});
			expect(await f.db.use((db) => currentOriginal(db, completed))).toBeTruthy();
			expect(sent).toEqual([handoff(job)]);
			expect(Object.isFrozen(sent[0])).toBe(true);
			await f.reopenInstallation();
			expect(await current()).toEqual(completed);
			expect(await history(f)).toEqual({
				staged,
				windows: [{ origin, end_at: end }],
				cutoffs: [],
				links: [
					{
						position: 1,
						role: "primary",
						observed_at: due,
						deadline: due + day,
						ciphertext: expect.anything(),
					},
				],
			});
			await f.db.use(async (db) => {
				const seals = sql`SELECT w.seal AS window_seal,l.seal AS link_seal FROM job_result_window w JOIN job_result_link l USING(job_id) WHERE job_id=${id}`;
				expect(await db.get(seals)).toEqual({
					window_seal: expect.any(String),
					link_seal: expect.anything(),
				});
				expect(JSON.stringify(await db.all(sql`SELECT * FROM job_result_link`))).not.toContain(
					resultUrl,
				);
			});
		},
	);

	const unsupported = { hold: "unsupported", note: "unsupported-video-result" };
	const failed = { hold: "failed", note: "result-unavailable" };
	test.each([
		["no file list", undefined, failed],
		["an empty file list", [], failed],
		["a missing address", [{ file_type: "video" }], failed],
		["an invalid address", [{ ...clip, file_url: "not a URL" }], failed],
		["two videos", [clip, { ...clip, file_url: `${resultUrl}2` }], unsupported],
		[
			"an extra last frame",
			[clip, { file_type: "image", role: "last_frame", file_url: `${resultUrl}3` }],
			unsupported,
		],
		[
			"an input echoed after retention ends",
			[{ ...clip, role: "input" }],
			{ ...unsupported, at: end },
		],
		["a video after retention ends", [clip], { hold: null, note: "result-unavailable", at: end }],
	])("%s completes the job without a Save intent", async (_name, files, want) => {
		await using f = await openDelivery();
		const { job, current, control, read } = await acceptedTrial(f);
		control.reply = async () => {
			if ("at" in want) control.time = want.at;
			return Response.json({
				code: 200,
				data: { task_id: task, status: "finished", files, credits_amount: 43 },
			});
		};
		const sent: OriginalDelivery[] = [];
		expect(await read(job, { deliver: (file) => sent.push(file) })).toBe(true);
		expect(await current()).toMatchObject({
			state: "completed",
			completion_seen: 1,
			read_token: null,
			save_hold: want.hold,
			pause_reason: want.note,
			save_due: null,
			save_outcome: null,
			wallet_open: 0,
		});
		expect(sent).toEqual([]);
		expect(await history(f)).toMatchObject({ staged: [], links: [] });
		expect(f.calls).toEqual([statusPath]);
	});

	test("a link that expires before settlement is remembered without its address", async () => {
		await using f = await openDelivery();
		const { job, current, control, read } = await acceptedTrial(f);
		control.reply = async () => {
			control.credentialDelay = day;
			return finished();
		};
		const sent: OriginalDelivery[] = [];
		expect(await read(job, { deliver: (file) => sent.push(file) })).toBe(true);
		expect(await current()).toMatchObject({
			state: "completed",
			save_hold: "failed",
			save_due: null,
		});
		expect(sent).toEqual([]);
		expect(await history(f)).toMatchObject({
			staged: [],
			links: [{ deadline: due + day, ciphertext: null }],
		});
	});

	test.each([
		["an earlier reported expiry", null, due + 7, due + 7],
		["a reported expiry past the job's own", due + 15, due + 25, due + 15],
	])("%s sets the handoff deadline", async (_name, own, incoming, expiresAt) => {
		await using f = await openDelivery();
		const { current, change, read } = await acceptedTrial(f);
		await change(sql`expires_at=${own}`);
		const job = await current();
		const sent: OriginalDelivery[] = [];
		const holdQuery = (_provider: unknown, observation: TaskObservation, at: number) => {
			Object.assign(observation, { expiresAt: incoming });
			return at;
		};
		expect(await read(job, { holdQuery, deliver: (file) => sent.push(file) })).toBe(true);
		expect(await current()).toMatchObject({
			state: "completed",
			save_due: due,
			expires_at: expiresAt,
		});
		expect(sent).toEqual([handoff(job, expiresAt)]);
	});

	test.each([
		{ expiresAt: -1 },
		{ expiresAt: 1.5 },
		{ expiresAt: Number.NaN },
		{ expiresAt: Number.POSITIVE_INFINITY },
		{ resultUrl: null },
		{ resultUrl: `${resultUrl}x` },
		{ unsupportedVideoResult: true },
		{ resultSet: [] },
		{ positionedLayers: [] },
		{ unsupportedLayers: true },
		{ unsupportedImageResult: true },
		{ multipleImageResult: true },
		{ unsupportedImageSet: true },
	])("a completed reply contradicted by %j settles nothing", async (change) => {
		await using f = await openDelivery();
		const trial = await acceptedTrial(f);
		const sent: OriginalDelivery[] = [];
		const holdQuery = (_provider: unknown, observation: TaskObservation, at: number) => {
			Object.assign(observation, change);
			return at;
		};
		const deliver = (file: OriginalDelivery) => sent.push(file);
		expect(await trial.read(trial.job, { holdQuery, deliver })).toBe(true);
		expect(sent).toEqual([]);
		await expectUnsettled(f, trial);
	});

	test("a throwing handoff cannot undo the committed completion", async () => {
		await using f = await openDelivery();
		const { job, read, current } = await acceptedTrial(f);
		const deliver = () => {
			throw Error("sink");
		};
		await expect(read(job, { deliver })).rejects.toThrow("sink");
		await f.reopenInstallation();
		expect(await current()).toMatchObject({ state: "completed", save_due: due });
	});

	const alterCutoff = (set: string) => `AFTER ${cutoff} BEGIN UPDATE job_result_cutoff SET ${set}`;
	const faultyWrites: [string, string[], Reply?][] = [
		["status", [abort("UPDATE OF state ON image_job WHEN NEW.state='completed'")]],
		["staging", [abort(staging)]],
		["ignored staging", [ignore(staging)]],
		[
			"misplaced staging",
			[
				`AFTER ${staging} BEGIN UPDATE gallery_staging SET media_position=1 WHERE job_id=NEW.job_id`,
			],
		],
		["ignored link", [ignore(link)]],
		["removed link", [`AFTER ${link} BEGIN DELETE FROM job_result_link WHERE job_id=NEW.job_id`]],
		["cutoff", [abort(window), abort(cutoff)]],
		["ignored cutoff", [abort(window), ignore(cutoff)]],
		["cutoff that misses the first link", [abort(window), alterCutoff("covers_first=0")]],
		["late cutoff", [abort(window), alterCutoff("deadline=deadline+1")]],
		["cutoff with another end", [abort(window), alterCutoff("end_at=end_at+1")]],
		["cutoff for a missing file", [abort(window), abort(cutoff)], missingFile],
		["ignored cutoff for a missing file", [abort(window), ignore(cutoff)], missingFile],
	];
	// Bun passes a callback after a short row, so keep the optional reply in an object.
	test.each(faultyWrites.map(([name, triggers, reply]) => [name, { triggers, reply }] as const))(
		"%s: a broken write rolls back the whole completion",
		async (_name, { triggers, reply }) => {
			await using f = await openDelivery();
			const trial = await acceptedTrial(f);
			if (reply) trial.control.reply = reply;
			for (const [i, body] of triggers.entries()) await addTrigger(f, `fault_${i}`, body);
			const sent: OriginalDelivery[] = [];
			const deliver = (file: OriginalDelivery) => sent.push(file);
			await expect(trial.read(trial.job, { deliver })).rejects.toThrow();
			expect(sent).toEqual([]);
			await expectUnsettled(f, trial);
		},
	);

	test.each([true, false])(
		"a cutoff replaces failed link history, file available=%s",
		async (available) => {
			await using f = await openDelivery();
			const { control, read, current, job } = await acceptedTrial(f);
			if (!available) control.reply = missingFile;
			await addTrigger(f, "fault", abort(available ? link : window));
			const sent: OriginalDelivery[] = [];
			expect(await read(job, { deliver: (file) => sent.push(file) })).toBe(true);
			expect(f.calls).toEqual([statusPath]);
			expect(sent).toEqual(available ? [handoff(job)] : []);
			expect(await current()).toMatchObject({
				state: "completed",
				completion_seen: 1,
				wallet_open: 0,
				save_hold: available ? null : "failed",
				save_due: available ? due : null,
				save_outcome: available ? JSON.stringify({ retryUntil: due + day }) : null,
			});
			expect(await history(f)).toEqual({
				...noHistory,
				staged: available ? staged : [],
				cutoffs: [{ covers_first: 1, deadline: due + day, end_at: end }],
			});
		},
	);

	const phases = ["staging", "link", "history", "savepoint", "commit"] as const;
	const faults = ["clock failure", "clock rollback", "withdrawal"] as const;
	test.each(phases.flatMap((phase) => faults.map((fault) => [fault, phase] as const)))(
		"a %s after the %s write prevents the handoff",
		async (fault, phase) => {
			await using f = await openDelivery();
			const trial = await acceptedTrial(f);
			const { job, control, current, read } = trial;
			let broken = false;
			const expectHit = interruptAfter(f, trial, phase, () => {
				if (fault === "withdrawal") control.enabled = false;
				else broken = true;
			});
			// The clock recovers at once, so the reader must remember the fault.
			const now = () => {
				if (!broken) return due;
				broken = false;
				if (fault === "clock failure") throw Error("transient clock fault");
				return due - 1;
			};
			const sent: OriginalDelivery[] = [];
			expect(await read(job, { now, deliver: (file) => sent.push(file) })).toBe(true);
			expectHit();
			expect(sent).toEqual([]);
			if (phase !== "commit") return await expectUnsettled(f, trial);
			expect(await current()).toMatchObject({ state: "completed", save_due: due, wallet_open: 0 });
			expect((await history(f)).staged).toEqual(staged);
		},
	);

	test.each(phases)(
		"a link expiring after the %s write keeps its first deadline",
		async (phase) => {
			await using f = await openDelivery();
			const trial = await acceptedTrial(f);
			const { job, control, current, read } = trial;
			const deadline = due + day;
			const expectHit = interruptAfter(f, trial, phase, () => {
				control.time = deadline;
			});
			const sent: OriginalDelivery[] = [];
			expect(await read(job, { deliver: (file) => sent.push(file) })).toBe(true);
			expectHit();
			expect(sent).toEqual([]);
			expect(f.calls).toEqual([statusPath]);
			await f.reopenInstallation();
			const saved = await current();
			expect(saved).toMatchObject({
				state: "completed",
				save_due: due,
				wallet_open: 0,
				save_hold: null,
				save_outcome: JSON.stringify({ retryUntil: deadline }),
			});
			// Only an expiry after the commit can leave the encrypted address behind.
			const ciphertext = phase === "commit" ? expect.anything() : null;
			expect(await history(f)).toEqual({
				staged,
				windows: [{ origin, end_at: end }],
				cutoffs: [],
				links: [{ position: 1, role: "primary", observed_at: due, deadline, ciphertext }],
			});
			// Seeing the same address again must not renew it.
			const store = resultLinkStore(f.db, () => deadline + 1);
			await f.db.use((db) =>
				db.transaction((tx) =>
					store.record(tx, {
						job: saved,
						firstCompletion: false,
						observedAt: deadline + 1,
						origin,
						links: [{ position: 1, role: "primary", url: resultUrl }],
					}),
				),
			);
			expect((await history(f)).links).toMatchObject([{ deadline, ciphertext: null }]);
		},
	);

	test("retention ending after the staging write keeps the intent without a handoff", async () => {
		await using f = await openDelivery();
		const trial = await acceptedTrial(f);
		const { job, control, current, read } = trial;
		const expectHit = interruptAfter(f, trial, "staging", () => {
			control.time = end;
		});
		const sent: OriginalDelivery[] = [];
		expect(await read(job, { deliver: (file) => sent.push(file) })).toBe(true);
		expectHit();
		expect(sent).toEqual([]);
		expect(await current()).toMatchObject({
			state: "completed",
			save_due: due,
			wallet_open: 0,
			save_hold: null,
			save_outcome: JSON.stringify({ retryUntil: due + day }),
		});
		expect(await history(f)).toEqual({ ...noHistory, staged });
	});
});
