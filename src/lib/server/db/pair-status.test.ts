import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { type DeliveryFixture, openDelivery } from "../services/gallery/original-delivery.fixture";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { imageJobStore } from "./image-job-store";
import { cancelPairRead, currentPairRead, reservePairRead } from "./pair-status";

async function reader(f: DeliveryFixture) {
	const h = await setup(f);
	const job = async () => {
		const row = await imageJobStore(f.db).get(h.id);
		if (!row) throw Error("Missing pair");
		return row;
	};
	return {
		job,
		controls: h.controls,
		refresh: h.refresh,
		async [Symbol.asyncDispose]() {
			await h.jobs.close();
		},
	};
}

test("cancelled pair reads restore the deadline without revalidating an old snapshot", async () => {
	await using f = await openDelivery();
	await using h = await reader(f);
	await h.refresh();
	const prior = await h.job();
	const at = h.controls.time + 15000;
	const reserve = (job: typeof prior, token: string) =>
		f.db.use((db) =>
			db.transaction((tx) => reservePairRead(tx, job, token, at, 30000, () => true)),
		);
	const token = crypto.randomUUID();
	expect(await reserve(prior, token)).not.toBeNull();
	expect(await h.job()).toMatchObject({ read_token: token, video_observation_id: token });
	await f.db.use((db) => cancelPairRead(db, prior, token, at + 30000));
	const cancelled = await h.job();
	expect(cancelled).toEqual({ ...prior, video_observation_id: token });
	expect(await reserve(prior, crypto.randomUUID())).toBeNull();
	expect(await reserve(cancelled, token)).toBeNull();

	// A fresh snapshot can reserve in the same millisecond.
	const next = crypto.randomUUID();
	const reserved = await reserve(cancelled, next);
	if (!reserved) throw Error("missing second reservation");
	await f.db.use((db) => cancelPairRead(db, prior, token, at + 30000));
	const pending = await h.job();
	expect(pending).toMatchObject({ read_token: next, video_observation_id: next });

	const changed = crypto.randomUUID();
	await f.db.use((db) => db.run(sql`UPDATE image_job SET video_observation_id=${changed}`));
	expect(
		await f.db.use((db) =>
			db.transaction((tx) => currentPairRead(tx, cancelled, next, at, reserved)),
		),
	).toBeNull();
	await f.db.use((db) => cancelPairRead(db, cancelled, next, at + 30000));
	expect(await h.job()).toEqual({ ...pending, video_observation_id: changed });
});

test("a future pair update blocks reservation and send but permits cancellation", async () => {
	await using f = await openDelivery();
	await using h = await reader(f);
	const prior = await h.job();
	const at = h.controls.time + 15000;
	const token = crypto.randomUUID();
	const reserved = await f.db.use((db) =>
		db.transaction((tx) => reservePairRead(tx, prior, token, at, 30000, () => true)),
	);
	if (!reserved) throw Error("missing reservation");
	await f.db.use((db) => db.run(sql`UPDATE image_job SET updated_at=${at + 1}`));
	expect(
		await f.db.use((db) => db.transaction((tx) => currentPairRead(tx, prior, token, at, reserved))),
	).toBeNull();
	await f.db.use((db) => cancelPairRead(db, prior, token, at + 30000));
	await h.refresh();
	expect(h.controls.reads).toBe(0);
	expect(await h.job()).toEqual({ ...prior, updated_at: at + 1, video_observation_id: token });
});

test.each(["unchanged", "observation", "token", "clock"])(
	"pair status commits only against its own reservation (%s)",
	async (mode) => {
		await using f = await openDelivery();
		await using h = await reader(f);
		const next = crypto.randomUUID();
		let reserved: string | null = null;
		h.controls.beforeReply = async () => {
			reserved = (await h.job()).read_token;
			if (mode === "unchanged") return;
			const change =
				mode === "clock"
					? sql`updated_at=${h.controls.time + 1}`
					: mode === "observation"
						? sql`video_observation_id=${next}`
						: sql`read_token=${next}`;
			await f.db.use((db) => db.run(sql`UPDATE image_job SET ${change}`));
		};
		await h.refresh();
		expect(reserved).not.toBeNull();
		const row = await h.job();
		expect(row.state).toBe(mode === "unchanged" ? "completed" : "waiting");
		expect(row.video_observation_id).toBe(mode === "observation" ? next : reserved);
		expect(row.read_token).toBe(mode === "unchanged" ? null : mode === "token" ? next : reserved);
	},
);

test.each(["expiry", "due", "pause", "deadline"])(
	"a changed %s blocks automatic handoff without stranding the token",
	async (change) => {
		await using f = await openDelivery();
		await using h = await reader(f);
		const at = h.controls.time + 15000;
		const until = at + 120000;
		await f.db.use((db) => db.run(sql`UPDATE image_job SET next_read_at=${at}`));
		const prior = await h.job();
		const token = crypto.randomUUID();
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				const reserved = await reservePairRead(
					tx,
					prior,
					token,
					at,
					30000,
					() => true,
					"automatic",
				);
				if (!reserved) throw Error("missing reservation");
				await tx.run(
					change === "deadline"
						? sql`UPDATE image_job SET poll_deadline=submission_recorded_at+120000`
						: change === "due"
							? sql`UPDATE image_job SET next_read_at=${until}`
							: change === "expiry"
								? sql`UPDATE image_job SET expires_at=${until}`
								: sql`UPDATE image_job SET pause_reason='authorization'`,
				);
				expect(await currentPairRead(tx, prior, token, at, reserved)).toBeNull();
				await cancelPairRead(tx, prior, token, reserved.until);
			}),
		);
		expect(await h.job()).toMatchObject({
			read_token: null,
			video_observation_id: token,
			next_read_at: change === "due" ? until : at,
		});
	},
);
