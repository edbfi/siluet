import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { originalName } from "../../db/gallery-original";
import type { Installation } from "../../db/installation";
import {
	type BoundRetirement,
	type SeedanceRetirement,
	seedanceRetirements,
} from "../../db/pair-retirement";
import { isRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { capture } from "../queue/contracts/original-delivery";
import {
	checkMember,
	type FileIdentity,
	fileIdentity,
	memberStat,
	memberUnchanged,
	sameIdentity,
} from "./file-integrity";
import { pairPosterName } from "./pair-poster-name";
import { syncDirectory } from "./storage";

type Removal = { position: 1 | 2; revision: string };

function names(directory: string, { position, revision }: Removal) {
	const paths = [join(directory, originalName(revision))];
	if (position === 1) {
		const poster = join(directory, pairPosterName(revision));
		paths.push(poster, `${poster}.part`);
	}
	return paths;
}

// Only ENOENT proves that a previously observed file is gone.
async function observed(path: string) {
	try {
		const stat = await lstat(path, { bigint: true });
		if (!stat.isFile()) throw Error("Unexpected entry at a reserved original or poster");
		return stat;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
		throw error;
	}
}

function matches(before: FileIdentity | null, after: FileIdentity | null) {
	return before && after ? sameIdentity(before, after) : before === after;
}

export function pairUnlinker(directory: string) {
	return async function unlinkPairAndSync(
		files: Removal[],
		live: () => boolean,
		pinned?: ReadonlyMap<string, FileIdentity | null>,
	) {
		for (const file of files) {
			for (const path of names(directory, file)) {
				if (!live()) throw Error("Pair cleanup stopped");
				const stat = pinned ? await observed(path) : await memberStat(path);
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

async function inspect(
	directory: string,
	{ retirement: r, survivor, available }: BoundRetirement,
	signal: AbortSignal,
) {
	const paths = names(directory, r);
	const pinned = new Map<string, FileIdentity | null>();
	for (const path of paths) pinned.set(path, await observed(path));
	const displaced = pinned.get(paths[0]);
	const path = join(directory, originalName(r.survivor));
	let identity: FileIdentity | undefined;
	// A poster can outlive a video unlink. Removing an alias would change the
	// survivor's file identity even if the displaced video is already gone.
	const stat = available && [...pinned.values()].some(Boolean) ? await observed(path) : null;
	if (stat) {
		for (const file of pinned.values())
			if (file && file.dev === stat.dev && file.ino === stat.ino)
				throw Error("Pair files share an identity");
	}
	if (displaced && available) {
		if (!stat) throw Error("Pair survivor missing");
		identity =
			stat.size === BigInt(survivor.size) && fileIdentity(stat) === survivor.file_identity
				? stat
				: (await checkMember(path, survivor, capture.bytes, false, signal))?.identity;
		if (!identity) throw Error("Pair survivor changed");
		if (!sameIdentity(stat, identity)) throw Error("Pair survivor changed");
	} else if (displaced) {
		// Both copies were lost at classification. A backup may since have
		// restored the only intact copy at the displaced path.
		if (
			await checkMember(
				paths[0],
				{ size: Number(displaced.size), digest: r.digest },
				capture.bytes,
				false,
				signal,
			)
		)
			throw Error("Displaced pair file restored");
	}
	return {
		pinned,
		survivor: identity && fileIdentity(identity),
		async unchanged(removed: boolean) {
			for (const [name, before] of pinned) {
				if (!matches(removed ? null : before, await observed(name))) return false;
			}
			return !identity || memberUnchanged(path, identity);
		},
	};
}

/** Direct offline fixture only. Never reverse a terminal decision or authorize a new transfer. */
export function seedanceTerminalCleanup(
	installation: Installation,
	enabled: () => boolean,
	dropCaptured: (id: string, position: 1 | 2, revision: string) => void,
) {
	const closing = isRuntimeInstallation(installation)
		? runtimeEntry(installation).closing.signal
		: undefined;
	const live = () => !closing?.aborted && enabled();
	const records = seedanceRetirements(installation, live);
	const unlink = pairUnlinker(installation.directory);
	return {
		pending: records.pending,
		async finish(expected: SeedanceRetirement, signal: AbortSignal) {
			signal.throwIfAborted();
			const row = structuredClone(expected);
			const r = row.retirement;
			if (!live() || r.candidate) throw Error("Pair cleanup stopped");
			const guard = await inspect(
				installation.directory,
				row,
				closing ? AbortSignal.any([signal, closing]) : signal,
			);
			await records.finish(
				row,
				(file) => unlink([file], () => !signal.aborted && live(), guard.pinned),
				guard,
				signal,
			);
			dropCaptured(row.job.id, r.position, r.kind === "promoted" ? r.survivor : r.revision);
		},
	};
}
