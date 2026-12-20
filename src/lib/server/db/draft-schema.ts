import { sentAttemptLimit } from "../../shared/activity/activity";
import { maxInputPositions } from "../../shared/image-studio/references";

// Jobs changes invalidate only the owning group, including an attempt in a
// Seedream dispatch. The primary key of each source supplies its job lookup.
const invalidate = (job: string) => `UPDATE draft_overview SET refresh=0
	WHERE id=COALESCE((SELECT batch_id FROM draft_member WHERE job_id=${job}),
		(SELECT batch_id FROM image_job WHERE id=${job}),${job}) AND refresh IS NOT 0;`;

// D2. Member 1 anchors the batch. The runtime keeps the open draft, file identities,
// stage leases, progress, captured credentials and hosted receipts in memory.
export const draftSchema = [
	`CREATE TABLE draft_member (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES image_job(id),
	batch_id TEXT NOT NULL CHECK (length(batch_id)>0),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position>0),
	owner TEXT NOT NULL CHECK (length(owner)>0),
	live INTEGER NOT NULL DEFAULT 1 CHECK (live IN (0,1)),
	handoff_at INTEGER CHECK (typeof(handoff_at) IN ('null','integer')),
	UNIQUE (batch_id,position)
)`,
	`CREATE INDEX draft_live ON draft_member (owner,batch_id,position) WHERE live=1`,
	// Starts and membership are immutable. Index one anchor per group in the
	// claim transaction, independently of subsequent status and Gallery writes.
	// Filter membership is refreshed lazily under the same connection as the page read.
	`CREATE TABLE draft_overview (
	id TEXT NOT NULL,
	started INTEGER NOT NULL,
	type TEXT NOT NULL CHECK (type IN ('job','draft','dispatch')),
	first TEXT NOT NULL,
	refresh INTEGER DEFAULT 0,
	active INTEGER NOT NULL DEFAULT 0,
	attention INTEGER NOT NULL DEFAULT 0,
	saved INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (id,type)
)`,
	`CREATE UNIQUE INDEX draft_overview_order ON draft_overview (started DESC,id)`,
	`CREATE INDEX draft_overview_refresh ON draft_overview (refresh,type) WHERE refresh IS NOT NULL`,
	...["active", "attention", "saved"].map(
		(filter) =>
			`CREATE INDEX draft_overview_${filter} ON draft_overview (started DESC,id) WHERE ${filter}=1`,
	),
	`CREATE TABLE draft_totals (
		singleton INTEGER PRIMARY KEY CHECK (singleton=1),
		active INTEGER NOT NULL, attention INTEGER NOT NULL, saved INTEGER NOT NULL
	)`,
	`INSERT INTO draft_totals VALUES(1,0,0,0)`,
	`CREATE TRIGGER draft_totals_change AFTER UPDATE OF active,attention,saved ON draft_overview BEGIN
		UPDATE draft_totals SET active=active+NEW.active-OLD.active,
			attention=attention+NEW.attention-OLD.attention,saved=saved+NEW.saved-OLD.saved;
	END`,
	`CREATE TRIGGER draft_totals_remove AFTER DELETE ON draft_overview BEGIN
		UPDATE draft_totals SET active=active-OLD.active,attention=attention-OLD.attention,saved=saved-OLD.saved;
	END`,
	`CREATE TRIGGER draft_overview_dispatch AFTER INSERT ON image_batch BEGIN
		INSERT INTO draft_overview(id,started,type,first) VALUES (NEW.id,NEW.created_at,'dispatch',NEW.id);
	END`,
	`CREATE TRIGGER draft_overview_job AFTER INSERT ON image_job WHEN NEW.batch_id IS NULL BEGIN
		INSERT INTO draft_overview(id,started,type,first) VALUES (NEW.id,NEW.created_at,'job',NEW.id);
	END`,
	`CREATE TRIGGER draft_overview_remove_job AFTER DELETE ON image_job WHEN OLD.batch_id IS NULL BEGIN
		DELETE FROM draft_overview WHERE id=OLD.id AND type='job';
	END`,
	`CREATE TRIGGER draft_overview_remove_dispatch AFTER DELETE ON image_batch BEGIN
		DELETE FROM draft_overview WHERE id=OLD.id AND type='dispatch';
	END`,
	// Draft claims insert the job first. Only the first claim keeps a row,
	// ordered by the batch ID even when a later member matches the filter.
	`CREATE TRIGGER draft_overview_member AFTER INSERT ON draft_member BEGIN
		DELETE FROM draft_overview WHERE id=NEW.job_id AND type='job';
		INSERT INTO draft_overview(id,started,type,first) SELECT NEW.batch_id,created_at,'draft',id
			FROM image_job WHERE NEW.position=1 AND id=NEW.job_id;
		UPDATE draft_overview SET refresh=0 WHERE id=NEW.batch_id AND refresh IS NOT 0;
	END`,
	`CREATE TRIGGER draft_overview_batch_changed AFTER UPDATE ON image_batch BEGIN
		UPDATE draft_overview SET refresh=0 WHERE id=NEW.id AND refresh IS NOT 0;
	END`,
	`CREATE TRIGGER draft_overview_attempt AFTER INSERT ON image_job WHEN NEW.batch_id IS NOT NULL BEGIN
		UPDATE draft_overview SET refresh=0 WHERE id=NEW.batch_id AND refresh IS NOT 0;
	END`,
	`CREATE TRIGGER draft_overview_attempt_removed AFTER DELETE ON image_job WHEN OLD.batch_id IS NOT NULL BEGIN
		UPDATE draft_overview SET refresh=0 WHERE id=OLD.batch_id AND refresh IS NOT 0;
	END`,
	`CREATE TRIGGER draft_overview_changed AFTER UPDATE ON image_job BEGIN
		${invalidate("NEW.id")}
	END`,
	...[
		"gallery_image",
		"gallery_member",
		"gallery_missing_retry",
		"gallery_original",
		"gallery_pair_member",
	].flatMap((table) =>
		["INSERT", "UPDATE", "DELETE"].map((action) => {
			const job = action === "DELETE" ? "OLD.job_id" : "NEW.job_id";
			return `CREATE TRIGGER draft_overview_${table}_${action} AFTER ${action} ON ${table} BEGIN
				${invalidate(job)}
			END`;
		}),
	),
	`CREATE TABLE draft_copy (
	batch_id TEXT NOT NULL,
	file INTEGER NOT NULL CHECK (typeof(file)='integer' AND file BETWEEN 1 AND ${maxInputPositions}),
	copy INTEGER NOT NULL CHECK (typeof(copy)='integer' AND copy>0),
	replacement TEXT CHECK (replacement IN ('expired','failed','cancelled','first-use','unreadable')),
	reserved_by TEXT NOT NULL REFERENCES draft_member(job_id),
	granted_to TEXT REFERENCES draft_member(job_id),
	granted_at INTEGER CHECK (typeof(granted_at) IN ('null','integer')),
	outcome TEXT NOT NULL DEFAULT 'reserved' CHECK (outcome IN
		('reserved','cancelled','granted','uploading','retrying','stored','unusable','unknown','rejected','unsent')),
	retired TEXT CHECK (retired IS NULL OR (retired IN ('expired','first-use','unreadable') AND outcome='stored')),
	attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts)='integer' AND attempts BETWEEN 0 AND ${sentAttemptLimit}),
	uncertain INTEGER NOT NULL DEFAULT 0 CHECK (typeof(uncertain)='integer' AND uncertain BETWEEN 0 AND attempts),
	first_try_at INTEGER CHECK (typeof(first_try_at) IN ('null','integer')),
	settled_at INTEGER CHECK (typeof(settled_at) IN ('null','integer')),
	expires_at INTEGER CHECK (expires_at IS NULL OR (typeof(expires_at)='integer' AND outcome='stored')),
	retries_used INTEGER NOT NULL DEFAULT 0 CHECK (typeof(retries_used)='integer' AND retries_used BETWEEN 0 AND ${sentAttemptLimit - 1}),
	sequence INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sequence)='integer' AND sequence>=attempts),
	attempt_start INTEGER CHECK (typeof(attempt_start) IN ('null','integer')),
	uncertain_from INTEGER,
	uncertain_until INTEGER,
	CHECK ((first_try_at IS NULL)=(sequence=0) AND attempts<=retries_used+1 AND retries_used<=sequence),
	CHECK ((settled_at IS NULL)=(outcome IN ('reserved','granted','uploading','retrying'))),
	CHECK ((copy=1)=(replacement IS NULL)),
	CHECK ((granted_to IS NULL)=(outcome IN ('reserved','cancelled')) AND (granted_at IS NULL)=(granted_to IS NULL)),
	CHECK ((outcome='uploading')=(attempt_start IS NOT NULL)),
	CHECK (CASE WHEN outcome IN ('reserved','cancelled','granted','unsent') THEN attempts=0
		WHEN outcome='unknown' THEN attempts=uncertain AND uncertain>0
		WHEN outcome='retrying' THEN attempts=uncertain
		ELSE attempts>uncertain END),
	CHECK ((uncertain=0 AND uncertain_from IS NULL AND uncertain_until IS NULL)
		OR (uncertain>0 AND typeof(uncertain_from)='integer' AND typeof(uncertain_until)='integer' AND uncertain_until>uncertain_from)),
	PRIMARY KEY (batch_id,file,copy)
)`,
	`CREATE INDEX draft_reservations ON draft_copy (reserved_by) WHERE outcome='reserved'`,
	`CREATE INDEX draft_grants ON draft_copy (granted_to) WHERE outcome IN ('granted','uploading','retrying')`,
	`CREATE INDEX draft_uncertainty ON draft_copy (uncertain_until) WHERE uncertain_until IS NOT NULL`,
	`CREATE TABLE draft_slot (
	batch_id TEXT NOT NULL,
	member INTEGER NOT NULL CHECK (typeof(member)='integer' AND member>0),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND ${maxInputPositions}),
	file INTEGER NOT NULL CHECK (typeof(file)='integer' AND file BETWEEN 1 AND position),
	copy INTEGER NOT NULL CHECK (typeof(copy)='integer' AND copy>0),
	authorized INTEGER NOT NULL CHECK (authorized IN (0,1)),
	PRIMARY KEY (batch_id,member,position),
	FOREIGN KEY (batch_id,member) REFERENCES draft_member(batch_id,position),
	FOREIGN KEY (batch_id,file,copy) REFERENCES draft_copy(batch_id,file,copy)
)`,
	// Only the first slot contributes a job to the indexed history of a copy.
	`CREATE INDEX draft_copy_members ON draft_slot (batch_id,file,copy,member) WHERE position=file`,
];
