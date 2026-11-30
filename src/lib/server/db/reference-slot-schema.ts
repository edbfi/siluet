/**
 * Up to 16 reference positions per file job (G6b): `file_slot.position` and `image_job`'s
 * `file_references`, `file_stop_slot` and `file_other_slot` rise from 1–10 to 1–16. At most 10
 * of the positions are files (`claimFileSlots`); the rest are public URLs.
 *
 * `file_slot` is small and nothing depends on it, so it is rebuilt whole, keeping its column
 * order because `claimFileSlots` inserts by position. `image_job` is not: its three columns are
 * copied to a temporary table, dropped, added again with the wider CHECK and refilled, so every
 * other column, CHECK, index and the `batch_id` foreign key stay. No index, trigger or view names
 * the three columns, and every `image_job` insert names its columns. Turso re-serializes
 * `image_job`'s DDL after the change, so the stored text and the recovery fingerprint move.
 */
export const referenceSlotMigrationName = "20261201120000_reference_slots";

const bounded = ["file_references", "file_stop_slot", "file_other_slot"] as const;

export const referenceSlotMigration = [
	"ALTER TABLE file_slot RENAME TO old_file_slot",
	`CREATE TABLE file_slot (job_id TEXT NOT NULL REFERENCES image_job (id),
		position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 16),
		outcome TEXT NOT NULL CHECK (outcome IN ('unsent','uploading','stored','unusable','unknown','rejected')),
		PRIMARY KEY (job_id, position))`,
	"INSERT INTO file_slot(job_id,position,outcome) SELECT job_id,position,outcome FROM old_file_slot",
	"DROP TABLE old_file_slot",
	`CREATE TABLE file_bounds (id TEXT PRIMARY KEY NOT NULL, file_references INTEGER,
		file_stop_slot INTEGER, file_other_slot INTEGER)`,
	`INSERT INTO file_bounds(id,file_references,file_stop_slot,file_other_slot)
		SELECT id,file_references,file_stop_slot,file_other_slot FROM image_job
		WHERE file_references IS NOT NULL OR file_stop_slot IS NOT NULL OR file_other_slot IS NOT NULL`,
	...bounded.map((column) => `ALTER TABLE image_job DROP COLUMN ${column}`),
	...bounded.map(
		(column) =>
			`ALTER TABLE image_job ADD COLUMN ${column} INTEGER CHECK(${column} BETWEEN 1 AND 16)`,
	),
	...bounded.map(
		(
			column,
		) => `UPDATE image_job SET ${column}=(SELECT b.${column} FROM file_bounds b WHERE b.id=image_job.id)
		WHERE id IN (SELECT id FROM file_bounds)`,
	),
	"DROP TABLE file_bounds",
].join("\n--> statement-breakpoint\n");
