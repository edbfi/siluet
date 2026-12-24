import { isDeepStrictEqual } from "node:util";
import { pairBatchLimit, pairTileBatch, pairTileIds } from "../../db/pair-batch";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import type { PairRead, SeedanceOriginals } from "./pair-delivery";
import { currentPairFile, pinnedPublication, preparePairMember } from "./pair-detail";
import { hasPairPoster } from "./poster-storage";

type Tile = {
	kind: "video-and-last-frame";
	jobId: string;
	savedAt: number;
	positions: (1 | 2)[];
	frameRevision?: string;
	posterRevision?: string;
};

function publications(
	work: Parameters<typeof preparePairMember>[0],
	now: number,
	seedance: boolean,
) {
	const video = preparePairMember(work, 1, now, seedance);
	const frame = preparePairMember(work, 2, now, seedance);
	if (!video || !frame) return [];
	return [video, frame].map(pinnedPublication).filter((file) => file !== undefined);
}

// Each batch is a separate observation. Never hold the installation lock
// during file I/O or adopt a new publication on the return trip.
export async function pairTiles(
	installation: RuntimeInstallation,
	scope: { offlinePair: PairRead } | SeedanceOriginals,
	request: AbortSignal,
) {
	if (!(request instanceof AbortSignal)) return null;
	const seedance = "seedance" in scope;
	const access = seedance ? scope.seedance : scope.offlinePair;
	const signal = AbortSignal.any([request, runtimeEntry(installation).closing.signal]);
	const enabled = () => {
		signal.throwIfAborted();
		return access.enabled();
	};
	if (!enabled()) return null;
	const ids = await installation.use(async (db) => (enabled() ? pairTileIds(db) : null));
	if (!enabled() || !ids) return null;
	const read = (keys: string[]) =>
		installation.use((db) => pairTileBatch(db, keys, enabled, seedance ? "seedance" : "happywan"));
	const tiles: Tile[] = [];
	for (let i = 0; i < ids.length; i += pairBatchLimit) {
		const before = await read(ids.slice(i, i + pairBatchLimit));
		if (!enabled() || !before) return null;
		const posters = new Set<string>();
		const present = new Map<string, ReturnType<typeof publications>>();
		for (const [id, work] of before) {
			const rows = [];
			for (const file of publications(work, access.now(), seedance)) {
				if (!enabled()) return null;
				const presentFile = await currentPairFile(installation, file).catch(() => false);
				if (!enabled()) return null;
				if (!presentFile) continue;
				if (
					!seedance &&
					file.position === 1 &&
					(await hasPairPoster(installation.directory, file.revision))
				)
					posters.add(file.revision);
				rows.push(file);
			}
			if (rows.length) present.set(id, rows);
		}
		if (!enabled()) return null;
		if (!present.size) continue;
		const after = await read([...present.keys()]);
		if (!enabled() || !after) return null;
		for (const [jobId, work] of after) {
			const saved = present.get(jobId);
			const current = publications(work, access.now(), seedance).filter((row) =>
				saved?.some((prior) => isDeepStrictEqual(prior, row)),
			);
			if (current.length)
				tiles.push({
					kind: "video-and-last-frame",
					jobId,
					savedAt: Math.max(...current.map((row) => row.saved_at)),
					positions: current.map((row) => row.position),
					...(current[0].position === 2
						? { frameRevision: current[0].revision }
						: posters.has(current[0].revision)
							? { posterRevision: current[0].revision }
							: {}),
				});
		}
	}
	if (!enabled()) return null;
	return tiles.sort(newestFirst);
}

type Saved = Pick<Tile, "jobId" | "savedAt">;

function newestFirst(a: Saved, b: Saved) {
	if (a.savedAt !== b.savedAt) return b.savedAt - a.savedAt;
	return a.jobId === b.jobId ? 0 : a.jobId < b.jobId ? -1 : 1;
}

// Ordinary and paired tiles are separate snapshots. If ownership changed
// between reads, neither observation is safe to show.
export function mergeTiles<T extends Saved>(ordinary: T[], pairs?: Tile[] | null) {
	if (!pairs?.length) return ordinary;
	const unique = new Map<string, T | Tile | null>();
	for (const tile of [...ordinary, ...pairs]) {
		unique.set(tile.jobId, unique.has(tile.jobId) ? null : tile);
	}
	return [...unique.values()].filter((tile) => tile !== null).sort(newestFirst);
}
