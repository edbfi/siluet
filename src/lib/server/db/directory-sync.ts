import { open } from "node:fs/promises";

/** Flush a directory's entries, where the filesystem implements directory fsync. */
export async function syncDirectory(directory: string) {
	const handle = await open(directory, "r");
	try {
		await handle.sync();
	} catch (error) {
		// Some filesystems do not implement directory fsync.
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			!(error.code === "EINVAL" || error.code === "ENOTSUP" || error.code === "EOPNOTSUPP")
		)
			throw error;
	} finally {
		await handle.close();
	}
}
