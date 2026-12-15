/** Capture is independent of preview publication, including incomplete layer sets. */
export const galleryOriginalSchema = `CREATE TABLE gallery_original (
	job_id TEXT NOT NULL REFERENCES image_job (id),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND 100),
	revision TEXT PRIMARY KEY NOT NULL CHECK (length(revision)=32 AND revision NOT GLOB '*[^0-9a-f]*'),
	writing_attempt TEXT NOT NULL CHECK (length(writing_attempt)=36 AND writing_attempt NOT GLOB '*[^0-9a-f-]*'),
	kind TEXT NOT NULL CHECK (kind='image' OR (kind='video' AND position=1)),
	size INTEGER NOT NULL CHECK (typeof(size)='integer' AND size BETWEEN 1 AND 9007199254740991),
	file_identity TEXT NOT NULL CHECK (length(file_identity) BETWEEN 5 AND 128 AND file_identity NOT GLOB '*[^0-9/]*'),
	digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
	classification TEXT NOT NULL CHECK (classification IN ('pending','verified','unsupported','damaged')),
	reason TEXT,
	available INTEGER NOT NULL CHECK (available IN (0,1)),
	candidate INTEGER NOT NULL CHECK (candidate=0 OR (candidate=1 AND classification='pending')),
	reported_width INTEGER CHECK (reported_width IS NULL OR (typeof(reported_width)='integer' AND reported_width BETWEEN 1 AND 16384)),
	reported_height INTEGER CHECK (reported_height IS NULL OR (typeof(reported_height)='integer' AND reported_height BETWEEN 1 AND 16384)),
	report_mismatch INTEGER NOT NULL DEFAULT 0 CHECK (report_mismatch IN (0,1)),
	CHECK ((kind='image' AND classification='pending' AND available=1)
		OR (reported_width IS NULL AND reported_height IS NULL AND report_mismatch=0)),
	CHECK (CASE classification
		WHEN 'unsupported' THEN reason IS NOT NULL AND reason IN ('format','codec','duration','dimensions','size','profile')
		WHEN 'damaged' THEN reason IS NOT NULL AND reason IN ('container','decode')
		ELSE reason IS NULL END),
	UNIQUE (job_id,position,candidate)
)`;

// A removed revision must disappear from Jobs immediately, even when unlink
// needs another try. Keep its file name until the directory sync commits.
export const galleryOriginalRemovalSchema = `CREATE TABLE gallery_original_removal (
	job_id TEXT NOT NULL REFERENCES image_job (id),
	revision TEXT PRIMARY KEY NOT NULL CHECK (length(revision)=32 AND revision NOT GLOB '*[^0-9a-f]*')
)`;
