import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { markerFile, openStorage } from "../../src/lib/server/storage/storage";

export const marker010 = (id: string) => `siluet d41cfdef2499ddfd ${id}\n`;

/** Turn a stopped studio into what 0.1.0 would have left: plain requests and an older schema. */
export async function asRelease010(directory: string) {
	const folder = join(directory, "requests");
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const storage = await openStorage(directory);
	for (const name of await readdir(folder)) {
		const job = name.replace(/\.sealed$/, "");
		const sealed = await readFile(join(folder, name), "utf8");
		const text = storage.secrets.open("request", [job], sealed);
		if (text === null) throw new Error("This request does not open.");
		await writeFile(join(folder, `${job}.json`), text, { mode: 0o600 });
		await rm(join(folder, name));
	}
	await storage.transaction(async (tx) => {
		await tx.run(sql`DROP TABLE enhancement`);
		await tx.run(sql`DROP TABLE enhancer`);
	});
	await storage.close();
	await writeFile(join(directory, markerFile), marker010(storage.id));
}
