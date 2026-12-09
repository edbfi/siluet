import { Database } from "bun:sqlite";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Development builds stored a bare UUID in the marker and a migration journal in studio.db.
 * With a version, the marker names that superseded canonical schema instead.
 */
export async function createDevelopmentInstallation(directory: string, version?: `v${number}`) {
	const id = crypto.randomUUID();
	await writeFile(join(directory, "installation.id"), version ? `${version}\n${id}` : id, {
		mode: 0o600,
	});
	const db = new Database(join(directory, "studio.db"), { create: true });
	try {
		db.exec("CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, name TEXT)");
		db.exec(
			"CREATE TABLE installation (singleton INTEGER PRIMARY KEY, installation_id TEXT, claimed INTEGER)",
		);
		db.query("INSERT INTO installation VALUES (1, ?, 1)").run(id);
	} finally {
		db.close();
	}
}
