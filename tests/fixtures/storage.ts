import { rm } from "node:fs/promises";
import { openStorage, type Storage } from "../../src/lib/server/storage/storage";
import { createOwnerDirectory } from "./owner-directory";

/** Open storage in its own temporary directory, removed when the test's scope ends. */
export async function temporaryStorage() {
	const directory = await createOwnerDirectory();
	const storage = (await openStorage(directory)) as Storage;
	return {
		directory,
		storage,
		async [Symbol.asyncDispose]() {
			await storage.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}
