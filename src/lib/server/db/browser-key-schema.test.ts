import { expect, test } from "bun:test";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { insertSession, newLogin } from "./access-store";
import { initializeSchema } from "./installation-schema";

test("one session per key and unique IDs; only a sign-in proof names a key", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await initializeSchema(db, crypto.randomUUID());
		await db.run(sql`INSERT INTO owner VALUES (1, 'owner', 'hash', 1)`);
		const first = newLogin();
		await db.run(insertSession("key-a", first, 1));
		await expect(db.run(insertSession("key-a", newLogin(), 1)).execute()).rejects.toThrow();
		await expect(
			db.run(insertSession("key-b", { ...newLogin(), sessionId: first.sessionId }, 1)).execute(),
		).rejects.toThrow();
		await expect(
			db.run(insertSession("key-b", { ...newLogin(), loginId: first.loginId }, 1)).execute(),
		).rejects.toThrow();
		await db.run(insertSession("key-b", newLogin(), 1));
		const proof = (digest: string, purpose: string, key: string | null) =>
			db
				.run(sql`INSERT INTO owner_proof (digest, owner_id, method, primary_revision, revision, origin, purpose, session_digest, candidate, expires, public_key)
				VALUES (${digest}, 1, 'password', 0, 0, 'o', ${purpose}, NULL, NULL, 9, ${key})`)
				.execute();
		await proof("signin", "signin", "key-a");
		await proof("enable", "enable", null);
		await expect(proof("keyless", "signin", null)).rejects.toThrow();
		await expect(proof("keyed", "enable", "key-a")).rejects.toThrow();
	} finally {
		await client.close();
	}
});
