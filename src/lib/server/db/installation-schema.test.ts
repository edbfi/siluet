import { expect, test } from "bun:test";
import { chmod, lstat, readdir, readFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { createDevelopmentInstallation } from "../../../../tests/fixtures/db/development-installation";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";
import { initializeSchema } from "./installation-schema";

const guidance =
	"This installation uses the old development schema. Keep its directory as a backup and choose a new empty directory to recreate the studio.";

for (const mode of ["startup", "recovery"] as const) {
	test(`${mode} refuses a development installation before changing any file`, async () => {
		const directory = await createOwnerDirectory();
		try {
			await createDevelopmentInstallation(directory);
			await chmod(join(directory, "studio.db"), 0o640);
			const names = (await readdir(directory)).sort();
			const paths = [directory, ...names.map((name) => join(directory, name))];
			const hashes = () =>
				Promise.all(
					names.map(async (name) =>
						new Bun.CryptoHasher("sha256")
							.update(await readFile(join(directory, name)))
							.digest("hex"),
					),
				);
			const metadata = () =>
				Promise.all(
					paths.map(async (path) => {
						const { mode, atimeNs, mtimeNs, ctimeNs } = await lstat(path, { bigint: true });
						return { mode, atimeNs, mtimeNs, ctimeNs };
					}),
				);
			const beforeHashes = await hashes();
			// A read during refusal must be observable even on relatime filesystems.
			for (const path of paths) await utimes(path, 1, 2);
			const before = await metadata();
			await expect(openInstallation(directory, mode)).rejects.toThrow(new Error(guidance));
			expect(await metadata()).toEqual(before);
			expect((await readdir(directory)).sort()).toEqual(names);
			expect(await hashes()).toEqual(beforeHashes);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("fresh storage has a single schema, without the development history and superseded fields", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		try {
			await installation.use(async (db) => {
				expect(await db.all(sql`SELECT singleton, version FROM installation_schema`)).toEqual([
					{ singleton: 1, version: 1 },
				]);
				expect(
					await db.all(
						sql`SELECT name FROM sqlite_schema WHERE name IN ('model_access','__drizzle_migrations')`,
					),
				).toEqual([]);
				expect(
					await db.all(
						sql`SELECT name FROM pragma_table_info('image_job') WHERE name='gallery_reason'`,
					),
				).toEqual([]);
			});
		} finally {
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("an initialization failure rolls back every new table and leaves existing data intact", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await db.run(sql`CREATE TABLE session (value TEXT)`);
		await db.run(sql`INSERT INTO session VALUES ('existing')`);
		await expect(initializeSchema(db, crypto.randomUUID())).rejects.toThrow();
		expect(
			await db.all(sql`SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'`),
		).toEqual([{ name: "session" }]);
		expect(await db.all(sql`SELECT value FROM session`)).toEqual([{ value: "existing" }]);
	} finally {
		await client.close();
	}
});

const corruptions = [
	["wrong schema version", "UPDATE installation_schema SET version=2"],
	["missing schema version", "DELETE FROM installation_schema"],
	["missing signing key", "DELETE FROM image_review_key"],
	["short secret", "UPDATE image_review_key SET secret=hex(zeroblob(31))"],
	["long secret", "UPDATE image_review_key SET secret=hex(zeroblob(33))"],
	["uppercase secret", "UPDATE image_review_key SET secret=replace(hex(zeroblob(32)), '0', 'A')"],
	["non-hex secret", "UPDATE image_review_key SET secret=hex(zeroblob(31)) || 'gz'"],
	["missing credential", "DELETE FROM provider_credential WHERE provider='poyo'"],
	["single credential", "DELETE FROM provider_credential WHERE provider='toapis'"],
	[
		"concatenated credential",
		"DELETE FROM provider_credential",
		"INSERT INTO provider_credential(provider) VALUES ('poyo,toapis')",
	],
	["additional credential", "INSERT INTO provider_credential(provider) VALUES ('unknown')"],
	["empty gates", "DELETE FROM provider_gate"],
	["single gate", "DELETE FROM provider_gate WHERE provider='toapis'"],
	["additional provider", "INSERT INTO provider_gate(provider) VALUES ('unknown')"],
	[
		"concatenated provider",
		"DELETE FROM provider_gate",
		"INSERT INTO provider_gate(provider) VALUES ('poyo,toapis')",
	],
	["missing owner security", "DELETE FROM owner_security"],
	["missing factor budget", "DELETE FROM factor_budget"],
	["missing media settings", "DELETE FROM media_cleaning"],
	["different DDL", "DROP INDEX video_business_id"],
];

for (const [label, ...damage] of corruptions) {
	test(`startup and recovery refuse ${label} before tightening storage`, async () => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			try {
				await installation.use(async (db) => {
					await db.run(sql`INSERT INTO owner VALUES(1,'creator','fixture',0)`);
					await db.run(sql`UPDATE installation SET claimed=1`);
					await db.run(sql`PRAGMA ignore_check_constraints=ON`);
					for (const statement of damage) await db.run(sql.raw(statement));
				});
			} finally {
				await installation.close();
			}
			const path = join(directory, "studio.db");
			await chmod(path, 0o640);
			for (const mode of ["startup", "recovery"] as const) {
				await expect(openInstallation(directory, mode)).rejects.toThrow("storage");
				expect((await lstat(path)).mode & 0o777).toBe(0o640);
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const [label, marker] of [
	["wrong version", `v2\n${crypto.randomUUID()}`],
	["trailing newline", `v1\n${crypto.randomUUID()}\n`],
	["non-v4 UUID", "v1\n00000000-0000-0000-0000-000000000000"],
] as const) {
	test(`startup refuses a marker with ${label}`, async () => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			await installation.close();
			await Bun.write(join(directory, "installation.id"), marker);
			await expect(openInstallation(directory)).rejects.toThrow("storage");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const [label, statement] of [
	["extra table", "CREATE TABLE schema_extra (id INTEGER PRIMARY KEY)"],
	["dropped index", "DROP INDEX video_business_id"],
	["altered table", "ALTER TABLE provider_gate RENAME TO provider_gate_changed"],
] as const) {
	test(`startup and recovery refuse an ${label}`, async () => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			await installation.use((db) => db.run(sql.raw(statement)));
			await installation.close();
			for (const mode of ["startup", "recovery"] as const)
				await expect(openInstallation(directory, mode)).rejects.toThrow("storage");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("job rows enforce operation identifiers, failure reasons, file ownership and video save limits", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		await installation.use(async (db) => {
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
				VALUES ('image','binding','toapis',1,'{}','failed','image',1),
				('clip','clip-binding','poyo',1,'{}','completed','video',1)`);
			await db.run(sql`UPDATE image_job SET video_terms='[]' WHERE id='clip'`);
			expect(await db.get(sql`SELECT contract FROM image_job WHERE id='image'`)).toEqual({
				contract: null,
			});
			for (const op of ["text-to-image", "image-layer-decomposition", "v2-edit", "a".repeat(64)])
				await db.run(sql`UPDATE image_job SET operation=${op} WHERE id='image'`);
			for (const op of [
				"",
				"a".repeat(65),
				"Text-to-image",
				"a_b",
				"a/b",
				"-edit",
				"edit-",
				"a--b",
				"a\0b",
				"é",
			])
				await expect(
					db.run(sql`UPDATE image_job SET operation=${op} WHERE id='image'`).execute(),
				).rejects.toThrow();
			await db.run(
				sql`UPDATE image_job SET failure_reason='reference_media_unreadable' WHERE id='image'`,
			);
			for (const update of [
				sql`UPDATE image_job SET failure_reason='raw-detail' WHERE id='image'`,
				sql`UPDATE image_job SET failure_reason='reference_media_unreadable' WHERE id='clip'`,
				sql`UPDATE image_job SET file_phase='claimed' WHERE id='image'`,
				sql`UPDATE image_job SET save_seconds=30 WHERE id='image'`,
			])
				await expect(db.run(update).execute()).rejects.toThrow();
			for (const limit of [0, -1, 1.5, "30s"])
				await expect(
					db.run(sql`UPDATE image_job SET save_seconds=${limit} WHERE id='clip'`).execute(),
				).rejects.toThrow();
			await db.run(sql`UPDATE image_job SET save_seconds='30' WHERE id='clip'`);
			expect(await db.get(sql`SELECT save_seconds FROM image_job WHERE id='clip'`)).toEqual({
				save_seconds: 30,
			});
		});
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
