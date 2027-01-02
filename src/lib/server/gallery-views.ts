import { sql } from "drizzle-orm";
import type { GalleryItem, RecentFile } from "../core/contract";
import { type MediaItem, mediaUrl, shownAs, shownTypes } from "../core/media";
import { type Asset, previewSuffix, selectAssets } from "./gallery-assets";
import type { Requests } from "./jobs/requests";
import { createListing } from "./library";
import { list as listOf } from "./storage/sql";
import type { Connection, Storage } from "./storage/storage";

const toItem = ({ id, name, type, preview }: Asset): MediaItem => ({
	id,
	name,
	type,
	...(preview ? { preview: mediaUrl(id + previewSuffix) } : {}),
});

/** The files of each of these jobs, in the order they were delivered. */
export async function filesOf(db: Pick<Connection, "all">, jobs: string[]) {
	const files = new Map<string, MediaItem[]>();
	if (!jobs.length) return files;
	const rows = await db.all<Asset>(sql`${selectAssets} WHERE missing=0 AND job IN (${listOf(jobs)})
		ORDER BY position`);
	for (const row of rows) {
		if (!row.job) continue;
		const items = files.get(row.job);
		if (items) items.push(toItem(row));
		else files.set(row.job, [toItem(row)]);
	}
	return files;
}

/** Gallery and Home show the same files, with prompt lines when they were kept. */
export function createGalleryViews(
	storage: Pick<Storage, "use">,
	requests: Pick<Requests, "lines" | "deletion" | "readKept">,
	signal: AbortSignal,
) {
	/** With the first lines of their jobs' prompts. */
	async function describe(
		assets: Asset[],
		matched?: Map<string, string>,
	): Promise<Omit<GalleryItem, "kind">[]> {
		const lines = matched ?? (await requests.lines(assets.flatMap(({ job }) => job ?? [])));
		return assets.map((asset) => {
			const promptLine = asset.job && lines.get(asset.job);
			return {
				...toItem(asset),
				...(asset.job ? { job: asset.job } : {}),
				...(promptLine ? { promptLine } : {}),
				title: asset.title,
				savedAt: asset.savedAt ?? 0,
				size: asset.size,
			};
		});
	}

	return {
		list: createListing<GalleryItem>({
			view: "gallery",
			storage,
			requests,
			signal,
			async describe(where, lines) {
				const rows = await storage.use((db) =>
					db.all<Asset>(sql`${selectAssets} WHERE missing=0 AND ${where}`),
				);
				return (await describe(rows, lines)).map((file) => ({
					...file,
					kind: shownAs(file.type) ?? "other",
				}));
			},
		}),
		/** The newest pictures and videos. */
		async recent(limit: number): Promise<RecentFile[]> {
			const rows = await storage.use((db) =>
				db.all<Asset>(sql`${selectAssets} WHERE missing=0
					AND type IN (${listOf(shownTypes)}) ORDER BY saved_at DESC, seq DESC LIMIT ${limit}`),
			);
			return (await describe(rows)).map(({ size: _, ...file }) => file);
		},
	};
}
