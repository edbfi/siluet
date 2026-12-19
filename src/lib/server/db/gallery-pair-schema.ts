import { pairBindingPrefix } from "../services/queue/contracts/shared-video-binding";

// These checks constrain storage. The writer and readers must authenticate the
// job and match the current verified original by job, position and revision.
export const galleryPairSchema = [
	`CREATE TABLE gallery_pair_member (
	job_id TEXT NOT NULL REFERENCES image_job(id),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position IN (1,2)),
	generation INTEGER NOT NULL CHECK (typeof(generation)='integer' AND generation BETWEEN 1 AND 9007199254740991),
	cause TEXT NOT NULL DEFAULT 'completion' CHECK (cause IN ('completion','retry','download-again')),
	due INTEGER CHECK (typeof(due) IN ('null','integer') AND due BETWEEN 0 AND 9007199254740991),
	attempt TEXT UNIQUE CHECK (attempt IS NULL OR (typeof(attempt)='text' AND instr(attempt,char(0))=0 AND length(attempt)=36 AND attempt NOT GLOB '*[^0-9a-f-]*')),
	claimed_at INTEGER CHECK (typeof(claimed_at) IN ('null','integer') AND claimed_at BETWEEN 0 AND 9007199254740991),
	tries INTEGER NOT NULL DEFAULT 0 CHECK (typeof(tries)='integer' AND tries BETWEEN 0 AND 3),
	hold TEXT CHECK (hold IN ('failed','unsupported')),
	outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN
		('pending','missing','failed','captured','damaged','unsupported','unavailable','saved')),
	details TEXT CHECK (details IS NULL OR CASE WHEN typeof(details)='text' AND instr(details,char(0))=0 AND json_valid(details) THEN
		json_type(details)='object'
		AND json_type(json_remove(details,'$.retryUntil'),'$.retryUntil') IS NULL
		AND json_type(json_remove(details,'$.reason'),'$.reason') IS NULL
		AND (json_type(details,'$.retryUntil') IS NULL OR (json_type(details,'$.retryUntil')='integer'
			AND json_extract(details,'$.retryUntil') BETWEEN 0 AND 9007199254740991))
		AND (json_type(details,'$.reason') IS NULL OR (json_type(details,'$.reason')='text'
			AND instr(json_extract(details,'$.reason'),char(0))=0
			AND length(json_extract(details,'$.reason')) BETWEEN 1 AND 64)) ELSE 0 END),
	revision TEXT CHECK (revision IS NULL OR (typeof(revision)='text' AND instr(revision,char(0))=0 AND length(revision)=32 AND revision NOT GLOB '*[^0-9a-f]*')),
	width INTEGER CHECK (typeof(width) IN ('null','integer') AND width BETWEEN 1 AND 16384),
	height INTEGER CHECK (typeof(height) IN ('null','integer') AND height BETWEEN 1 AND 16384),
	saved_at INTEGER CHECK (typeof(saved_at) IN ('null','integer') AND saved_at BETWEEN 0 AND 9007199254740991),
	duration_ms INTEGER CHECK (typeof(duration_ms) IN ('null','integer') AND duration_ms BETWEEN 1 AND 46000),
	CHECK ((attempt IS NULL)=(claimed_at IS NULL) AND (attempt IS NULL OR due IS NOT NULL)),
	CHECK (due IS NULL OR (hold IS NULL AND tries<3)),
	CHECK (CASE WHEN revision IS NULL THEN
		width IS NULL AND height IS NULL AND saved_at IS NULL AND duration_ms IS NULL
		ELSE outcome='saved' AND due IS NULL AND hold IS NULL
			AND width IS NOT NULL AND height IS NOT NULL AND saved_at IS NOT NULL
			AND CASE position WHEN 1 THEN duration_ms IS NOT NULL
				AND width<=2206 AND height<=2206 AND width*height<=2088960
				ELSE duration_ms IS NULL AND width*height<=20000000 END END),
	PRIMARY KEY (job_id,position)
)`,
	`CREATE INDEX gallery_pair_pending ON gallery_pair_member(due,job_id,position)
	WHERE hold IS NULL AND (due IS NOT NULL OR attempt IS NOT NULL)`,
	`CREATE TRIGGER gallery_pair_parent BEFORE INSERT ON gallery_pair_member
	WHEN NOT EXISTS (SELECT 1 FROM image_job WHERE id=NEW.job_id AND state='completed'
		AND typeof(task_id)='text' AND length(task_id) BETWEEN 1 AND 256
		AND instr(task_id,char(0))=0 AND task_id NOT GLOB '*[^A-Za-z0-9_-]*'
		AND typeof(binding)='text' AND instr(binding,char(0))=0
		AND binding GLOB '${pairBindingPrefix}v1:${"[0-9a-f]".repeat(64)}')
	BEGIN SELECT RAISE(ABORT,'Expected completed pair'); END`,
	`CREATE TRIGGER gallery_pair_identity BEFORE UPDATE OF job_id,position ON gallery_pair_member
	WHEN NEW.job_id IS NOT OLD.job_id OR NEW.position IS NOT OLD.position
	BEGIN SELECT RAISE(ABORT,'Cannot change pair member identity'); END`,
];
