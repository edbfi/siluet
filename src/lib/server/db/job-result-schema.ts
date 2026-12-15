// Keep the bounded digest history until the result window closes, even after
// cleanup drops an expired link. These tables are never a source for Gallery Save.
export const jobResultSchema = [
	// A failed history or ciphertext write must still leave a small, independent cutoff.
	`CREATE TABLE job_result_cutoff (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES image_job(id),
	covers_first INTEGER NOT NULL CHECK (covers_first IN (0,1)),
	deadline INTEGER NOT NULL CHECK (typeof(deadline)='integer'),
	end_at INTEGER NOT NULL CHECK (typeof(end_at)='integer')
)`,
	`CREATE TABLE job_result_window (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES image_job(id),
	origin TEXT NOT NULL CHECK (origin IN ('https://api.poyo.ai','https://api.toapis.com','https://toapis.com')),
	end_at INTEGER NOT NULL CHECK (typeof(end_at)='integer'),
	kind TEXT NOT NULL CHECK (kind IN ('expiry','retention')),
	cutoff INTEGER CHECK (typeof(cutoff) IN ('null','integer')),
	history TEXT NOT NULL CHECK (json_valid(history)),
	heads TEXT NOT NULL CHECK (json_valid(heads)),
	gaps TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(gaps)),
	seal TEXT
)`,
	`CREATE TABLE job_result_link (
	job_id TEXT NOT NULL REFERENCES job_result_window(job_id),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND 100),
	role TEXT NOT NULL CHECK (role IN ('primary','alternate')),
	observed_at INTEGER NOT NULL CHECK (typeof(observed_at)='integer'),
	deadline INTEGER NOT NULL CHECK (typeof(deadline)='integer'),
	kind TEXT NOT NULL CHECK (kind IN ('expiry','retention')),
	ciphertext TEXT,
	seal TEXT,
	CHECK (ciphertext IS NULL OR seal IS NOT NULL),
	PRIMARY KEY (job_id,position,role)
)`,
	`CREATE INDEX job_result_cleanup ON job_result_link(deadline) WHERE ciphertext IS NOT NULL`,
	`CREATE INDEX job_result_end ON job_result_window(end_at)`,
];
