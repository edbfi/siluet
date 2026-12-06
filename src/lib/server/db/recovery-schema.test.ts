import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";
import { currentSchema, schemaFingerprint, verifyRecoverySchema } from "./recovery-schema";

test("a fresh installation produces the recorded schema and recovery accepts it", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		await installation.use(async (db) => {
			expect(await schemaFingerprint(db)).toBe(currentSchema);
			await expect(verifyRecoverySchema(db)).resolves.toBeUndefined();
		});
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("recovery refuses a damaged row even when the schema and required seeds match", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		await installation.use(async (db) => {
			await db.run(sql`PRAGMA ignore_check_constraints=ON`);
			await db.run(sql`UPDATE media_cleaning SET revision=-1 WHERE singleton=1`);
			await db.run(sql`PRAGMA ignore_check_constraints=OFF`);
			await expect(verifyRecoverySchema(db)).rejects.toThrow("Damaged studio storage.");
		});
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
