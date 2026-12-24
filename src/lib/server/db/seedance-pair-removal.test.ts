import { expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { openDelivery } from "../services/gallery/original-delivery.fixture";
import { originalStorage } from "../services/gallery/original-storage";
import { frame } from "../services/gallery/pair-verification.fixture";
import { pendingReplacement, setup } from "../services/gallery/seedance-pair-verification.fixture";
import { models } from "../services/queue/seedance-pair.fixture";
import { stagingWriters } from "./gallery-staging";
import { pairRemoval } from "./pair-removal";
import { completedRemoval, removalReservations } from "./pair-removal-receipt";
import { providerStore } from "./provider-store";

test.each(models)(
	"%s removes the primary pair and staged replacement only with its own receipt",
	async (model) => {
		await using f = await openDelivery();
		const { h, prior, slot, row, writer } = await pendingReplacement(f, undefined, model);
		const id = h.row.id;
		h.tracker.clear();
		await providerStore(f.db).remove("toapis");
		const removal = () => pairRemoval(f.db, () => true, "seedance");
		const happy = pairRemoval(f.db, () => true);
		const revoke = mock(() => {});
		const unlink = mock(async () => {});
		const fence = (records: ReturnType<typeof pairRemoval>, revision = prior.revision) =>
			records.fence(id, slot.position, revision, "remove-both", revoke);
		expect(await fence(happy)).toBeUndefined();
		expect(await fence(removal(), row.revision)).toBeUndefined();
		const intent = await fence(removal());
		expect(revoke).toHaveBeenCalledTimes(1);
		expect(intent?.files).toHaveLength(3);
		expect(intent?.charges).toMatchObject([{ kind: "candidate", token: writer.token }]);
		expect(await happy.hasPending()).toBeFalse();
		expect(await happy.finish(id, () => true, unlink)).toBe("quarantined");
		expect(unlink).not.toHaveBeenCalled();
		expect(await f.db.use((db) => stagingWriters(db, "seedance-export"))).toBeEmpty();
		expect(await f.db.use((db) => stagingWriters(db, "export"))).toHaveLength(1);
		await f.reopenInstallation();
		expect(await removal().pending()).toEqual([{ id }]);
		expect(await removal().fence(id, slot.position, prior.revision, "retry", revoke)).toEqual(
			intent,
		);
		expect(await f.db.use(removalReservations)).toBeUndefined();
		const generation = (later: boolean) =>
			f.db.use((db) =>
				db.run(sql`UPDATE gallery_pair_member SET
		generation=${later ? 2 : 1},cause=${later ? "retry" : "completion"} WHERE job_id=${id}`),
			);
		await generation(true);
		expect(await removal().pending()).toBeEmpty();
		expect(await removal().finish(id, () => true, unlink)).toBe("quarantined");
		await generation(false);
		expect(await removal().finish(id, () => false, unlink)).toBe("complete");
		expect(unlink).toHaveBeenCalledExactlyOnceWith(intent?.files);
		expect(await Bun.file(prior.path).exists()).toBeTrue();
		expect(await f.db.use((db) => completedRemoval(db, id))).toBeUndefined();
		const confirmation = () => f.db.use((db) => completedRemoval(db, id, "seedance"));
		expect(await confirmation()).toBeTruthy();
		expect(await f.db.use(removalReservations)).toBeUndefined();
		await generation(true);
		expect(await confirmation()).toBeUndefined();
	},
);

test("a fenced Seedance writer discards only its unpublished link and stays charged until stopped", async () => {
	await using f = await openDelivery();
	const { h, save, finish, imageWriter } = await setup(f);
	const id = h.row.id;
	await save(1);
	await finish(1);
	const [clip] = await originalStorage(f.db).list(id);
	let enabled = true;
	const removal = pairRemoval(f.db, () => enabled, "seedance");
	const link = fs.link;
	let linked: string | undefined;
	let intent: Awaited<ReturnType<typeof removal.fence>>;
	using _fence = spyOn(fs, "link").mockImplementation(async (source, destination) => {
		await link(source, destination);

		linked = String(destination);
		intent = await removal.fence(id, 1, clip.revision, "remove-both", () => {});
	});
	await h.tracker.capture(imageWriter, {
		resolve: async () => "93.184.216.34",
		request: async () => new Response(frame),
	});
	expect(intent?.files).toMatchObject([{ revision: clip.revision }]);
	expect(intent?.charges).toMatchObject([{ kind: "transfer", token: imageWriter.token }]);
	if (!linked) throw Error("No unpublished link");
	expect(await Bun.file(linked).exists()).toBeFalse();
	expect(await Bun.file(clip.path).exists()).toBeTrue();
	const unlink = mock(async () => {});
	expect(await removal.finish(id, () => false, unlink)).toBe("waiting");
	await expect(
		removal.finish(
			id,
			() => {
				enabled = false;
				return true;
			},
			unlink,
		),
	).rejects.toThrow("Pair removal did not commit");
	expect(unlink).not.toHaveBeenCalled();
	const writers = () => f.db.use((db) => stagingWriters(db, "seedance-export"));
	expect(await writers()).toHaveLength(1);
	enabled = true;
	expect(await removal.finish(id, () => true, unlink)).toBe("complete");
	expect(await writers()).toBeEmpty();
});

test("a lost publication reply keeps the committed frame after simulated joint removal", async () => {
	await using f = await openDelivery();
	const { h, save, finish, imageWriter } = await setup(f);
	const id = h.row.id;
	await save(1);
	await finish(1);
	const removal = pairRemoval(f.db, () => true, "seedance");
	const use = f.db.use;
	let published: string | undefined;
	{
		using _lost = spyOn(f.db, "use").mockImplementation(async (work) => {
			const result = await use(work);
			if (published) return result;
			const row = await use((db) =>
				db.get<{ revision: string }>(
					sql`SELECT revision FROM gallery_original WHERE job_id=${id} AND position=2`,
				),
			);
			if (!row) return result;
			published = row.revision;
			await removal.fence(id, 2, published, "remove-both", () => {});
			await removal.finish(
				id,
				() => false,
				async () => {},
			);
			throw Error("lost publication reply");
		});
		await expect(
			h.tracker.capture(imageWriter, {
				resolve: async () => "93.184.216.34",
				request: async () => new Response(frame),
			}),
		).rejects.toThrow("lost publication reply");
	}
	expect(await f.db.use((db) => completedRemoval(db, id, "seedance"))).toBeTruthy();
	expect(await fs.readFile(`${f.db.directory}/original-${published}`)).toEqual(frame);
});
