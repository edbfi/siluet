import { expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";
import { originalName } from "../../db/gallery-original";
import { pairRemoval } from "../../db/pair-removal";
import { completedRemoval, pendingReceipt } from "../../db/pair-removal-receipt";
import { models } from "../queue/seedance-pair.fixture";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { pendingReplacement } from "./seedance-pair-verification.fixture";

type Fault =
	| "rollback"
	| "uncertain rollback"
	| "lost fence"
	| "uncertain fence"
	| "missing signer"
	| "lost confirmation"
	| "uncertain confirmation";

async function interrupt(
	f: DeliveryFixture,
	{ h, slot, prior, charged }: Awaited<ReturnType<typeof pendingReplacement>>,
	fault: Fault,
) {
	const id = h.row.id;
	const signal = new AbortController().signal;
	const remove = (mode: "remove-both" | "retry") =>
		h.tracker.removePair(id, slot.position, prior.revision, mode, signal);
	const use = f.db.use;
	let proposed: Awaited<ReturnType<typeof pendingReceipt>>;
	let signer: { secret: string } | undefined;
	let interrupted = false;
	let checkedUnderLock = false;

	// Throw inside the real transaction for rollback, after commit for a lost reply.
	using _use = spyOn(f.db, "use").mockImplementation((work) =>
		use(async (db) => {
			if (interrupted) return work(db);
			const transaction = db.transaction.bind(db);
			using _tx = spyOn(db, "transaction").mockImplementation(async (run, options) => {
				if (interrupted) {
					checkedUnderLock = true;
					if (fault.startsWith("uncertain ")) throw Error("reconciliation unavailable");
					return transaction(run, options);
				}
				const result = await transaction(async (tx) => {
					const value = await run(tx);
					proposed ??= await pendingReceipt(tx, id, "seedance-service");
					if (!proposed) return value;
					if (fault === "lost confirmation" || fault === "uncertain confirmation") {
						if (!(await completedRemoval(tx, id, "seedance-service"))) return value;
					}
					interrupted = true;
					if (fault === "rollback" || fault === "uncertain rollback") tx.rollback();
					return value;
				}, options);
				if (!interrupted) return result;
				if (fault === "missing signer")
					signer = await db.get(sql`DELETE FROM image_review_key RETURNING secret`);
				throw Error("lost commit reply");
			});
			return await work(db);
		}),
	);

	expect(h.timers.size).toBe(1);
	const result = await remove("remove-both");
	expect(checkedUnderLock).toBeTrue();
	if (!proposed) throw Error("No proposed Seedance removal");
	const { raw, intent } = proposed;
	const { seal, pairRemoval: proposal } = JSON.parse(raw);
	expect(seal).toMatch(/^[a-f0-9]{64}$/);
	expect(proposal.selected).toEqual({ position: slot.position, revision: prior.revision });
	expect(proposal.removalId).toMatch(
		/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
	);
	expect(intent.files).toHaveLength(3);
	const files = async (present: boolean) => {
		for (const { revision } of intent.files)
			expect(await Bun.file(`${f.db.directory}/${originalName(revision)}`).exists()).toBe(present);
	};
	return {
		raw,
		proposal,
		result,
		files,
		signer,
		charged,
		timers: h.timers,
		retry: () => remove("retry"),
		simulate: () =>
			pairRemoval(f.db, () => true, "seedance").fence(
				id,
				slot.position,
				prior.revision,
				"remove-both",
				() => {},
			),
		simulatedReceipt: () => use((db) => pendingReceipt(db, id, "seedance")),
		receipt: () => use((db) => pendingReceipt(db, id, "seedance-service")),
		async expectConfirmed() {
			const confirmation = await use((db) => completedRemoval(db, id, "seedance-service"));
			if (!confirmation) throw Error("No confirmed Seedance removal");
			expect(JSON.parse(confirmation)).toEqual({
				pairRemoved: 3,
				receiptSeal: seal,
				seal: expect.stringMatching(/^[a-f0-9]{64}$/),
			});
		},
	};
}

for (const fault of ["rollback", "uncertain rollback"] as const) {
	test.each(models)(`%s refuses to adopt a simulated v1 receipt after ${fault}`, async (model) => {
		await using f = await openDelivery();
		const r = await interrupt(f, await pendingReplacement(f, undefined, model), fault);
		expect(r.result).toBe(fault === "rollback" ? "refused" : "pending");
		expect(r.timers.size).toBe(1);
		expect(await r.receipt()).toBeUndefined();
		expect(await r.simulate()).toBeDefined();
		const simulated = await r.simulatedReceipt();
		if (!simulated) throw Error("No simulated Seedance removal");
		expect(simulated.raw).not.toBe(r.raw);
		expect(await r.receipt()).toBeUndefined();
		expect(await r.retry()).toBe("refused");
		expect((await r.simulatedReceipt())?.raw).toBe(simulated.raw);
		expect(await r.charged()).toBeDefined();
		await r.files(true);
	});
}

test.each(models)(
	"%s issues a fresh removal ID for the same pair after rollback",
	async (model) => {
		await using f = await openDelivery();
		const pair = await pendingReplacement(f, undefined, model);
		const first = await interrupt(f, pair, "rollback");
		expect(first.result).toBe("refused");
		expect(await first.receipt()).toBeUndefined();
		const second = await interrupt(f, pair, "lost fence");
		expect(second.result).toBe("complete");
		expect(second.proposal.removalId).not.toBe(first.proposal.removalId);
		expect(second.proposal).toEqual({ ...first.proposal, removalId: second.proposal.removalId });
		await second.expectConfirmed();
		await second.files(false);
	},
);

test.each(models)("%s refuses cleanup after an unreconciled committed fence", async (model) => {
	await using f = await openDelivery();
	const r = await interrupt(f, await pendingReplacement(f, undefined, model), "uncertain fence");
	expect(r.result).toBe("pending");
	expect(r.timers.size).toBe(1);
	expect((await r.receipt())?.raw).toBe(r.raw);
	expect(await r.retry()).toBe("refused");
	expect(await r.charged()).toBeDefined();
	await r.files(true);
});

test.each(models)("%s retains a committed fence while its signer is missing", async (model) => {
	await using f = await openDelivery();
	const r = await interrupt(f, await pendingReplacement(f, undefined, model), "missing signer");
	expect(r.result).toBe("pending");
	expect(r.timers.size).toBe(0);
	expect(await r.receipt()).toBeUndefined();
	expect(await r.retry()).toBe("refused");
	expect(await r.charged()).toBeDefined();
	await r.files(true);
	if (!r.signer) throw Error("No signer to restore");
	const { secret } = r.signer;
	await f.db.use((db) => db.run(sql`INSERT INTO image_review_key VALUES (1,${secret})`));
	expect((await r.receipt())?.raw === r.raw).toBeTrue();
	expect(await r.retry()).toBe("complete");
	await r.expectConfirmed();
	await r.files(false);
});

for (const fault of ["lost fence", "lost confirmation", "uncertain confirmation"] as const) {
	test.each(models)(`%s reconciles the ${fault} reply`, async (model) => {
		await using f = await openDelivery();
		const r = await interrupt(f, await pendingReplacement(f, undefined, model), fault);
		expect(r.result).toBe(fault === "uncertain confirmation" ? "pending" : "complete");
		expect(r.timers.size).toBe(0);
		await r.expectConfirmed();
		expect(await r.retry()).toBe("refused");
		await r.files(false);
	});
}
