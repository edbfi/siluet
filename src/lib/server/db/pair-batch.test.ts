import { expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { capture } from "../services/queue/contracts/original-delivery";
import { completedPair, pairObservation } from "../services/queue/happywan-pair.fixture";
import { deliveryRevision } from "./delivery-revision";
import { settledPairBatch } from "./pair-batch";
import { firstPairWork, recordPairIntents } from "./pair-completion";

test("settle batches match the individual reader through replacement, cleanup and outside ownership conflicts", async () => {
	await using f = await openDelivery();
	const job = await completedPair(f.db);
	const other = await completedPair(f.db);
	const time = now + 15000;
	const reply = await pairObservation();
	const ids = [job.id, other.id];
	await f.db.use(async (db) => {
		await db.transaction(async (tx) => {
			for (const row of [job, other]) await recordPairIntents(tx, row, reply, time);
		});
		const parity = async (expected: string[]) => {
			const singles = [];
			for (const id of ids) singles.push(await firstPairWork(db, id, time, "settle"));
			using reads = spyOn(db, "all");
			using gets = spyOn(db, "get");
			const rows = await settledPairBatch(db, ["invalid", ...ids], time);
			expect(reads.mock.calls.length + gets.mock.calls.length).toBeLessThanOrEqual(10);
			expect([...rows.keys()].sort()).toEqual([...expected].sort());
			expect(ids.map((id) => rows.get(id))).toEqual(singles);
		};
		await parity(ids);
		await expect(settledPairBatch(db, [job.id, job.id], time)).rejects.toThrow();
		await expect(
			settledPairBatch(
				db,
				Array.from({ length: 17 }, () => crypto.randomUUID()),
				time,
			),
		).rejects.toThrow();
		await expect(settledPairBatch(db, ids, Infinity)).rejects.toThrow();
		const cleanup = crypto.randomUUID();
		await db.run(
			sql`UPDATE gallery_staging SET bytes=${capture.bytes},attempt=${cleanup} WHERE job_id=${other.id} AND media_position=2`,
		);
		const digest = "e".repeat(64);
		const tokens = [crypto.randomUUID(), crypto.randomUUID()];
		const replacements = [crypto.randomUUID(), crypto.randomUUID()];
		for (const position of [1, 2] as const) {
			const kind = position === 1 ? "video" : "image";
			const primary = tokens[position - 1];
			const survivor = deliveryRevision(job, primary, position, digest);
			const token = replacements[position - 1];
			const revision = deliveryRevision(job, token, position, digest);
			const staged = await db.get<{
				rank: number;
			}>(sql`UPDATE gallery_staging SET bytes=${capture.bytes},attempt=${token}
				WHERE job_id=${job.id} AND media_position=${position} RETURNING position AS rank`);
			const retirement = {
				kind: "rejected",
				revision,
				attempt: token,
				digest,
				position,
				generation: 1,
				role: kind,
				survivor,
				token,
				rank: staged?.rank,
			};
			const details = JSON.stringify({
				retryUntil: time + 60000,
				...(position === 1 ? { previousRevision: survivor } : { retirement }),
			});
			await db.run(sql`UPDATE gallery_pair_member SET outcome='damaged',due=NULL,tries=1,hold=${position === 1 ? null : "failed"},details=${details}
				WHERE job_id=${job.id} AND position=${position}`);
			await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,reason,available,candidate)
				VALUES(${job.id},${position},${survivor},${primary},${kind},3,'1/2/3',${digest},'damaged','decode',1,0)`);
			if (position === 1)
				await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES(${job.id},1,${revision},${token},'video',3,'1/2/3',${digest},'pending',1,1)`);
			else await db.run(sql`INSERT INTO gallery_original_removal VALUES(${job.id},${revision})`);
		}
		await parity(ids);
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,save_attempt)
			VALUES('outside','fixture','poyo',1,'{}','completed','fixture',1,${cleanup})`);
		await parity([job.id]);
		await db.run(
			sql`UPDATE gallery_pair_member SET attempt=${cleanup},claimed_at=${time} WHERE job_id=${other.id} AND position=2`,
		);
		await parity([job.id]);
		await db.run(sql`UPDATE image_job SET save_attempt=NULL WHERE id='outside'`);
		await parity(ids);
		// A claim or second writer outside the batch also disqualifies a
		// replacement candidate and the file awaiting retirement.
		for (const token of replacements) {
			await db.run(sql`UPDATE image_job SET save_attempt=${token} WHERE id='outside'`);
			await parity([other.id]);
		}
		await db.run(sql`UPDATE image_job SET save_attempt=NULL WHERE id='outside'`);
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
			VALUES('outside',1,${"b".repeat(32)},${tokens[0]},'video',3,'1/2/3',${digest},'verified',1,0)`);
		await parity([other.id]);
		for (const token of replacements) {
			await db.run(
				sql`UPDATE gallery_original SET writing_attempt=${token} WHERE job_id='outside'`,
			);
			await parity([other.id]);
		}
		await db.run(sql`UPDATE gallery_original SET revision=(SELECT revision FROM gallery_original_removal WHERE job_id=${job.id}),
			writing_attempt=${crypto.randomUUID()} WHERE job_id='outside'`);
		await parity([other.id]);
		await db.run(sql`DELETE FROM gallery_original WHERE job_id='outside'`);
		await db.run(
			sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retirement.attempt',json('[1]')) WHERE job_id=${job.id} AND position=2`,
		);
		await parity([other.id]);
		await db.run(
			sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retirement.attempt',json_extract(details,'$.retirement.token')) WHERE job_id=${job.id} AND position=2`,
		);
		await parity(ids);
		// After promotion the retired writer differs from the survivor's
		// staging token. Its old token must not be reserved at another rank.
		await db.run(
			sql`UPDATE gallery_staging SET attempt=${tokens[1]} WHERE job_id=${job.id} AND media_position=2`,
		);
		await db.run(sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retirement.kind','promoted','$.retirement.token',${tokens[1]})
            WHERE job_id=${job.id} AND position=2`);
		await parity(ids);
		await db.run(
			sql`INSERT INTO gallery_staging(job_id,attempt,bytes) VALUES('outside',${replacements[1]},${capture.bytes})`,
		);
		await parity([other.id]);
		await db.run(sql`DELETE FROM gallery_staging WHERE job_id='outside'`);
		await parity(ids);
		await db.run(
			sql`INSERT INTO gallery_original_removal VALUES (${job.id},${"a".repeat(32)}),(${job.id},${"b".repeat(32)})`,
		);
		await parity([other.id]);
	});
});
