import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StudioDatabase } from "./installation";
export const currentSchema = "5c8392094544efde75ce93f265cf9e337f20f119db6184258b9b4df66dbe6b72";

/** SHA-256 of the installation's non-internal DDL. */
export async function schemaFingerprint(db: StudioDatabase) {
	const schema = await db.all(
		sql`SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY type,name`,
	);
	return createHash("sha256").update(JSON.stringify(schema)).digest("hex");
}
export async function verifyInstallationSchema(db: StudioDatabase) {
	if ((await schemaFingerprint(db)) !== currentSchema)
		throw new Error("Unrecognized studio schema.");
	const version = await db.get<{ version: number }>(
		sql`SELECT version FROM installation_schema WHERE singleton=1`,
	);
	const key = await db.get<{ secret: string }>(
		sql`SELECT secret FROM image_review_key WHERE singleton=1`,
	);
	if (
		version?.version !== 15 ||
		typeof key?.secret !== "string" ||
		key.secret.length !== 64 ||
		/[^0-9a-f]/.test(key.secret)
	)
		throw new Error("Invalid installation seed.");
	for (const table of ["provider_credential", "provider_gate"]) {
		const rows = await db.all<{ provider: string }>(
			sql`SELECT provider FROM ${sql.identifier(table)} ORDER BY provider`,
		);
		if (rows.length !== 2 || rows[0].provider !== "poyo" || rows[1].provider !== "toapis")
			throw new Error("Invalid provider seed.");
	}
	const seeds =
		await db.get(sql`SELECT 1 FROM owner_security, factor_budget, media_cleaning, prompt_storage
		WHERE owner_security.singleton=1 AND factor_budget.singleton=1 AND media_cleaning.singleton=1
		AND prompt_storage.singleton=1`);
	if (!seeds) throw new Error("Missing installation seed.");
}

export async function verifyRecoverySchema(db: StudioDatabase) {
	await verifyInstallationSchema(db);
	const integrity = await db.all<{ integrity_check: string }>(sql`PRAGMA integrity_check`);
	if (integrity.length !== 1 || integrity[0].integrity_check !== "ok")
		throw new Error("Damaged studio storage.");
}
