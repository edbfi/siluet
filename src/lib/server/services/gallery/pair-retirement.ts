import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { originalName } from "../../db/gallery-original";
import type { Installation } from "../../db/installation";
import {
	type BoundRetirement,
	pairRetirements,
	seedanceRetirements,
} from "../../db/pair-retirement";
import type { RetirementSource } from "../../db/pair-retry";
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
	const timed = !!r.candidate;
	const stat =
		available && (timed || [...pinned.values()].some(Boolean)) ? await observed(path) : null;
	let candidate: string | undefined;
	if (stat) {
		for (const file of pinned.values())
			if (file && file.dev === stat.dev && file.ino === stat.ino)
				throw Error("Pair files share an identity");
	}
	if ((displaced || timed) && available) {
		if (stat) {
			identity =
				stat.size === BigInt(survivor.size) && fileIdentity(stat) === survivor.file_identity
					? stat
					: (await checkMember(path, survivor, capture.bytes, false, signal))?.identity;
			if (identity && !sameIdentity(stat, identity)) throw Error("Pair survivor changed");
		}
		if (!timed && !identity) throw Error(stat ? "Pair survivor changed" : "Pair survivor missing");
	}
	// If metadata contradicts intact bytes, preserve the file. A lost
	// survivor can only be replaced by the exact damaged candidate.
	if (
		displaced &&
		(!available || (r.candidate && (!identity || displaced.size !== BigInt(r.candidate.size))))
	) {
		const checked = await checkMember(
			paths[0],
			{ size: Number(displaced.size), digest: r.digest },
			capture.bytes,
			false,
			signal,
		);
		if (checked) {
			if (!r.candidate || !available) throw Error("Displaced pair file restored");
			if (!sameIdentity(displaced, checked.identity) || displaced.size !== BigInt(r.candidate.size))
				throw Error("Pair candidate changed");
			candidate = fileIdentity(displaced);
		}
	}

	return {
		pinned,
		candidate,
		survivor: identity && fileIdentity(identity),
		async unchanged(removed: boolean) {
			for (const [name, before] of pinned) {
				if (!matches(removed ? null : before, await observed(name))) return false;
			}
			if (timed && !matches(stat, await observed(path))) return false;
			if (candidate && displaced) {
				// Reversal reserves the old survivor's poster paths for the next cleanup.
				for (const name of names(directory, { position: r.position, revision: r.survivor }).slice(
					1,
				)) {
					const file = await observed(name);
					if (file && file.dev === displaced.dev && file.ino === displaced.ino) return false;
				}
				for (const name of paths.slice(1)) {
					const file = pinned.get(name);
					if (file && file.dev === displaced.dev && file.ino === displaced.ino) return false;
				}
			}
			return timed || !identity || memberUnchanged(path, identity);
		},
	};
}

/** HappyWan startup and worker cleanup share the same last-copy check. */
export async function retireTerminalPair(
	installation: Installation,
	enabled: () => boolean,
	expected: BoundRetirement,
	signal?: AbortSignal,
) {
	const closing = isRuntimeInstallation(installation)
		? runtimeEntry(installation).closing.signal
		: undefined;
	const stop = AbortSignal.any([signal, closing].filter((s) => s !== undefined));
	const live = () => !stop.aborted && enabled();
	const row = structuredClone(expected);
	if (!live() || row.retirement.candidate) throw Error("Pair cleanup stopped");
	const guard = await inspect(installation.directory, row, stop);
	const unlink = pairUnlinker(installation.directory);
	await pairRetirements(installation, live).finish(
		row,
		(file) => unlink([file], live, guard.pinned),
		guard,
		undefined,
		stop,
	);
}

/** Offline only. Pass retry for timed candidates or omit it for terminal cleanup. */
export function seedanceCleanup(
	installation: Installation,
	enabled: () => boolean,
	dropCaptured: (id: string, position: 1 | 2, revision: string) => void,
	retry?: RetirementSource,
) {
	const closing = isRuntimeInstallation(installation)
		? runtimeEntry(installation).closing.signal
		: undefined;
	const live = () => !closing?.aborted && enabled();
	const records = seedanceRetirements(installation, live, dropCaptured, retry);
	const unlink = pairUnlinker(installation.directory);
	return {
		pending: records.pending,
		async finish(expected: BoundRetirement, signal: AbortSignal) {
			signal.throwIfAborted();
			const row = structuredClone(expected);
			const r = row.retirement;
			if (!live() || !!r.candidate !== !!retry) throw Error("Pair cleanup stopped");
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
		},
	};
}
