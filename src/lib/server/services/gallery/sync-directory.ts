import { open } from "node:fs/promises";
import { closeAfterFailure } from "../media-staging/disk-space";

/** Gallery cleanup must stay pending if the filesystem cannot sync the directory. */
export async function syncDirectory(path: string) {
	const handle = await open(path, "r");
	await handle.sync().catch((error: unknown) => closeAfterFailure(handle, error));
	await handle.close();
}
