// Imported by guarded candidate archives only. The shared storage policy checks
// the temporary root and its ancestors, including macOS's /var and /tmp links.
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const candidateRoot = tmpdir();

export async function candidateDirectory(
	directory: string,
	canonicalRoot: string,
	candidate: "pair" | "seedance",
) {
	const scratch = directory.match(new RegExp(`/(siluet-${candidate}-[a-zA-Z0-9]{6}/studio)$`))?.[1];
	if (
		!scratch ||
		(directory !== join(candidateRoot, scratch) && directory !== join(canonicalRoot, scratch))
	)
		throw new Error(`Expected a disposable ${candidate} fixture directory.`);
	const studio = join(canonicalRoot, scratch);
	for (const path of [dirname(studio), studio]) {
		const info = await lstat(path);
		if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o700)
			throw new Error(`Expected private ${candidate} fixture folders.`);
	}
	return studio;
}
