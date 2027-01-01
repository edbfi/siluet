import { createHash } from "node:crypto";

/** Every table, created together in one transaction. */
export const schema = [
	`CREATE TABLE owner (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	username TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	-- The revision of the keyring that the sessions belong to. Under another one they all end.
	keyring_revision INTEGER NOT NULL,
	-- Rises with every change to the password, recovery key or authenticator.
	revision INTEGER NOT NULL DEFAULT 0,
	-- The sealed authenticator secret, while two-step sign-in is on.
	factor TEXT,
	-- The last time step used, so a code works once.
	factor_step INTEGER NOT NULL DEFAULT -1,
	-- Codes tried since the last correct one.
	factor_failures INTEGER NOT NULL DEFAULT 0
)`,
	`CREATE TABLE backup_code (digest TEXT PRIMARY KEY)`,
	`CREATE TABLE session (
	digest TEXT PRIMARY KEY,
	-- How the browser's key signs.
	algorithm TEXT NOT NULL CHECK (algorithm IN ('ML-DSA-87','P-256')),
	public_key TEXT NOT NULL UNIQUE,
	session_id TEXT NOT NULL UNIQUE,
	login_id TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL,
	last_activity INTEGER NOT NULL
)`,
	`CREATE TABLE provider_key (
	provider TEXT PRIMARY KEY,
	-- Rises when the key is replaced or removed.
	revision INTEGER NOT NULL,
	sealed TEXT,
	checked_at INTEGER
)`,
	`CREATE TABLE enhancer (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	revision INTEGER NOT NULL,
	sealed TEXT
)`,
	// A receipt prevents a repeated request from spending twice. No prompt or reply is kept.
	`CREATE TABLE enhancement (id TEXT PRIMARY KEY)`,
	`CREATE TABLE setting (
	-- Only what the owner chose. A choice that was never made has no row.
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL
)`,
	`CREATE TABLE retention (
	kind TEXT PRIMARY KEY,
	days INTEGER CHECK (days>0),
	last_run INTEGER,
	failed INTEGER NOT NULL DEFAULT 0,
	-- A failed run can still be retrying when the next daily scan falls due.
	started_at INTEGER NOT NULL,
	cutoff INTEGER
)`,
	// Only these copies were eligible when the run began. Check them again as they go.
	`CREATE TABLE cleanup (
	kind TEXT NOT NULL,
	id TEXT NOT NULL,
	PRIMARY KEY (kind, id)
)`,
	`CREATE TABLE rate_start (
	provider TEXT NOT NULL,
	kind TEXT NOT NULL,
	started INTEGER NOT NULL
)`,
	`CREATE INDEX rate_start_window ON rate_start (provider, kind, started)`,
	`CREATE TABLE rate_hold (
	provider TEXT NOT NULL,
	kind TEXT NOT NULL,
	until INTEGER NOT NULL,
	PRIMARY KEY (provider, kind)
)`,
	`CREATE TABLE event (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	at INTEGER NOT NULL,
	level TEXT NOT NULL CHECK (level IN ('info','warning','error')),
	type TEXT NOT NULL,
	message TEXT NOT NULL,
	provider TEXT,
	job TEXT,
	detail TEXT NOT NULL
)`,
	`CREATE INDEX event_at ON event (at)`,
	`CREATE TABLE send (
	id TEXT PRIMARY KEY,
	-- The jobs it made. Kept after they are removed, so a repeated request never makes others.
	jobs TEXT NOT NULL
)`,
	// Holds no text from a request: only numbers, switches, sizes and choices from a published list.
	`CREATE TABLE job (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	id TEXT NOT NULL UNIQUE,
	send TEXT NOT NULL,
	position INTEGER NOT NULL,
	batch_jobs INTEGER NOT NULL,
	provider TEXT NOT NULL,
	operation TEXT NOT NULL,
	model TEXT NOT NULL,
	title TEXT NOT NULL,
	output TEXT NOT NULL,
	options TEXT NOT NULL,
	estimate TEXT NOT NULL,
	-- When the catalog that the estimate comes from was built.
	catalog_built_at TEXT NOT NULL,
	-- The request's field for the job's ID, where the provider can look a task up by it.
	reference_field TEXT,
	-- The job whose task this one continues, and the job that continues this one.
	continues TEXT,
	claimed_by TEXT,
	-- The provider key it was sent with.
	key_revision INTEGER NOT NULL,
	-- Whether its sealed files are wanted: its request, and a message that may quote it. Any others
	-- are deleted.
	request_kept INTEGER NOT NULL,
	request_bytes INTEGER NOT NULL DEFAULT 0,
	state TEXT NOT NULL,
	-- Nothing happens until the owner acts.
	paused INTEGER NOT NULL DEFAULT 0,
	attempts INTEGER NOT NULL DEFAULT 0,
	-- Without what may repeat a request, which only the sealed message file has.
	message TEXT,
	-- What is to be said about the result, whatever happens while it is saved.
	notice TEXT,
	progress REAL,
	task TEXT,
	-- The request that continues the task.
	next TEXT,
	charge TEXT,
	created_at INTEGER NOT NULL,
	sent_at INTEGER,
	-- The last time the provider described the task, always later than the time before. A sealed
	-- message is shown only with the answer it came with.
	answered_at INTEGER,
	ended_at INTEGER,
	-- When the job, or its charge, is looked at next.
	act_at INTEGER,
	charge_at INTEGER
)`,
	`CREATE INDEX job_act ON job (act_at)`,
	`CREATE INDEX job_charge ON job (charge_at)`,
	`CREATE INDEX job_charging ON job (seq, id) WHERE charge_at IS NOT NULL`,
	`CREATE INDEX job_state ON job (state, created_at)`,
	`CREATE INDEX job_created ON job (created_at)`,
	`CREATE INDEX job_provider ON job (provider, created_at)`,
	`CREATE INDEX job_output ON job (output, created_at)`,
	`CREATE INDEX job_kept ON job (created_at) WHERE request_kept=1`,
	`CREATE TABLE result (
	job TEXT NOT NULL,
	position INTEGER NOT NULL,
	-- The file's sealed addresses at the provider.
	sealed TEXT NOT NULL,
	expires_at INTEGER,
	state TEXT NOT NULL CHECK (state IN ('pending','saved','gone')),
	PRIMARY KEY (job, position)
)`,
	// Jobs whose charge did not match their estimate. Kept after a job is removed.
	`CREATE TABLE price_miss (
	job TEXT PRIMARY KEY,
	model TEXT NOT NULL,
	catalog_built_at TEXT NOT NULL
)`,
	// A file in the gallery folder, on record just before it is put there.
	`CREATE TABLE asset (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	-- Also what the file and its preview are called on the disk.
	id TEXT NOT NULL UNIQUE,
	job TEXT,
	position INTEGER NOT NULL,
	-- A file keeps its model even when the owner removes its job.
	provider TEXT NOT NULL,
	model TEXT NOT NULL,
	title TEXT NOT NULL,
	-- What a download of it is called.
	name TEXT NOT NULL,
	type TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('image','video','other')),
	-- In bytes, before encryption.
	size INTEGER NOT NULL,
	-- The size of its preview. Null until one was tried, and 0 if there is none.
	preview INTEGER,
	-- Whether its file is not in the folder.
	missing INTEGER NOT NULL,
	-- Null until its file is in place.
	saved_at INTEGER
)`,
	`CREATE INDEX asset_job ON asset (job)`,
	`CREATE INDEX asset_saved ON asset (saved_at) WHERE missing=0`,
	`CREATE INDEX asset_kind ON asset (kind, saved_at) WHERE missing=0`,
	`CREATE INDEX asset_provider ON asset (provider, saved_at) WHERE missing=0`,
	`CREATE TABLE attachment (
	id TEXT PRIMARY KEY,
	-- \`awaited\`: its file is not in place yet. It has a size from just before that.
	state TEXT NOT NULL CHECK (state IN ('awaited','stored','removed')),
	type TEXT,
	size INTEGER,
	sha256 TEXT,
	treatment TEXT,
	used_at INTEGER NOT NULL
)`,
	// The same prepared input may be in drafts in several tabs at once.
	`CREATE TABLE attachment_draft (
	attachment TEXT NOT NULL,
	workspace TEXT NOT NULL,
	expires_at INTEGER NOT NULL,
	PRIMARY KEY (attachment, workspace)
)`,
	`CREATE TABLE job_attachment (
	job TEXT NOT NULL,
	attachment TEXT NOT NULL,
	kept INTEGER NOT NULL DEFAULT 0,
	seconds REAL,
	PRIMARY KEY (job, attachment)
)`,
	`CREATE INDEX attachment_jobs ON job_attachment (attachment, kept, job)`,
	// A file's link at a provider, for every job that sends the same bytes with the same key.
	`CREATE TABLE upload (
	provider TEXT NOT NULL,
	sha256 TEXT NOT NULL,
	key_revision INTEGER NOT NULL,
	sealed TEXT NOT NULL,
	expires_at INTEGER NOT NULL,
	PRIMARY KEY (provider, sha256)
)`,
];

/** Names this exact schema, so a directory is only opened by an app that can read it. */
export const schemaId = createHash("sha256").update(schema.join("\n")).digest("hex").slice(0, 16);
