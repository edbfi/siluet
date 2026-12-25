import { createHash } from "node:crypto";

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
	`CREATE TABLE setting (
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	revision INTEGER NOT NULL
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
];

/** Names this exact schema, so a directory is only opened by an app that can read it. */
export const schemaId = createHash("sha256").update(schema.join("\n")).digest("hex").slice(0, 16);
