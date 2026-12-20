import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { originalName, originalRecords } from "../../db/gallery-original";
import { setup } from "../jobs/pair-handoff.fixture";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";

test("ordinary startup and replacement cleanup preserve an unbound pair tombstone, even after losing both markers", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const revision = "c".repeat(32);
	const path = join(f.db.directory, originalName(revision));
	await writeFile(path, "retiring");
	await f.db.use(async (db) => {
		await db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`);
		await db.run(sql`UPDATE image_job SET binding='lost',contract=NULL WHERE id=${h.id}`);
	});
	await h.jobs.close();
	await f.restart();
	await originalStorage(f.db).retryRetired(h.id);
	await originalRecords(f.db).finishRemoval(revision);
	expect(
		await f.db.use((db) => db.all(sql`SELECT revision FROM gallery_original_removal`)),
	).toEqual([{ revision }]);
	expect(await readFile(path, "utf8")).toBe("retiring");
});
