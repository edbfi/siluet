// Imported by the guarded pair archive alone. The shared storage policy checks
// the temporary root and its ancestors, including macOS's /var and /tmp links.
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const pairRoot = tmpdir();

export async function pairDirectory(directory: string, canonicalRoot: string) {
	const scratch = directory.match(/\/(siluet-pair-[a-zA-Z0-9]{6}\/studio)$/)?.[1];
	if (
		!scratch ||
		(directory !== join(pairRoot, scratch) && directory !== join(canonicalRoot, scratch))
	)
		throw new Error("Expected a disposable pair fixture directory.");
	const studio = join(canonicalRoot, scratch);
	for (const path of [dirname(studio), studio]) {
		const info = await lstat(path);
		if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o700)
			throw new Error("Expected private pair fixture folders.");
	}
	return studio;
}
