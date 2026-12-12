import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { galleryLayerMemberSchema, galleryPositionedSchema } from "./gallery-positioned";
import { galleryMissingRetrySchema, galleryStagingSchema } from "./gallery-staging";
import type { InstallationTransaction, StudioDatabase } from "./installation";

const withoutStaging = "8cdf10b44997816919666e88202c03df5f35f129ad70ddbbae935cb2ea15a26c";
// The intermediate v7 layout already owns staging positions and charges.
const stagingWithoutMissingRetry =
	"a7e6502e7a0243e8905c06a33d8296b5e164edc4299c18a47906c706019bc0e3";
const stagingWithMissingRetry = "4e700f58d375ac82842ee52f17805a17f1d847abffa14edaf72d1a36fc648cd6";
export const currentSchema = "bfa66cfb55804325dc2cd59d74aea942f85d356c48cd057e966eb13355ad33fa";

/** SHA-256 of the installation's non-internal DDL. */
export async function schemaFingerprint(db: StudioDatabase | InstallationTransaction) {
	const schema = await db.all(
		sql`SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY type,name`,
	);
	return createHash("sha256").update(JSON.stringify(schema)).digest("hex");
}
export async function verifyInstallationSchema(db: StudioDatabase) {
	const fingerprint = await schemaFingerprint(db);
	if (
		fingerprint !== currentSchema &&
		fingerprint !== withoutStaging &&
		fingerprint !== stagingWithoutMissingRetry &&
		fingerprint !== stagingWithMissingRetry
	)
		throw new Error("Unrecognized studio schema.");
	const version = await db.get<{ version: number }>(
		sql`SELECT version FROM installation_schema WHERE singleton=1`,
	);
	const key = await db.get<{ secret: string }>(
		sql`SELECT secret FROM image_review_key WHERE singleton=1`,
	);
	if (
		version?.version !== 7 ||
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
	return fingerprint;
}

/** Upgrade known older v7 layouts without replacing their data or marker. */
export async function upgradeInstallationSchema(db: StudioDatabase, fingerprint: string) {
	if (fingerprint === currentSchema) return;
	await db.transaction(
		async (tx) => {
			if (fingerprint === withoutStaging) {
				await tx.run(sql.raw(galleryStagingSchema));
				// Freeze the seed to the original v7 layout and its Save eligibility rules.
				await tx.run(sql`INSERT INTO gallery_staging(job_id)
					SELECT id FROM image_job WHERE state='completed' AND save_due IS NOT NULL
					AND save_hold IS NULL AND video_terms IS NULL AND business_id IS NULL
					AND NOT EXISTS (SELECT 1 FROM gallery_image g WHERE g.job_id=image_job.id
						AND (g.state!='unavailable' OR g.set_attempt IS NULL))
					ORDER BY COALESCE(phase_changed_at, created_at), created_at, id`);
			}
			if (fingerprint !== stagingWithMissingRetry) await tx.run(sql.raw(galleryMissingRetrySchema));
			await tx.run(sql.raw(galleryPositionedSchema));
			await tx.run(sql.raw(galleryLayerMemberSchema));
			if ((await schemaFingerprint(tx)) !== currentSchema)
				throw new Error("Unrecognized studio schema after upgrading Gallery storage.");
		},
		{ behavior: "immediate" },
	);
}

export async function verifyRecoverySchema(db: StudioDatabase) {
	await verifyInstallationSchema(db);
	const integrity = await db.all<{ integrity_check: string }>(sql`PRAGMA integrity_check`);
	if (integrity.length !== 1 || integrity[0].integrity_check !== "ok")
		throw new Error("Damaged studio storage.");
}
