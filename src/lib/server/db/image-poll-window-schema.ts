import type { ProviderId } from "../../shared/providers/connections";

/**
 * The image polling window (G13c): `image_job.poll_deadline`'s CHECK accepts 120 s or 300 s from
 * the job's base (its claim before acknowledgement, its durable acknowledgement after), so each
 * provider's window can be either without another migration.
 *
 * Turso cannot alter a CHECK in place. As in G6b's reference slots, every row's deadline is copied
 * to a temporary table, the column is dropped, added again with the two-value CHECK and refilled
 * by id, so every other column, CHECK, index and the `batch_id` foreign key stay, and a job in
 * flight keeps its recorded deadline. The re-added column is nullable: SQLite tests an added
 * column's constraints against every existing row, so `NOT NULL` cannot return before the refill.
 * A NULL deadline fails closed to manual Refresh (`jobPollDeadline`). No index, trigger or view
 * names the column, and every `image_job` insert names its columns. Turso re-serializes
 * `image_job`'s DDL after the change, so the stored text and the recovery fingerprint move.
 */
export const imagePollWindowMigrationName = "20261202120000_image_poll_window";

/** Each provider's automatic image polling window; the CHECK accepts only these two values. */
export const imagePollWindowMs = {
	poyo: 120_000,
	toapis: 120_000,
} satisfies Record<ProviderId, number>;

const base = "(CASE WHEN task_id IS NULL THEN created_at ELSE submission_recorded_at END)";

// Fixed SQL: a later window value needs its own migration, never an edit here.
export const imagePollWindowMigration = [
	"CREATE TABLE poll_bounds (id TEXT PRIMARY KEY NOT NULL, poll_deadline INTEGER NOT NULL)",
	"INSERT INTO poll_bounds(id,poll_deadline) SELECT id,poll_deadline FROM image_job",
	"ALTER TABLE image_job DROP COLUMN poll_deadline",
	`ALTER TABLE image_job ADD COLUMN poll_deadline INTEGER CHECK(poll_deadline IN (${base}+120000, ${base}+300000))`,
	"UPDATE image_job SET poll_deadline=(SELECT b.poll_deadline FROM poll_bounds b WHERE b.id=image_job.id)",
	"DROP TABLE poll_bounds",
].join("\n--> statement-breakpoint\n");
