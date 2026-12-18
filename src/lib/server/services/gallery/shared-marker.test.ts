import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { standardProfile } from "../../../shared/gallery/limits";
import { galleryStagingStore, imageStagingLimit } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { saveIntentStore } from "../../db/save-intent";
import { originalClaimSql } from "../../db/set-retry";
import { hasOriginalClaim } from "../queue/contracts/original-claim";
import { type DeliveryFixture, delivery, now, openDelivery } from "./original-delivery.fixture";
import { completedSeedream } from "./single-delivery.fixture";

const shared = "01a3185c-5000-7678-9abc-def012345678";

test("SQL and services recognize the shared ID alone and leave v4 and v6 separate", async () => {
	await using f = await openDelivery();
	for (const version of [4, 6, 7]) {
		const id = shared.replace("-7", `-${version}`);
		const row = await f.db.use((tx) =>
			tx.get<{ marked: number }>(sql`SELECT ${originalClaimSql} AS marked FROM
				(SELECT ${id} AS id,'plain' AS binding,NULL AS contract) image_job`),
		);
		expect({
			sql: row?.marked,
			service: hasOriginalClaim({ id, binding: "plain", contract: null }),
		}).toEqual({ sql: Number(version === 7), service: version === 7 });
	}
});

async function stripped(f: DeliveryFixture) {
	const job = await completedSeedream(f);
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET id=${shared},binding='plain',contract=NULL WHERE id=${job.id}`),
	);
	await f.restart();
}

test("a stripped shared ID cannot claim ordinary staging space", async () => {
	await using f = await openDelivery();
	await stripped(f);
	const staging = galleryStagingStore(f.db);
	await staging.enqueue(shared);
	await saveIntentStore(f.db).claimStaged(shared, crypto.randomUUID(), {
		bytes: standardProfile.bytes,
		limit: imageStagingLimit,
		clock: () => now,
		canSchedule: () => true,
	});
	expect(await staging.charged()).toBeEmpty();
	expect((await imageJobStore(f.db).get(shared))?.save_attempt).toBeNull();
});

test("Save holds a stripped shared ID before ordinary transfer after restart", async () => {
	await using f = await openDelivery();
	await stripped(f);
	f.start(undefined, undefined, null, undefined, () => ({ url: delivery.url, fallback: null }));
	await f.worker?.idle();
	expect(f.calls).toBeEmpty();
	expect(await imageJobStore(f.db).get(shared)).toMatchObject({
		save_hold: "unsupported",
		save_due: null,
		save_attempt: null,
		save_tries: 0,
	});
});
