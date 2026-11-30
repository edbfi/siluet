import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StudioDatabase } from "./installation";
import { installationMigrations } from "./migrations";
import { DirectoryPolicyError } from "./private-directory";

// Fingerprint of the non-internal DDL produced by this release's locked migrations.
// Opening the exclusive recovery connection in the native recovery test qualifies this value.
// Turso re-serializes a table's DDL after `DROP COLUMN` (G6b's reference slots), so the stored
// text is Turso 0.8.4's. If a later Turso changes that text, add its fingerprint beside this one
// and never replace it, so installations upgraded under 0.8.4 still open for recovery.
export const currentSchema = "1145856e1a41562b5ddb8001eaf80d444885ac01d4fec7f181a3ae167de9778c";

/** SHA-256 of the installation's non-internal DDL. */
export async function schemaFingerprint(db: StudioDatabase) {
	const schema = await db.all(
		sql`SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY type,name`,
	);
	return createHash("sha256").update(JSON.stringify(schema)).digest("hex");
}
export async function verifyRecoverySchema(db: StudioDatabase) {
	const applied = await db.all<{ name: string }>(
		sql`SELECT name FROM __drizzle_migrations ORDER BY id`,
	);
	const expected = Object.keys(installationMigrations).sort();
	if (
		applied.length > 0 &&
		applied.length < expected.length &&
		applied.every((row, i) => row.name === expected[i])
	)
		throw new DirectoryPolicyError("Start the installed version once, stop it, then run recovery.");
	if (applied.length !== expected.length || applied.some((row, i) => row.name !== expected[i]))
		throw new Error("Unrecognized migration history.");
	if ((await schemaFingerprint(db)) !== currentSchema)
		throw new Error("Unrecognized studio schema.");
	const integrity = await db.all<{ integrity_check: string }>(sql`PRAGMA integrity_check`);
	if (integrity.length !== 1 || integrity[0].integrity_check !== "ok")
		throw new Error("Damaged studio storage.");
}
