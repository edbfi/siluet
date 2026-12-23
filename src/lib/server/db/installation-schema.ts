import { sql } from "drizzle-orm";
import { maxInputPositions } from "../../shared/image-studio/references";
import { draftSchema } from "./draft-schema";
import { galleryOriginalRemovalSchema, galleryOriginalSchema } from "./gallery-original-schema";
import { galleryPairSchema } from "./gallery-pair-schema";
import { galleryLayerMemberSchema, galleryPositionedSchema } from "./gallery-positioned";
import { galleryMissingRetrySchema, galleryStagingSchema } from "./gallery-staging";
import type { StudioDatabase } from "./installation";
import { jobResultSchema } from "./job-result-schema";

// Create all tables, seed rows and the matching database identity in one transaction.
const schema = [
	`CREATE TABLE installation_schema (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	version INTEGER NOT NULL CHECK (version=16)
)`,
	`CREATE TABLE auth_attempt (
	id TEXT PRIMARY KEY NOT NULL,
	kind TEXT NOT NULL,
	started INTEGER NOT NULL
)`,
	`CREATE TABLE factor_attempt (
	id TEXT PRIMARY KEY NOT NULL,
	finished INTEGER
)`,
	`CREATE TABLE factor_budget (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	elapsed INTEGER NOT NULL,
	failures INTEGER NOT NULL
)`,
	`CREATE TABLE file_slot (
	job_id TEXT NOT NULL REFERENCES image_job (id),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND ${maxInputPositions}),
	outcome TEXT NOT NULL CHECK (outcome IN ('unsent','uploading','retrying','stored','unusable','unknown','rejected')),
	attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts)='integer' AND attempts BETWEEN 0 AND 6),
	uncertain INTEGER NOT NULL DEFAULT 0 CHECK (typeof(uncertain)='integer' AND uncertain BETWEEN 0 AND attempts),
	PRIMARY KEY (job_id, position)
)`,
	`CREATE TABLE gallery_image (
	job_id TEXT PRIMARY KEY NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('saved','unavailable','deleting')),
	mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp','video/mp4')),
	width INTEGER NOT NULL,
	height INTEGER NOT NULL,
	size INTEGER NOT NULL,
	digest TEXT NOT NULL,
	saved_at INTEGER NOT NULL,
	duration REAL,
	file_identity TEXT,
	video_codec TEXT CHECK (video_codec='hevc-main10'),
	video_colour TEXT CHECK (video_colour IN ('bt709','hlg')),
	set_attempt TEXT,
	requested INTEGER CHECK (typeof(requested) IN ('integer','null') AND requested BETWEEN 2 AND 15),
	delivered INTEGER CHECK (typeof(delivered) IN ('integer','null') AND delivered BETWEEN 1 AND requested),
	profile TEXT CHECK (profile IN ('standard','8k')),
	CHECK ((set_attempt IS NULL) = (requested IS NULL) AND (set_attempt IS NULL) = (delivered IS NULL)
		AND (set_attempt IS NULL) = (profile IS NULL)),
	CHECK (set_attempt IS NULL OR mime IN ('image/png','image/jpeg','image/webp')),
	CHECK ((video_codec IS NULL) = (video_colour IS NULL) AND (video_codec IS NULL OR mime='video/mp4')),
	CHECK (mime<>'video/mp4' OR (duration IS NOT NULL AND duration>0 AND duration<=61 AND file_identity IS NOT NULL))
)`,
	galleryPositionedSchema,
	galleryLayerMemberSchema,
	`CREATE TABLE gallery_member (
	job_id TEXT NOT NULL REFERENCES gallery_image (job_id),
	set_attempt TEXT NOT NULL,
	writing_attempt TEXT,
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND 15),
	state TEXT NOT NULL CHECK (state IN ('saved','refused','failed','unavailable','undelivered')),
	reason TEXT CHECK (reason IN ('decode','profile','mime','provider','undelivered','link','expired','transfer')),
	mime TEXT CHECK (mime IN ('image/png','image/jpeg','image/webp')),
	width INTEGER CHECK (typeof(width) IN ('integer','null') AND width BETWEEN 1 AND 16384),
	height INTEGER CHECK (typeof(height) IN ('integer','null') AND height BETWEEN 1 AND 16384),
	size INTEGER CHECK (typeof(size) IN ('integer','null') AND size BETWEEN 1 AND 269484032),
	digest TEXT CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
	CHECK ((state='saved') = (reason IS NULL)),
	CHECK (CASE state WHEN 'saved' THEN reason IS NULL
		WHEN 'refused' THEN reason IN ('decode','profile','mime')
		WHEN 'failed' THEN reason='provider'
		WHEN 'undelivered' THEN reason='undelivered'
		ELSE reason IN ('link','expired','transfer') END),
	CHECK (CASE WHEN state='saved'
		THEN writing_attempt IS NOT NULL AND mime IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL
			AND size IS NOT NULL AND digest IS NOT NULL
		ELSE writing_attempt IS NULL AND mime IS NULL AND width IS NULL AND height IS NULL
			AND size IS NULL AND digest IS NULL END),
	PRIMARY KEY (job_id, position)
)`,
	`CREATE TABLE image_batch (
	id TEXT PRIMARY KEY,
	binding TEXT NOT NULL,
	provider TEXT NOT NULL,
	revision INTEGER NOT NULL,
	model TEXT NOT NULL,
	operation TEXT NOT NULL CHECK (operation IN ('edit','generate')),
	terms_digest TEXT NOT NULL,
	disclosure_version TEXT NOT NULL,
	quote TEXT NOT NULL,
	accepted_unknown INTEGER NOT NULL CHECK (accepted_unknown IN (0,1)),
	request_count INTEGER NOT NULL CHECK (request_count BETWEEN 1 AND 5),
	retry_limit INTEGER NOT NULL CHECK (retry_limit BETWEEN 0 AND 3),
	created_at INTEGER NOT NULL,
	deadline INTEGER NOT NULL CHECK (deadline=created_at+120000),
	closed_reason TEXT,
	closed_at INTEGER
)`,
	`CREATE TABLE image_job (
	id TEXT NOT NULL PRIMARY KEY,
	binding TEXT NOT NULL,
	provider TEXT NOT NULL CHECK(provider IN ('poyo', 'toapis')),
	revision INTEGER NOT NULL,
	quote TEXT NOT NULL,
	accepted_unknown INTEGER NOT NULL DEFAULT 0 CHECK(accepted_unknown IN (0, 1)),
	state TEXT NOT NULL CHECK(state IN ('submitting', 'unknown', 'rejected', 'waiting', 'running', 'completed', 'failed')),
	model TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER,
	dispatch_started_at INTEGER,
	submission_recorded_at INTEGER,
	task_id TEXT,
	next_read_at INTEGER,
	read_token TEXT,
	read_failures INTEGER NOT NULL DEFAULT 0,
	pause_reason TEXT,
	rejection TEXT,
	billing TEXT,
	expires_at INTEGER,
	link_expires_at INTEGER,
	wallet_open INTEGER NOT NULL DEFAULT 0 CHECK(wallet_open IN (0, 1)),
	wallet_overlap INTEGER NOT NULL DEFAULT 0 CHECK(wallet_overlap IN (0, 1)),
	wallet_finish_by INTEGER,
	wallet_before TEXT,
	wallet_before_at INTEGER,
	wallet_after TEXT,
	wallet_after_at INTEGER,
	failure_reason TEXT CHECK(failure_reason IS NULL OR (failure_reason='reference_media_unreadable'
			AND provider='toapis' AND state='failed')),
	operation TEXT CHECK(operation IS NULL OR (
		typeof(operation)='text'
		AND length(operation) BETWEEN 1 AND 64
		AND length(CAST(operation AS BLOB))=length(operation)
		AND operation NOT GLOB '*[^a-z0-9-]*'
		AND operation NOT GLOB '-*'
		AND operation NOT GLOB '*-'
		AND instr(operation,'--')=0
	)
),
	batch_id TEXT,
	slot INTEGER CHECK(slot BETWEEN 1 AND 5),
	attempt INTEGER CHECK(attempt BETWEEN 1 AND 4),
	skipped TEXT CHECK(skipped IN ('retry-evidence','cooldown','expired','interrupted','continuation-refused','continuation-unconfirmed')),
	retry_state TEXT,
	completion_seen INTEGER NOT NULL DEFAULT 0 CHECK(completion_seen IN (0,1)),
	transient_failure TEXT CHECK(transient_failure IN ('service_busy','request_rate_limited')),
	retry_at INTEGER,
	throttle INTEGER NOT NULL DEFAULT 0,
	business_id TEXT,
	video_poll_deadline INTEGER CHECK(video_poll_deadline IS NULL OR (business_id IS NOT NULL AND task_id IS NOT NULL AND video_poll_deadline=submission_recorded_at+600000)),
	video_progress INTEGER CHECK(video_progress BETWEEN 0 AND 100),
	video_terms TEXT,
	video_observation_id TEXT,
	save_due INTEGER,
	save_hold TEXT CHECK(save_hold IS NULL OR save_hold IN ('removed','unsupported','webm','failed')),
	save_attempt TEXT,
	save_tries INTEGER NOT NULL DEFAULT 0 CHECK(save_tries BETWEEN 0 AND 3),
	file_owner TEXT,
	file_phase TEXT CHECK((file_phase IS NULL AND file_owner IS NULL)
		OR (file_owner IS NOT NULL AND file_phase IN ('waiting','claimed','uploading','uploaded','editing','unsent','upload-unknown','stored','upload-rejected','edit-unknown','edit-recorded'))),
	file_dispatch_place INTEGER NOT NULL DEFAULT 0 CHECK(file_dispatch_place=0 OR (file_dispatch_place=1 AND file_owner IS NOT NULL)),
	file_stop TEXT CHECK(file_stop IN
		('stage-changed','duplicate','expired-link','cooldown','interrupted','destination','unusable','key-changed','cancelled','continuation-refused','continuation-unconfirmed')),
	save_seconds INTEGER CHECK(save_seconds IS NULL OR (typeof(save_seconds)='integer' AND save_seconds>0 AND (video_terms IS NOT NULL OR business_id IS NOT NULL))),
	contract TEXT,
	file_references INTEGER CHECK(typeof(file_references) IN ('integer','null') AND file_references BETWEEN 1 AND ${maxInputPositions}),
	file_stop_slot INTEGER CHECK(typeof(file_stop_slot) IN ('integer','null') AND file_stop_slot BETWEEN 1 AND ${maxInputPositions}),
	save_outcome TEXT CHECK(save_outcome IS NULL OR COALESCE(CASE WHEN json_valid(save_outcome) THEN json_type(save_outcome)='object' END, 0)),
	file_other_slot INTEGER CHECK(typeof(file_other_slot) IN ('integer','null') AND file_other_slot BETWEEN 1 AND ${maxInputPositions}),
	poll_deadline INTEGER CHECK(poll_deadline IN ((CASE WHEN task_id IS NULL THEN created_at ELSE submission_recorded_at END)+120000, (CASE WHEN task_id IS NULL THEN created_at ELSE submission_recorded_at END)+300000)),
	phase_changed_at INTEGER,
	save_claimed_at INTEGER,
	uncertain_from INTEGER,
	uncertain_until INTEGER CHECK((uncertain_from IS NULL) = (uncertain_until IS NULL) AND (uncertain_until IS NULL OR uncertain_until>uncertain_from)),
	FOREIGN KEY (batch_id) REFERENCES image_batch(id)
)`,
	`CREATE TABLE nano_continuation (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES image_job(id),
	cutoff INTEGER NOT NULL CHECK(typeof(cutoff)='integer' AND cutoff BETWEEN 1 AND 8640000000000000),
	seal TEXT NOT NULL CHECK(length(seal)=64 AND seal NOT GLOB '*[^0-9a-f]*'),
	reservation TEXT CHECK(length(reservation)=36)
)`,
	...jobResultSchema,
	galleryOriginalSchema,
	galleryOriginalRemovalSchema,
	galleryStagingSchema,
	galleryMissingRetrySchema,
	...galleryPairSchema,
	`CREATE TABLE image_review_key (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	secret TEXT NOT NULL
)`,
	`CREATE TABLE installation (
	singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
	installation_id TEXT NOT NULL,
	claimed INTEGER NOT NULL CHECK (claimed IN (0, 1))
)`,
	`CREATE TABLE media_cleaning (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
	revision INTEGER NOT NULL CHECK (revision>=0)
)`,
	`CREATE TABLE model_refusal (
	provider TEXT NOT NULL CHECK (provider IN ('poyo', 'toapis')),
	model TEXT NOT NULL,
	credential_revision INTEGER NOT NULL,
	refused_at INTEGER NOT NULL,
	job_id TEXT NOT NULL,
	PRIMARY KEY (provider, model, credential_revision)
)`,
	`CREATE TABLE owner (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	username TEXT NOT NULL,
	password_hash TEXT NOT NULL,
	created_at INTEGER NOT NULL
)`,
	`CREATE TABLE owner_factor (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	id TEXT NOT NULL,
	envelope TEXT NOT NULL,
	used_step INTEGER NOT NULL,
	set_id TEXT NOT NULL,
	remaining INTEGER NOT NULL CHECK (remaining BETWEEN 0 AND 10)
)`,
	`CREATE TABLE owner_proof (
	digest TEXT NOT NULL PRIMARY KEY,
	owner_id INTEGER NOT NULL CHECK(owner_id=1),
	method TEXT NOT NULL,
	primary_revision INTEGER NOT NULL,
	revision INTEGER NOT NULL,
	origin TEXT NOT NULL,
	purpose TEXT NOT NULL,
	session_digest TEXT,
	candidate TEXT,
	expires INTEGER NOT NULL,
	public_key TEXT CHECK((purpose='signin') = (public_key IS NOT NULL))
)`,
	`CREATE TABLE owner_security (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	revision INTEGER NOT NULL,
	primary_revision INTEGER NOT NULL,
	enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
	recovery_required INTEGER NOT NULL CHECK (recovery_required IN (0,1))
)`,
	`CREATE TABLE poyo_upload_start (
	started INTEGER NOT NULL
)`,
	// Whether jobs save their prompts (SPEC-stored-prompts "Store"). The revision rises whenever
	// `enabled` changes; prompts themselves live in `prompts/<revision>.db`, never here.
	`CREATE TABLE prompt_storage (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
	revision INTEGER NOT NULL CHECK (revision>=0)
)`,
	`CREATE TABLE provider_credential (
	provider TEXT PRIMARY KEY NOT NULL CHECK (provider IN ('poyo', 'toapis')),
	revision INTEGER NOT NULL DEFAULT 0,
	ciphertext TEXT,
	verified_at INTEGER,
	seedream INTEGER CHECK (seedream IN (0, 1)),
	CHECK ((ciphertext IS NULL AND verified_at IS NULL AND seedream IS NULL)
			OR (ciphertext IS NOT NULL AND verified_at IS NOT NULL AND seedream IS NOT NULL))
)`,
	`CREATE TABLE provider_gate (
	provider TEXT PRIMARY KEY CHECK (provider IN ('poyo', 'toapis')),
	submit_after INTEGER DEFAULT 0,
	query_after INTEGER DEFAULT 0,
	upload_after INTEGER NOT NULL DEFAULT 0
)`,
	`CREATE TABLE provider_inventory (
	provider TEXT NOT NULL CHECK (provider='toapis'),
	origin TEXT NOT NULL,
	scope TEXT NOT NULL CHECK (scope IN ('image','video')),
	revision INTEGER NOT NULL,
	generation INTEGER NOT NULL CHECK (generation>0),
	checked_at INTEGER NOT NULL,
	outcome TEXT NOT NULL CHECK (outcome IN ('succeeded','rejected','unavailable')),
	models TEXT CHECK (CASE outcome WHEN 'succeeded'
			THEN COALESCE(CASE WHEN json_valid(models) THEN json_type(models)='array' END, 0)
			ELSE models IS NULL END),
	PRIMARY KEY (provider, origin, scope, revision)
)`,
	`CREATE TABLE provider_inventory_generation (
	provider TEXT NOT NULL CHECK (provider='toapis'),
	origin TEXT NOT NULL,
	scope TEXT NOT NULL CHECK (scope IN ('image','video')),
	issued INTEGER NOT NULL CHECK (issued>0),
	PRIMARY KEY (provider, origin, scope)
)`,
	`CREATE TABLE provider_start (
	provider TEXT NOT NULL,
	kind TEXT NOT NULL,
	started INTEGER NOT NULL
)`,
	`CREATE TABLE recovery_code (
	digest TEXT PRIMARY KEY NOT NULL,
	set_id TEXT NOT NULL
)`,
	`CREATE TABLE session (
	digest TEXT PRIMARY KEY NOT NULL,
	owner_id INTEGER NOT NULL REFERENCES owner (id),
	public_key TEXT NOT NULL UNIQUE,
	session_id TEXT NOT NULL UNIQUE,
	login_id TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL,
	last_activity INTEGER NOT NULL
)`,
	...draftSchema,
	`CREATE UNIQUE INDEX image_attempt ON image_job (batch_id, slot, attempt)`,
	`CREATE INDEX provider_start_window ON provider_start (provider, kind, started)`,
	`CREATE UNIQUE INDEX video_business_id ON image_job (business_id)`,
	// GET /activity: untracked candidates oldest first, tracked jobs by provider from their
	// acknowledgement, and recent endings by phase change.
	`CREATE INDEX image_job_activity ON image_job (created_at, id) WHERE state='submitting'
	OR (state='completed' AND save_hold IS NULL AND (save_due IS NOT NULL OR save_attempt IS NOT NULL))`,
	`CREATE INDEX image_job_tracking ON image_job (provider, submission_recorded_at) WHERE state IN ('waiting','running')`,
	`CREATE INDEX image_batch_activity ON image_batch (deadline) WHERE closed_reason IS NULL`,
	`CREATE INDEX image_batch_recent ON image_batch (closed_at) WHERE closed_reason<>'finished'`,
	`CREATE INDEX image_job_phase_changed ON image_job (phase_changed_at)`,
	`CREATE INDEX image_job_file_dispatch ON image_job (file_owner, provider, created_at) WHERE file_dispatch_place=1`,
	`INSERT INTO installation_schema VALUES (1,16)`,
	`INSERT INTO provider_credential(provider) VALUES ('poyo'), ('toapis')`,
	`INSERT INTO provider_gate(provider) VALUES ('poyo'), ('toapis')`,
	`INSERT INTO factor_budget VALUES (1,0,0)`,
	`INSERT INTO owner_security VALUES (1,0,0,0,0)`,
	`INSERT INTO media_cleaning VALUES (1,1,0)`,
	`INSERT INTO prompt_storage VALUES (1,1,0)`,
	`INSERT INTO image_review_key VALUES (1,lower(hex(randomblob(32))))`,
];

export async function initializeSchema(db: StudioDatabase, id: string) {
	await db.transaction(async (tx) => {
		for (const statement of schema) await tx.run(sql.raw(statement));
		await tx.run(
			sql`INSERT INTO installation(singleton, installation_id, claimed) VALUES (1, ${id}, 0)`,
		);
	});
}
