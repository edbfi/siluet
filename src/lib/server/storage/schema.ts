import { createHash } from "node:crypto";

// Also installed when opening a studio created by 0.1.0.
export const enhancerTables = [
	`CREATE TABLE IF NOT EXISTS enhancer (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	revision INTEGER NOT NULL,
	sealed TEXT
)`,
	// A receipt prevents a repeated request from spending twice. No prompt or reply is kept.
	`CREATE TABLE IF NOT EXISTS enhancement (id TEXT PRIMARY KEY)`,
];

/** Every table, created together in one transaction. */
export const schema = [
	`CREATE TABLE installation (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	id TEXT NOT NULL
)`,
	`CREATE TABLE owner (
	singleton INTEGER PRIMARY KEY CHECK (singleton=1),
	username TEXT NOT NULL,
	password_hash TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	-- Rises with every change to the password or authenticator.
	revision INTEGER NOT NULL DEFAULT 0,
	-- The sealed authenticator secret, while two-step sign-in is on.
	factor TEXT,
	-- The last time step used, so a code works once.
	factor_step INTEGER NOT NULL DEFAULT -1,
	-- Codes tried since the last correct one.
	factor_failures INTEGER NOT NULL DEFAULT 0
)`,
	`CREATE TABLE recovery_code (digest TEXT PRIMARY KEY)`,
	`CREATE TABLE auth_attempt (
	id TEXT PRIMARY KEY,
	kind TEXT NOT NULL CHECK (kind IN ('claim','sign-in','factor')),
	started INTEGER NOT NULL
)`,
	`CREATE TABLE session (
	digest TEXT PRIMARY KEY,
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
	...enhancerTables,
	`CREATE TABLE setting (
	-- Only what the owner chose. A choice that was never made has no row.
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL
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
	`CREATE INDEX job_state ON job (state)`,
	`CREATE TABLE result (
	job TEXT NOT NULL,
	position INTEGER NOT NULL,
	-- The file's sealed addresses at the provider.
	sealed TEXT NOT NULL,
	expires_at INTEGER,
	state TEXT NOT NULL CHECK (state IN ('pending','saved','gone')),
	-- Its name in the gallery folder, known just before the finished file is put there.
	file TEXT,
	PRIMARY KEY (job, position)
)`,
	// Jobs whose charge did not match their estimate. Kept after a job is removed.
	`CREATE TABLE price_miss (
	job TEXT PRIMARY KEY,
	model TEXT NOT NULL,
	catalog_built_at TEXT NOT NULL
)`,
	`CREATE TABLE asset (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	id TEXT NOT NULL UNIQUE,
	job TEXT,
	position INTEGER NOT NULL,
	title TEXT NOT NULL,
	-- Its name in the gallery folder.
	file TEXT NOT NULL UNIQUE,
	type TEXT NOT NULL,
	size INTEGER NOT NULL,
	-- Null until one was tried, then whether there is one.
	preview INTEGER,
	missing INTEGER NOT NULL DEFAULT 0,
	saved_at INTEGER NOT NULL
)`,
	`CREATE INDEX asset_job ON asset (job)`,
	`CREATE TABLE attachment (
	id TEXT PRIMARY KEY,
	-- \`awaited\`: a job uses it and the page is still sending it.
	state TEXT NOT NULL CHECK (state IN ('awaited','stored','removed')),
	type TEXT,
	size INTEGER,
	sha256 TEXT,
	treatment TEXT,
	-- When its draft stopped using it.
	released_at INTEGER,
	used_at INTEGER NOT NULL
)`,
	`CREATE TABLE job_attachment (
	job TEXT NOT NULL,
	attachment TEXT NOT NULL,
	PRIMARY KEY (job, attachment)
)`,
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
