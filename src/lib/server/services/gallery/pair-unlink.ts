import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { originalName } from "../../db/gallery-original";
import { type FileIdentity, memberStat, sameIdentity } from "./file-integrity";
import { pairPosterName } from "./pair-poster-name";
import { syncDirectory } from "./sync-directory";

type Removal = { position: 1 | 2; revision: string };

export function names(directory: string, { position, revision }: Removal) {
	const paths = [join(directory, originalName(revision))];
	if (position === 1) {
		const poster = join(directory, pairPosterName(revision));
		paths.push(poster, `${poster}.part`);
	}
	return paths;
}

// Only ENOENT proves that a previously observed file is gone.
export async function observed(path: string) {
	try {
		const stat = await lstat(path, { bigint: true });
		if (!stat.isFile()) throw Error("Unexpected entry at a reserved original or poster");
		return stat;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
		throw error;
	}
}

export function matches(before: FileIdentity | null, after: FileIdentity | null) {
	return before && after ? sameIdentity(before, after) : before === after;
}

export function pairUnlinker(directory: string, profile: "happywan" | "seedance" = "happywan") {
	return async function unlinkPairAndSync(
		files: Removal[],
		live: () => boolean,
		pinned?: ReadonlyMap<string, FileIdentity | null>,
	) {
		for (const file of files) {
			for (const path of names(directory, file)) {
				if (!live()) throw Error("Pair cleanup stopped");
				const stat =
					pinned || profile === "seedance" ? await observed(path) : await memberStat(path);
				if (stat && !stat.isFile())
					throw Error("Unexpected entry at a reserved original or poster");
				if (pinned && !matches(pinned.get(path) ?? null, stat)) throw Error("Pair file changed");
				if (!live()) throw Error("Pair cleanup stopped");
				if (stat) await rm(path, { force: true });
			}
		}
		if (!live()) throw Error("Pair cleanup stopped");
		await syncDirectory(directory);
	};
}
