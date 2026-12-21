import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { originalName } from "../../db/gallery-original";
import { pairBatchLimit, pairTileBatch, pairTileIds } from "../../db/pair-batch";
import { pin } from "../../db/pair-delivery";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { fileIdentity, memberStat } from "./file-integrity";
import type { PairRead } from "./pair-delivery";
import { preparePairMember } from "./pair-detail";

type Tile = { kind: "video-and-last-frame"; jobId: string; savedAt: number; positions: (1 | 2)[] };

function publications(work: Parameters<typeof preparePairMember>[0], now: number) {
	const video = preparePairMember(work, 1, now);
	const frame = preparePairMember(work, 2, now);
	if (!video || !frame) return [];
	return [video, frame].flatMap(({ file, preview }) =>
		file && preview ? [{ ...pin(file), ...preview }] : [],
	);
}

// Each batch is a separate observation. Never hold the installation lock
// during file I/O or adopt a new publication on the return trip.
export async function pairTiles(
	installation: RuntimeInstallation,
	access: PairRead,
	request: AbortSignal,
) {
	if (!(request instanceof AbortSignal)) return null;
	const signal = AbortSignal.any([request, runtimeEntry(installation).closing.signal]);
	const enabled = () => {
		signal.throwIfAborted();
		return access.enabled();
	};
	if (!enabled()) return null;
	const ids = await installation.use(async (db) => (enabled() ? pairTileIds(db) : null));
	if (!enabled() || !ids) return null;
	const read = (keys: string[]) => installation.use((db) => pairTileBatch(db, keys, enabled));
	const tiles: Tile[] = [];
	for (let i = 0; i < ids.length; i += pairBatchLimit) {
		const before = await read(ids.slice(i, i + pairBatchLimit));
		if (!enabled() || !before) return null;
		const present = new Map<string, ReturnType<typeof publications>>();
		for (const [id, work] of before) {
			const rows = [];
			for (const file of publications(work, access.now())) {
				if (!enabled()) return null;
				const path = join(installation.directory, originalName(file.revision));
				const stat = await memberStat(path).catch(() => null);
				if (!enabled()) return null;
				if (
					!stat?.isFile() ||
					stat.size !== BigInt(file.size) ||
					fileIdentity(stat) !== file.file_identity
				)
					continue;
				rows.push(file);
			}
			if (rows.length) present.set(id, rows);
		}
		if (!present.size) continue;
		const after = await read([...present.keys()]);
		if (!enabled() || !after) return null;
		for (const [jobId, work] of after) {
			const saved = present.get(jobId);
			const current = publications(work, access.now()).filter((row) =>
				saved?.some((prior) => isDeepStrictEqual(prior, row)),
			);
			if (current.length)
				tiles.push({
					kind: "video-and-last-frame",
					jobId,
					savedAt: Math.max(...current.map((row) => row.saved_at)),
					positions: current.map((row) => row.position),
				});
		}
	}
	if (!enabled()) return null;
	return tiles.sort((a, b) => {
		if (a.savedAt !== b.savedAt) return b.savedAt - a.savedAt;
		return a.jobId === b.jobId ? 0 : a.jobId < b.jobId ? -1 : 1;
	});
}
