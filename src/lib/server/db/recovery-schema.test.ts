import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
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
