import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";

test("a model refusal is unique per provider, model and credential revision", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		try {
			expect(await installation.use((db) => db.all(sql`SELECT * FROM model_refusal`))).toEqual([]);
			// One refusal per provider, model and credential revision.
			await installation.use((db) =>
				db.run(sql`INSERT INTO model_refusal(provider,model,credential_revision,refused_at,job_id)
					VALUES ('poyo','flux-dev',1,10,'saved')`),
			);
			const repeated = await installation
				.use((db) =>
					db.run(sql`INSERT INTO model_refusal(provider,model,credential_revision,refused_at,job_id)
						VALUES ('poyo','flux-dev',1,11,'slot')`),
				)
				.then(
					() => null,
					(error: unknown) => error,
				);
			expect(repeated).toBeInstanceOf(Error);
		} finally {
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
