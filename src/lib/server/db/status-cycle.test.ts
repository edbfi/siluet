import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { cycleSpan, type ImageJob, pollDeadlineSql } from "./image-job-store";
import { openRuntimeInstallation } from "./runtime-installation";
import {
	type CycleSpan,
	cycleAt,
	cycleBoundarySql,
	cycleOpenSql,
	endOf,
	nextCheckAt,
	readsInSpan,
	readsInSpanSql,
	statusCycle,
} from "./status-cycle";

const ack = 1_800_000_000_000;
const { activeMs: A, cooldownMs: C } = statusCycle;
const day = 86_400_000;
const image = (d0 = ack + 300_000): CycleSpan => ({
	d0,
	provider: "toapis",
	acknowledgedAt: ack,
	expiresAt: null,
});

test("the cycle: the first span ends at d0, then 300 s pauses separate 300 s spans", () => {
	const span = image();
	const d0 = span.d0 ?? 0;
	expect(statusCycle).toMatchObject({
		activeMs: 300_000,
		cooldownMs: 300_000,
		endMs: { poyo: 3 * day, toapis: 30 * day },
	});
	expect(cycleAt(span, d0 - 1)).toEqual({ open: true, closesAt: d0 });
	expect(cycleAt(span, d0)).toEqual({ open: false, opensAt: d0 + C });
	expect(cycleAt(span, d0 + C - 1)).toEqual({ open: false, opensAt: d0 + C });
	expect(cycleAt(span, d0 + C)).toEqual({ open: true, closesAt: d0 + C + A });
	expect(cycleAt(span, d0 + C + A - 1)).toEqual({ open: true, closesAt: d0 + C + A });
	expect(cycleAt(span, d0 + C + A)).toEqual({ open: false, opensAt: d0 + A + 2 * C });
	const endAt = ack + statusCycle.endMs.toapis;
	expect(endOf(span)).toEqual({ endAt, kind: "retention" });
	expect(cycleAt(span, endAt)).toBeNull();
});

test("a NULL deadline or acknowledgement, and a stored past expiry, end the cycle", () => {
	expect(cycleAt({ ...image(), d0: null }, ack)).toBeNull();
	expect(endOf({ ...image(), d0: null })).toBeNull();
	expect(cycleAt({ ...image(), acknowledgedAt: null }, ack)).toBeNull();
	expect(endOf({ ...image(), acknowledgedAt: null })).toBeNull();
	const expiring = { ...image(), expiresAt: ack + 3_600_000 };
	expect(endOf(expiring)).toEqual({ endAt: ack + 3_600_000, kind: "expiry" });
	expect(cycleAt(expiring, ack + 3_600_000)).toBeNull();
	expect(cycleAt({ ...image(), expiresAt: ack - 1 }, ack + 1)).toBeNull();
	expect(endOf({ ...image(), provider: "poyo" })).toEqual({
		endAt: ack + 3 * day,
		kind: "retention",
	});
});

test("the boundary at endAt − 60 s: a 300 s image row is in a pause that would open at endAt, a video row is open to endAt", () => {
	// A 300 s image row opens spans at ack + 600 s + k·600 s, and both ends are multiples of 600 s,
	// so its last pause runs into endAt and no span opens before the end.
	for (const provider of ["poyo", "toapis"] as const) {
		const endAt = ack + statusCycle.endMs[provider];
		const row = { ...image(), provider };
		expect(cycleAt(row, endAt - 60_000)).toBeNull();
		expect(cycleAt(row, endAt - C - 1)).toEqual({ open: true, closesAt: endAt - C });
		expect(nextCheckAt(row, endAt - C, endAt - C, 0)).toBeNull();
		const video = { ...image(ack + 600_000), provider };
		expect(cycleAt(video, endAt - 60_000)).toEqual({ open: true, closesAt: endAt });
		expect(nextCheckAt(video, endAt - 60_000, endAt - 60_000, 0)).toBe(endAt - 60_000);
		expect(nextCheckAt(video, endAt, endAt - 60_000, 0)).toBeNull();
		expect(nextCheckAt(video, null, endAt - 60_000, endAt)).toBeNull();
		// A legacy 120 s image row is open at endAt − 1, closing at endAt.
		const legacy = { ...image(ack + 120_000), provider };
		expect(cycleAt(legacy, endAt - 1)).toEqual({ open: true, closesAt: endAt });
		for (const row of [{ ...image(), provider }, video, legacy])
			expect(cycleAt(row, endAt)).toBeNull();
	}
});

test("nextCheckAt: the later of now, the stored next read and the earliest time, moved to the next span", () => {
	const span = image();
	const d0 = span.d0 ?? 0;
	expect(nextCheckAt(span, null, d0 + 10, 0)).toBe(nextCheckAt(span, 0, d0 + 10, 0));
	expect(nextCheckAt(span, null, d0 - 10, 0)).toBe(d0 - 10);
	expect(nextCheckAt(span, d0 - 5, d0 - 10, 0)).toBe(d0 - 5);
	expect(nextCheckAt(span, d0 - 5, d0 - 10, d0 - 2)).toBe(d0 - 2);
	expect(nextCheckAt(span, d0, d0 - 10, 0)).toBe(d0 + C);
	// A hold past the next span's start keeps the hold.
	expect(nextCheckAt(span, d0 + C + 30_000, d0 + 10, 0)).toBe(d0 + C + 30_000);
	// A hold into the following pause waits for the span after it.
	expect(nextCheckAt(span, d0 + C + A + 1, d0, 0)).toBe(d0 + 2 * C + A);
});

/** One row of each kind tracking can read, as the store writes it. */
async function seed(run: (statement: ReturnType<typeof sql>) => Promise<unknown>) {
	const row = (
		id: string,
		values: Partial<Record<keyof ImageJob, string | number | null>> & { provider: string },
	) => {
		const columns = {
			binding: `${id}-binding`,
			revision: 1,
			quote: "{}",
			state: "running",
			model: values.provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5",
			created_at: ack - 2_000,
			...values,
		};
		const names = ["id", ...Object.keys(columns)];
		return run(
			sql`INSERT INTO image_job (${sql.raw(names.join(","))}) VALUES (${sql.join(
				[id, ...Object.values(columns)].map((value) => sql`${value}`),
				sql`,`,
			)})`,
		);
	};
	const acknowledged = { submission_recorded_at: ack, task_id: "task", next_read_at: ack + 5_000 };
	await row("toapis-image", {
		provider: "toapis",
		...acknowledged,
		task_id: "t1",
		poll_deadline: ack + 300_000,
	});
	await row("poyo-image", {
		provider: "poyo",
		...acknowledged,
		task_id: "t2",
		poll_deadline: ack + 300_000,
	});
	await row("legacy-image", {
		provider: "poyo",
		...acknowledged,
		task_id: "t3",
		poll_deadline: ack + 120_000,
	});
	await row("toapis-video", {
		provider: "toapis",
		model: "seedance-2-5",
		...acknowledged,
		task_id: "t4",
		poll_deadline: ack + 300_000,
		business_id: "siluet-cycle",
		video_poll_deadline: ack + 600_000,
	});
	await row("poyo-video", {
		provider: "poyo",
		model: "h3-max",
		...acknowledged,
		task_id: "t5",
		poll_deadline: ack + 300_000,
		video_terms: "[]",
	});
	// A local-frame Poyo.ai video (G8c), recorded through its file phase.
	await row("poyo-local-frames", {
		provider: "poyo",
		model: "h3-max",
		...acknowledged,
		task_id: "t6",
		poll_deadline: ack + 300_000,
		video_terms: "[]",
		file_owner: "runtime",
		file_phase: "edit-recorded",
		file_references: 2,
	});
	await row("expiring-video", {
		provider: "toapis",
		model: "seedance-2-5",
		...acknowledged,
		task_id: "t7",
		poll_deadline: ack + 300_000,
		business_id: "siluet-expiring",
		video_poll_deadline: ack + 600_000,
		expires_at: ack + 3_600_000,
	});
	await row("null-deadline", {
		provider: "toapis",
		...acknowledged,
		task_id: "t8",
		poll_deadline: null,
	});
	await row("null-acknowledgement", {
		provider: "toapis",
		...acknowledged,
		task_id: "t9",
		submission_recorded_at: null,
		poll_deadline: ack + 300_000,
	});
}

test("in a real installation the SQL twin agrees with cycleAt on every row, more than 40 times each", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(directory);
	try {
		await installation.use((db) => seed((statement) => db.run(statement)));
		const jobs = await installation.use((db) =>
			db.all<ImageJob>(sql`SELECT * FROM image_job ORDER BY id`),
		);
		expect(jobs).toHaveLength(9);
		const times = [
			ack,
			ack + 119_999,
			ack + 120_000,
			ack + 299_999,
			ack + 300_000,
			ack + 419_999,
			ack + 420_000,
			ack + 599_999,
			ack + 600_000,
			ack + 899_999,
			ack + 900_000,
			ack + 1_199_999,
			ack + 1_200_000,
			ack + 3_599_999,
			ack + 3_600_000,
			ack + 3 * day - 60_000,
			ack + 3 * day - 1,
			ack + 3 * day,
			ack + 30 * day - 60_000,
			ack + 30 * day - 1,
			ack + 30 * day,
			ack + 31 * day,
		];
		for (let step = 0; step < 24; step++) times.push(ack + step * 137_000 + 11);
		expect(times.length).toBeGreaterThan(40);
		for (const at of times) {
			const open = await installation.use((db) =>
				db.all<{ id: string; open: number }>(
					sql`SELECT id, ${cycleOpenSql(pollDeadlineSql, at)} AS open FROM image_job ORDER BY id`,
				),
			);
			const expected = jobs.map((job) => ({
				id: job.id,
				open: Number(cycleAt(cycleSpan(job), at)?.open === true),
			}));
			expect({ at, rows: open.map(({ id, open }) => ({ id, open: Number(open) })) }).toEqual({
				at,
				rows: expected,
			});
		}
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("readsInSpan: reads run only when the stored next read falls inside the open span", () => {
	const span = image();
	const d0 = span.d0 ?? 0;
	expect(readsInSpan(span, null, d0 - 10)).toBe(true);
	expect(readsInSpan(span, d0 - 1, d0 - 10)).toBe(true);
	// A provider hold to the span's close or past it rests the job.
	expect(readsInSpan(span, d0, d0 - 10)).toBe(false);
	expect(readsInSpan(span, d0 + C + 1, d0 - 10)).toBe(false);
	expect(readsInSpan(span, null, d0)).toBe(false);
	expect(readsInSpan(span, null, d0 + C)).toBe(true);
	expect(readsInSpan(span, d0 + C + A - 1, d0 + C)).toBe(true);
	expect(readsInSpan(span, d0 + C + A, d0 + C)).toBe(false);
	expect(readsInSpan({ ...span, expiresAt: d0 + C + 60_000 }, d0 + C + 60_000, d0 + C)).toBe(false);
	expect(readsInSpan({ ...span, d0: null }, null, ack)).toBe(false);
});

test("in a real installation readsInSpanSql agrees with readsInSpan for every row and next read", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(directory);
	try {
		await installation.use((db) => seed((statement) => db.run(statement)));
		const times = [ack, ack + 119_999, ack + 299_999, ack + 300_000, ack + 600_000, ack + 899_999];
		for (let step = 0; step < 12; step++) times.push(ack + step * 137_000 + 11);
		times.push(ack + 3 * day - 1, ack + 3 * day - C - 1, ack + 30 * day - 60_000);
		const offsets = [null, -1_000_000, 0, 1, 59_999, 60_000, 119_999, 120_000, 299_999, 300_001];
		for (const at of times)
			for (const offset of offsets) {
				const next = offset === null ? null : at + offset;
				await installation.use((db) => db.run(sql`UPDATE image_job SET next_read_at=${next}`));
				const jobs = await installation.use((db) =>
					db.all<ImageJob & { reads: number; boundary: number | null }>(
						sql`SELECT *, ${readsInSpanSql(pollDeadlineSql, at)} AS reads,
										${cycleBoundarySql(pollDeadlineSql, at)} AS boundary FROM image_job ORDER BY id`,
					),
				);
				expect({
					at,
					next,
					rows: jobs.map((job) => [job.id, Number(job.reads), job.boundary]),
				}).toEqual({
					at,
					next,
					rows: jobs.map((job) => {
						const span = cycleSpan(job);
						const cycle = cycleAt(span, at);
						return [
							job.id,
							Number(readsInSpan(span, next, at)),
							cycle?.open ? cycle.closesAt : (cycle?.opensAt ?? null),
						];
					}),
				});
			}
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
