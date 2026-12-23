import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { completedNano } from "../services/queue/nano-continuation.fixture";
import { fileAttemptStore } from "./file-attempt";
import { imageJobStore, skipImageSend } from "./image-job-store";
import { nanoParentIn } from "./nano-continuation";

test("the completed parent authenticates the earliest deadline, task, contract and original signer", async () => {
	const { h, parent } = await completedNano();
	try {
		const read = () => h.db.use((db) => nanoParentIn(db, parent, h.clock()));
		const current = await read();
		expect(current?.cutoff).toBe(h.clock() + 86_400_000);
		expect(current?.digest).toMatch(/^[a-f0-9]{64}$/);
		await h.restart();
		expect((await read())?.digest).toBe(current?.digest);
		for (const patch of [
			sql`UPDATE image_job SET task_id='swapped'`,
			sql`UPDATE image_job SET contract='{}'`,
			sql`UPDATE image_job SET video_terms='{}'`,
			sql`UPDATE image_review_key SET secret=${"ab".repeat(32)}`,
			sql`UPDATE nano_continuation SET cutoff=cutoff+10000`,
			sql`DELETE FROM nano_continuation`,
			sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,task_id) SELECT 'other',binding,provider,revision,quote,state,created_at,model,task_id FROM image_job`,
		]) {
			await h.db
				.use((db) =>
					db.transaction(async (tx) => {
						await tx.run(patch);
						expect(await nanoParentIn(tx, parent, h.clock())).toBeUndefined();
						tx.rollback();
					}),
				)
				.catch((error) => {
					if (error.message !== "Rollback") throw error;
				});
		}
		h.advance(86_400_000);
		expect(await read()).toBeUndefined();
	} finally {
		await h.close();
	}
});

test("Jobs retains refusal, inability to confirm and the cooldown time across restart on both paths", async () => {
	const { h, parent } = await completedNano();
	try {
		const reasons = ["continuation-refused", "continuation-unconfirmed", "cooldown"] as const;
		const now = h.clock();
		const owner = "fixture";
		for (const reason of reasons)
			for (const local of [false, true]) {
				const id = reason + local;
				const until = reason === "cooldown" ? now + 30_000 : null;
				await h.db.use((db) =>
					db.transaction(async (tx) => {
						await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,operation,file_phase,file_owner,file_references)
					SELECT ${id},'nano-continuation-v1:'||binding,provider,revision,quote,'submitting',created_at,model,${local ? "reference-image-edit" : "text-to-image"},${local ? "claimed" : null},${local ? owner : null},${local ? 1 : null} FROM image_job WHERE id=${parent}`);
						if (!local) await skipImageSend(tx, id, reason, now, until);
					}),
				);
				if (local)
					await fileAttemptStore(h.db, owner).stop(
						id,
						{ stop: reason, until: until ?? undefined },
						now,
					);
			}
		await h.db.use((db) =>
			db.transaction(async (tx) => {
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,operation)
					SELECT 'ordinary',binding,provider,revision,quote,'submitting',created_at,model,operation FROM image_job WHERE id=${parent}`);
				await skipImageSend(tx, "ordinary", "cooldown", now, now + 30_000);
			}),
		);
		await h.restart();
		const jobs = await h.summaries();
		expect(jobs.find((j) => j.id === "ordinary")?.message).toContain("Not submitted.");
		for (const reason of reasons)
			for (const local of [false, true]) {
				const id = reason + local;
				const job = await imageJobStore(h.db).get(id);
				expect(local ? job?.file_stop : job?.skipped).toBe(reason);
				const summary = jobs.find((j) => j.id === id);
				expect(summary?.message).toContain(
					reason === "continuation-refused"
						? "declined"
						: reason === "continuation-unconfirmed"
							? "could not confirm"
							: new Date(now + 30_000).toISOString(),
				);
			}
	} finally {
		await h.close();
	}
});
