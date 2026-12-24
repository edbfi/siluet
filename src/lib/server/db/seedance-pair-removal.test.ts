import { expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { type SQL, sql } from "drizzle-orm";
import { openDelivery } from "../services/gallery/original-delivery.fixture";
import { originalStorage } from "../services/gallery/original-storage";
import { frame } from "../services/gallery/pair-verification.fixture";
import {
	clip,
	pendingReplacement,
	setup,
} from "../services/gallery/seedance-pair-verification.fixture";
import {
	seedanceTaskContract,
	validSeedancePairAgreement,
} from "../services/queue/contracts/seedance-pair-claim";
import { historicalFastPair, models } from "../services/queue/seedance-pair.fixture";
import { deliveryRevision } from "./delivery-revision";
import { discardSeedanceCapture, originalName } from "./gallery-original";
import { stagingWriters } from "./gallery-staging";
import { deliveryIdentity } from "./job-delivery";
import { pairRemoval } from "./pair-removal";
import {
	type Charge,
	completedRemoval,
	pendingReceipt,
	removalReservations,
} from "./pair-removal-receipt";
import { providerStore } from "./provider-store";
import { reviewSignerIn } from "./review-signature";
import { bytes } from "./seedance-pair-staging.fixture";

const replacements = models.flatMap((model) =>
	["candidate", "retirement"].map((kind) => ({ model, kind })),
);
test.each(replacements)(
	"$model joint removal requires its own receipt with a pending $kind",
	async ({ model, kind }) => {
		await using f = await openDelivery();
		const pair = await pendingReplacement(f, undefined, model);
		const { h, prior, slot, row, writer } = pair;
		if (kind === "retirement") await pair.finish(slot.position);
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
		expect(intent?.charges).toMatchObject([{ kind, token: writer.token }]);
		expect(intent?.files).toContainEqual(
			expect.objectContaining({
				role: kind === "retirement" ? "displaced" : "candidate",
				revision: row.revision,
			}),
		);
		expect(await happy.hasPending()).toBeFalse();
		expect(await happy.finish(id, () => true, unlink)).toBe("quarantined");
		expect(unlink).not.toHaveBeenCalled();
		expect(await f.db.use((db) => stagingWriters(db))).toBeEmpty();
		expect(await f.db.use((db) => stagingWriters(db, "recovery"))).toHaveLength(1);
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

test.each(["missing signer", "retired Fast agreement", "tampered receipt"])(
	"%s blocks joint cleanup and rollback without releasing the writer charge",
	async (fault) => {
		await using f = await openDelivery();
		const { h, save, imageWriter } = await setup(f);
		const { id, task_id, submission_recorded_at, expires_at } = h.row;
		await save(1);
		const [clip] = await originalStorage(f.db).list(id);
		const removal = pairRemoval(f.db, () => true, "seedance");
		const intent = await removal.fence(id, 1, clip.revision, "remove-both", () => {});
		if (!intent) throw Error("Missing removal receipt");
		const run = (query: SQL) => f.db.use((db) => db.run(query));
		let revision = clip.revision;
		if (fault === "retired Fast agreement") {
			// Bind the file and receipt to a genuine replay-only agreement.
			if (!task_id || submission_recorded_at === null || expires_at === null)
				throw Error("Missing Fast task");
			const sign = await f.db.use(reviewSignerIn);
			const { prior, sealed } = historicalFastPair(h.row, sign);
			const contract = seedanceTaskContract(sealed(prior), sign, task_id, submission_recorded_at);
			const old = { ...h.row, contract };
			expect(validSeedancePairAgreement(old, sign, "replay")).toBeTrue();
			const [file] = intent.files;
			revision = deliveryRevision(old, file.attempt, file.position, file.digest);
			file.revision = revision;
			const expiry = { type: "integer", value: String(expires_at) };
			const seal = sign("pair-removal-v1", deliveryIdentity(old), expiry, intent);
			const receipt = JSON.stringify({ pairRemoval: intent, seal });
			await fs.rename(clip.path, `${f.db.directory}/original-${revision}`);
			await run(sql`UPDATE gallery_original_removal SET revision=${revision} WHERE job_id=${id}`);
			await run(
				sql`UPDATE image_job SET contract=${contract},save_outcome=${receipt} WHERE id=${id}`,
			);
		} else if (fault === "missing signer") await run(sql`DELETE FROM image_review_key`);
		else
			await run(
				sql`UPDATE image_job SET save_outcome=json_set(save_outcome,'$.seal','invalid') WHERE id=${id}`,
			);
		const unlink = mock(async () => {});
		expect(await removal.finish(id, () => true, unlink)).toBe("quarantined");
		await expect(
			discardSeedanceCapture(f.db, "another-job", "a".repeat(32), unlink),
		).rejects.toThrow("Uncertain revision ownership");
		expect(unlink).not.toHaveBeenCalled();
		expect(await f.db.use((db) => stagingWriters(db, "recovery"))).toEqual([
			{ attempt: imageWriter.token, bytes },
		]);
		expect(await Bun.file(`${f.db.directory}/original-${revision}`).exists()).toBeTrue();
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
	const writers = () => f.db.use((db) => stagingWriters(db));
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
	const unlink = mock(async () => {});
	await discardSeedanceCapture(f.db, "another-job", "a".repeat(32), unlink);
	expect(unlink).toHaveBeenCalledTimes(1);
});

test.each(models)("%s a simulated unlink cannot release a service removal", async (model) => {
	await using f = await openDelivery();
	const { h, slot, prior, row, writer, charged, finish } = await pendingReplacement(
		f,
		undefined,
		model,
	);
	if (model === models[1]) await finish(slot.position);
	const id = h.row.id;
	const signal = new AbortController().signal;
	const remove = (mode: "remove-both" | "retry") =>
		h.tracker.removePair(id, slot.position, prior.revision, mode, signal);
	{
		using _busy = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
		expect(await remove("remove-both")).toBe("pending");
	}
	const simulation = pairRemoval(f.db, () => true, "seedance");
	const unlink = mock(async () => {});
	expect(await simulation.finish(id, () => true, unlink)).toBe("quarantined");
	expect(unlink).not.toHaveBeenCalled();
	expect(await simulation.hasPending()).toBeFalse();
	expect(await simulation.pending()).toBeEmpty();
	expect(
		await simulation.fence(id, slot.position, prior.revision, "retry", () => {}),
	).toBeUndefined();
	expect(() => pairRemoval(f.db, () => true, "seedance-service" as "seedance")).toThrow(
		"Invalid removal profile",
	);
	const pending = () => f.db.use((db) => pendingReceipt(db, id, "seedance-service"));
	const receipt = await pending();
	if (!receipt) throw Error("Missing service receipt");
	expect(receipt).not.toHaveProperty("confirm");
	expect(receipt.intent.files).toHaveLength(3);
	const files = async (present: boolean) => {
		for (const { revision } of receipt.intent.files)
			expect(await Bun.file(`${f.db.directory}/${originalName(revision)}`).exists()).toBe(present);
	};
	await files(true);
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	expect(await f.db.use((db) => stagingWriters(db))).toBeEmpty();
	expect(await f.db.use((db) => stagingWriters(db, "recovery"))).toEqual([
		{ attempt: writer.token, bytes },
	]);
	expect(await f.db.use(removalReservations)).toBeUndefined();
	const discard = mock(async () => {});
	await discardSeedanceCapture(f.db, "another-job", "a".repeat(32), discard);
	expect(discard).toHaveBeenCalledTimes(1);
	expect(await remove("retry")).toBe("complete");
	await files(false);
	expect(await charged()).toBeUndefined();
	expect(await f.db.use((db) => completedRemoval(db, id, "seedance"))).toBeUndefined();
	expect(await f.db.use(removalReservations)).toBeUndefined();
	await discardSeedanceCapture(f.db, id, row.revision, discard);
	expect(discard).toHaveBeenCalledTimes(1);
	await discardSeedanceCapture(f.db, "another-job", "a".repeat(32), discard);
	expect(discard).toHaveBeenCalledTimes(2);
});

test.each(models)(
	"%s removes a promoted frame and pending video with both charges",
	async (model) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f, model);
		const { id } = h.row;
		await save(2, frame.subarray(0, -2));
		await finish(2);
		await save(1, clip.subarray(0, -1));
		await finish(1);
		const originals = await originalStorage(f.db).list(id);
		for (const position of [2, 1] as const) {
			const prior = originals.find((x) => x.position === position);
			const slot = (await h.slots()).find((x) => x.position === position);
			if (!prior || !slot) throw Error("Missing replacement slot or original");
			h.controls.time = Math.max(h.controls.time, slot.due);
			const writer = await h.take(
				{ ...slot, previousRevision: prior.revision },
				h.tracker.claimReplacement,
			);
			expect(
				await h.tracker.capture(writer, {
					resolve: async () => "93.184.216.34",
					request: async () => new Response(position === 2 ? frame : clip),
				}),
			).toBe("saved");
			if (position === 2) await finish(position);
		}
		const video = originals.find((x) => x.position === 1);
		if (!video) throw Error("Missing original video");
		const remove = (mode: "remove-both" | "retry") =>
			h.tracker.removePair(id, 1, video.revision, mode, new AbortController().signal);
		{
			using _busy = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
			expect(await remove("remove-both")).toBe("pending");
		}
		const receipt = await f.db.use((db) => pendingReceipt(db, id, "seedance-service"));
		if (!receipt) throw Error("Missing service receipt");
		const { files, charges } = receipt.intent;
		expect(files.map((file) => file.role)).toEqual([
			"primary",
			"displaced",
			"primary",
			"candidate",
		]);
		expect(charges).toMatchObject([
			{ kind: "retirement", position: 2, token: files[0].attempt },
			{ kind: "candidate", position: 1, token: files[3].attempt },
		]);
		const reserved = () => f.db.use((db) => stagingWriters(db, "recovery"));
		expect(await reserved()).toHaveLength(2);
		expect(await remove("retry")).toBe("complete");
		expect(await reserved()).toBeEmpty();
		for (const file of files)
			expect(
				await Bun.file(`${f.db.directory}/${originalName(file.revision)}`).exists(),
			).toBeFalse();
	},
);

test.each(models)("%s validates the service receipt on every read", async (model) => {
	await using f = await openDelivery();
	const { h, prior, slot, row, charged, finish } = await pendingReplacement(f, undefined, model);
	if (model === models[1]) await finish(slot.position);
	const { id, expires_at } = h.row;
	const remove = (mode: "remove-both" | "retry") =>
		h.tracker.removePair(id, slot.position, prior.revision, mode, new AbortController().signal);
	{
		using _busy = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
		expect(await remove("remove-both")).toBe("pending");
	}
	const pending = () => f.db.use((db) => pendingReceipt(db, id, "seedance-service"));
	const valid = await pending();
	if (!valid) throw Error("Missing service receipt");
	const { pairRemoval: body, seal } = JSON.parse(valid.raw);
	const sign = await f.db.use(reviewSignerIn);
	const identity = deliveryIdentity(h.row);
	const expiry = { type: "integer", value: String(expires_at) };
	const store = (raw: string) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET save_outcome=${raw} WHERE id=${id}`));
	const signed = (pairRemoval: unknown, purpose = "seedance-service-removal-v1") =>
		JSON.stringify({ pairRemoval, seal: sign(purpose, identity, expiry, pairRemoval) });
	expect(signed(body)).toBe(valid.raw);
	const [charge] = valid.intent.charges;
	const { files } = valid.intent;
	const images = files.filter((file) => file.position === 2);
	const videos = files.filter((file) => file.position === 1);
	const extra = files.find((file) => file.role !== "primary");
	if (!extra) throw Error("Missing replacement");
	const sibling = slot.position === 2 ? videos[0] : images[0];
	const changeSibling = (changes: Partial<typeof sibling>) =>
		files.map((file) => (file === sibling ? { ...file, ...changes } : file));
	const stage = ({ position, token }: Charge) =>
		f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_staging SET media_position=${position}, attempt=${token} WHERE job_id=${id}`,
			),
		);
	// Keep staging consistent so only the link between charge and file can reject the receipt.
	for (const wrong of [
		{ ...charge, token: sibling.attempt },
		{ ...charge, position: sibling.position },
	]) {
		await stage(wrong);
		await store(signed({ ...body, charges: [wrong] }));
		expect(await pending()).toBeUndefined();
	}
	await stage(charge);
	for (const raw of [
		signed(body, "pair-removal-v1"),
		signed({ ...body, removalId: "invalid" }),
		signed({ ...body, files: changeSibling({ generation: 2 }) }),
		signed({ ...body, files: changeSibling({ available: 2 }) }),
		signed({ ...body, files: [...videos, ...images] }),
		signed({
			...body,
			files: slot.position === 2 ? [images[0], videos[0], extra] : [images[0], extra, videos[0]],
		}),
		signed({ ...body, selected: { position: slot.position, revision: row.revision } }),
		signed({ ...body, charges: [{ ...charge, kind: "transfer" }] }),
		signed({ ...body, charges: [{ ...charge, generation: 2 }] }),
		signed({ ...body, extra: true }),
	]) {
		await store(raw);
		expect(await pending()).toBeUndefined();
		expect(await f.db.use((db) => stagingWriters(db))).toHaveLength(1);
	}
	// Even a valid receipt for the same files is not this tracker's operation.
	await store(signed({ ...body, removalId: crypto.randomUUID() }));
	expect(await pending()).toBeDefined();
	expect(await remove("retry")).toBe("refused");
	expect(await charged()).toBeDefined();
	expect(await Bun.file(prior.path).exists()).toBeTrue();
	await store(valid.raw);
	expect(await remove("retry")).toBe("complete");
	const proof = () => f.db.use((db) => completedRemoval(db, id, "seedance-service"));
	const confirmed = await proof();
	if (!confirmed) throw Error("Missing confirmation");
	const confirm = (receiptSeal: string) =>
		JSON.stringify({
			pairRemoved: 3,
			receiptSeal,
			seal: sign(
				"seedance-service-removed-v1",
				identity,
				expiry,
				"removed",
				body.members,
				receiptSeal,
			),
		});
	expect(confirm(seal)).toBe(confirmed);
	await store(confirmed.replace(seal, "0".repeat(64)));
	expect(await proof()).toBeUndefined();
	await store(confirm("bad"));
	expect(await proof()).toBeUndefined();
});
