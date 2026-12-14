import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { imageJobContract } from "../queue/contract";
import { now, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { completedSeedream } from "./single-delivery.fixture";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";

test.each(["due", "expired"])(
	"a marked single cannot become a set before Save (%s)",
	async (state) => {
		await using fixture = await openDelivery();
		const { id, contract } = await completedSeedream(fixture);
		const key = { ...JSON.parse(contract).operationKey, model: "seedream-4" };
		const set = imageJobContract(key, null, "png", undefined, 2);
		await fixture.db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET model=${key.model},contract=${set},expires_at=${state === "expired" ? now : null} WHERE id=${id}`,
			),
		);
		fixture.start();
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual([]);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_due: null,
			save_hold: state === "expired" ? null : "unsupported",
			save_tries: 0,
		});
	},
);

const phases = ["status", "download", "preview"];
test.each([...phases, "task"])("a change during %s fences the next step", async (phase) => {
	await using fixture = await openDelivery();
	const { id } = await completedSeedream(fixture);
	const stop = phase === "task" ? "status" : phase;
	fixture.interrupt = async (at) => {
		if (at !== stop) return;
		const change = phase === "task" ? sql`task_id='other'` : sql`contract=NULL`;
		await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET ${change} WHERE id=${id}`));
	};
	fixture.start();
	await fixture.worker?.idle();
	expect((await galleryStorage(fixture.db).read(id))?.bytes).toBeUndefined();
	if (phase !== "preview") expect(await originalStorage(fixture.db).get(id, 1)).toBeNull();
	expect(fixture.calls).toEqual(phases.slice(0, phases.indexOf(stop) + 1));
});

test.each(["current", "injected set", "waiting", "replaced task"])(
	"pending Seedream capture rechecks its contract offline (%s)",
	async (state) => {
		await using fixture = await openDelivery();
		const { id, contract } = await completedSeedream(fixture);
		const valid = state === "current";
		await fixture.restart();
		const verification = createSlots(1);
		const waiting = Promise.withResolvers<void>();
		const { run } = verification;
		verification.run = (signal, work) => {
			waiting.resolve();
			return run(signal, work);
		};
		const release = await verification.take(new AbortController().signal);
		try {
			fixture.start(undefined, verification);
			await waiting.promise;
			expect(await originalStorage(fixture.db).get(id, 1)).toMatchObject({
				classification: "pending",
			});
			if (state === "waiting") {
				await fixture.db.use((tx) =>
					tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`),
				);
				release();
				await fixture.worker?.idle();
				expect(fixture.calls).toEqual(["status", "download"]);
			}
			await fixture.worker?.close();
		} finally {
			release();
		}
		await providerStore(fixture.db).remove("poyo");
		if (state === "replaced task")
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`),
			);
		if (state === "injected set") {
			const changed = JSON.stringify({
				...JSON.parse(contract),
				save: orderedSetSave(2, ["image/png"], "standard"),
			});
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET contract=${changed} WHERE id=${id}`),
			);
		}
		await fixture.restart();
		fixture.start();
		await fixture.worker?.idle();
		const stored = await originalStorage(fixture.db).get(id, 1);
		expect(stored).toMatchObject({
			available: 1,
			classification: valid ? "verified" : "unsupported",
			reason: valid ? null : "profile",
		});
		expect(fixture.calls).toEqual(
			valid ? ["status", "download", "preview"] : ["status", "download"],
		);
		expect((await galleryStorage(fixture.db).read(id))?.bytes).toEqual(
			valid ? referencePng : undefined,
		);
	},
);
