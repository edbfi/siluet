import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { type SQL, sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";

test("the inventory CHECKs refuse every malformed row", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	const refused = (statement: SQL) =>
		installation
			.use((db) => db.run(statement))
			.then(
				() => null,
				(error: unknown) => error,
			);
	const row = (
		provider: string,
		scope: string,
		outcome: string,
		models: string | null,
		generation = 1,
	) =>
		sql`INSERT INTO provider_inventory(provider,origin,scope,revision,generation,checked_at,outcome,models)
			VALUES (${provider},'https://toapis.com',${scope},1,${generation},10,${outcome},${models})`;
	try {
		for (const statement of [
			row("poyo", "image", "succeeded", "[]"),
			row("toapis", "audio", "succeeded", "[]"),
			row("toapis", "image", "listed", "[]"),
			row("toapis", "image", "succeeded", null),
			row("toapis", "image", "succeeded", "{}"),
			row("toapis", "image", "succeeded", '"a"'),
			row("toapis", "image", "succeeded", "x"),
			row("toapis", "image", "rejected", "[]"),
			row("toapis", "image", "unavailable", '["a"]'),
			row("toapis", "image", "succeeded", "[]", 0),
			sql`INSERT INTO provider_inventory_generation VALUES ('toapis','https://toapis.com','image',0)`,
			sql`INSERT INTO provider_inventory_generation VALUES ('poyo','https://toapis.com','image',1)`,
			sql`INSERT INTO provider_inventory_generation VALUES ('toapis','https://toapis.com','text',1)`,
		]) {
			// A CHECK failure, never a JSON parse error: malformed JSON such as `x` must reach the
			// COALESCE form and fail the constraint.
			const error = await refused(statement);
			expect(String((error as Error | null)?.cause)).toMatch(/CHECK constraint failed/i);
		}
		for (const statement of [
			row("toapis", "image", "succeeded", "[]"),
			row("toapis", "video", "succeeded", '["a"]'),
			sql`INSERT INTO provider_inventory_generation VALUES ('toapis','https://toapis.com','image',1)`,
		])
			expect(await refused(statement)).toBeNull();
		// One snapshot per provider, origin, scope and revision.
		expect(await refused(row("toapis", "image", "rejected", null))).toBeInstanceOf(Error);
		const rejected = sql`INSERT INTO provider_inventory(provider,origin,scope,revision,generation,checked_at,outcome,models)
			VALUES ('toapis','https://toapis.com','image',2,1,10,'rejected',NULL)`;
		expect(await refused(rejected)).toBeNull();
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
