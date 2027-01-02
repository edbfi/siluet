import { sql } from "drizzle-orm";

export const previewSuffix = ".preview";

export type Asset = {
	seq: number;
	id: string;
	job: string | null;
	title: string;
	name: string;
	type: string;
	size: number;
	preview: number | null;
	missing: number;
	savedAt: number | null;
};
export const selectAssets = sql.raw(
	"SELECT seq, id, job, title, name, type, size, preview, missing, saved_at AS savedAt FROM asset",
);
