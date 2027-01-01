import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { shownAs } from "../../src/lib/core/media";
import type { ModelSpec } from "../../src/lib/core/model";
import { reel, sketch } from "../../src/lib/core/models.fixture";
import { withIndex, writeFiles } from "../../src/lib/server/catalog/catalog.fixture";
import { createRecoveryWords } from "../../src/lib/server/crypto/slot";
import { createDisk } from "../../src/lib/server/files/disk";
import { openFolder } from "../../src/lib/server/files/encrypted-folder";
import { insertJob } from "../../src/lib/server/jobs/table";
import { writePreference } from "../../src/lib/server/preferences";
import { claimDirectory, findKeyring } from "../../src/lib/server/storage/claim";
import { holdDirectory } from "../../src/lib/server/storage/directory";
import { changeRecoveryWords, openKeyring } from "../../src/lib/server/storage/keyring";
import { openRequestFiles } from "../../src/lib/server/storage/request-files";
import { openStorage, type Storage } from "../../src/lib/server/storage/storage";

const day = 86_400_000;
const readAt = "2026-01-02T03:04:05.000Z";
const own = (spec: ModelSpec): ModelSpec => ({
	...spec,
	provider: "fixture",
	source: { ...spec.source, readAt },
});
const priced = own({
	...sketch,
	price: {
		currency: "credits",
		rule: { kind: "number", value: 4 },
		basis: "exact",
		text: "4 credits",
		readAt,
	},
});
const extend = own({
	...reel,
	operation: "extend",
	input: {
		...reel.input,
		properties: { ...reel.input.properties, video_url: { type: "string", format: "uri" } },
	},
});

/** Put a file into Gallery, as if a job had saved it. Files added later are newer. */
export async function addFile(
	storage: Storage,
	source: string,
	{ id, name, type, job }: { id: string; name: string; type: string; job?: string },
	savedAt = Date.now(),
) {
	const gallery = await openFolder(storage, createDisk(storage.directory), "gallery");
	const bytes = await readFile(source);
	const size = bytes.length;
	const { signal } = new AbortController();
	await using file = await gallery.write(id, bytes, { limit: size, size, signal });
	await storage.use((db) =>
		db.run(sql`INSERT INTO asset (id, job, position, provider, model, title, name, type, kind, size, missing, saved_at)
			VALUES (${id}, ${job ?? null}, 0, 'fixture', ${priced.id}, 'Sketch 1',
				${name}, ${type}, ${shownAs(type) ?? "other"}, ${size}, 0, ${savedAt})`),
	);
	await file.place();
}

export const login = { username: "ada", password: "a sensible local passphrase" };

/** Change a studio's data while it is stopped. */
export async function withStorage(directory: string, work: (storage: Storage) => Promise<void>) {
	const held = await holdDirectory(directory, { create: false });
	try {
		const keyring = await findKeyring(held);
		if (!keyring) throw new Error("This studio has no owner.");
		const storage = await openStorage(held, await openKeyring(keyring, login));
		try {
			await work(storage);
		} finally {
			await storage.close();
		}
	} finally {
		held.release();
	}
}

/** The models of the fixture provider. The test build comes with none. */
async function writeCatalog(directory: string) {
	const models = JSON.stringify({ provider: "fixture", models: [priced, own(reel), extend] });
	const builtAt = new Date(Date.now() - 2 * day).toISOString();
	await writeFiles(
		join(directory, "catalog", "a".repeat(40)),
		withIndex({ "fixture/models.json": models }, builtAt),
	);
	return builtAt;
}

/** A studio that waits for its owner. */
export async function createUnclaimedStudio(directory: string) {
	(await holdDirectory(directory, { create: true })).release();
	await writeCatalog(directory);
}

/** Claim an empty directory and save a recovery key, as Setup does. */
async function claim(directory: string) {
	const held = await holdDirectory(directory, { create: true });
	try {
		const { keyring, master } = await claimDirectory(held, login, (tx) =>
			tx.run(sql`INSERT INTO owner (singleton, username, created_at, keyring_revision)
				VALUES (1, ${login.username}, ${Date.now()}, 2)`),
		);
		await changeRecoveryWords(held.path, keyring, master, createRecoveryWords());
	} finally {
		held.release();
	}
}

/**
 * A studio that already has its owner, three models, one finished job and three files. Saving
 * prompts is on, and the job has its prompt.
 */
export async function createFirstStudio(directory: string, media: string) {
	await claim(directory);
	await withStorage(directory, async (storage) => {
		const builtAt = await writeCatalog(directory);
		const requests = await openRequestFiles(directory, storage.secrets);
		const requestBytes = await requests.write(
			"request",
			"tide",
			JSON.stringify({ prompt: "Tide over black sand", n: 2 }),
		);
		const createdAt = Date.now() - 60_000;
		await storage.transaction((tx) =>
			insertJob(
				tx,
				{
					id: "tide",
					send: crypto.randomUUID(),
					position: 1,
					batchJobs: 1,
					provider: "fixture",
					operation: "generate",
					model: "sketch-1",
					title: "Sketch 1",
					output: "image",
					options: [{ label: "Count", value: 2 }],
					estimate: { known: true, amount: 4, currency: "credits", basis: "exact" },
					catalogBuiltAt: builtAt,
					referenceField: null,
					continues: null,
					claimedBy: null,
					keyRevision: 1,
					requestKept: 1,
					state: "done",
					paused: 0,
					attempts: 0,
					message: null,
					notice: null,
					progress: null,
					task: "task-tide",
					next: null,
					charge: { state: "settled", amount: 3.5, currency: "credits" },
					createdAt,
					sentAt: createdAt,
					answeredAt: createdAt,
					endedAt: createdAt,
					actAt: null,
					chargeAt: null,
				},
				requestBytes,
			),
		);
		await storage.transaction((tx) => writePreference(tx, "savePrompts", true));
		for (const file of [
			{ id: "tide.svg", name: "Tide lines.svg", type: "image/svg+xml" },
			{ id: "tide.webm", name: "Tide loop.webm", type: "video/webm", job: "tide" },
			{ id: "tide.webp", name: "Tide study.webp", type: "image/webp", job: "tide" },
		])
			await addFile(storage, join(media, file.id), file);
	});
}
