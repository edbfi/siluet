import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";
import { nextPoyoUploadStart, recordPoyoUploadStart } from "./poyo-upload-window";

test("the tenth attempt fits and the next start waits until the oldest leaves the window", async () => {
	const root = await createOwnerDirectory();
	const db = await openInstallation(root);
	try {
		await db.use((db) =>
			db.transaction(async (tx) => {
				for (let time = 1001; time <= 1010; time++) {
					expect(await nextPoyoUploadStart(tx, time)).toBe(0);
					await recordPoyoUploadStart(tx, time);
				}
				expect(await nextPoyoUploadStart(tx, 61_000)).toBe(61_001);
				expect(await nextPoyoUploadStart(tx, 61_001)).toBe(0);
				await recordPoyoUploadStart(tx, 61_001);
				expect(await nextPoyoUploadStart(tx, 61_001)).toBe(61_002);
			}),
		);
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});
