import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { imageBatchStore } from "./image-batch-store";
import { openInstallation } from "./installation";
import { providerStore } from "./provider-store";

test("a batch attempt records its provider's image window: 300 s for ToAPIs, 120 s for Poyo.ai", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		const time = 1_800_000_000_000;
		const windows: Record<string, number | undefined> = {};
		for (const [provider, model] of [
			["poyo", "seedream-5.5"],
			["toapis", "doubao-seedream-5-5"],
		] as const) {
			await providerStore(installation).save(provider, `${provider}-key`, time, true, 0);
			await installation.use((db) =>
				db.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
					terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
					VALUES (${provider},${`${provider}-binding`},${provider},1,'{}',1,${model},'generate','terms','batch-terms-v1',1,0,${time},${time + 120_000})`),
			);
			const reserved = await imageBatchStore(installation).reserve(
				provider,
				1,
				() => time,
				() => true,
			);
			if (!("jobId" in reserved) || !reserved.jobId)
				throw new Error(`No ${provider} attempt: ${JSON.stringify(reserved)}`);
			const row = await installation.use((db) =>
				db.get<{ window: number }>(
					sql`SELECT poll_deadline-created_at AS window FROM image_job WHERE id=${reserved.jobId}`,
				),
			);
			windows[provider] = row?.window;
		}
		expect(windows).toEqual({ poyo: 120_000, toapis: 300_000 });
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
