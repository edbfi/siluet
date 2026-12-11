import type { Stats } from "node:fs";
import { chmod, lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { syncDirectory } from "./directory-sync";

// The prompt store's files (SPEC-stored-prompts "Store"). Turso keeps deleted rows' bytes in the
// file, so prompts live in `prompts/<revision>.db` beside studio.db, and deleting them removes
// every file in `prompts/`. Nothing here queues or reads the setting; the prompt service does.

export const promptFolder = (dataDirectory: string) => join(dataDirectory, "prompts");
/** The store's files for one revision: the database and its two sidecars. */
export const revisionFiles = (revision: number) =>
	[`${revision}.db`, `${revision}.db-wal`, `${revision}.db-shm`] as const;

const ddl = {
	prompt_schema:
		"CREATE TABLE prompt_schema (singleton INTEGER PRIMARY KEY CHECK (singleton=1), version INTEGER NOT NULL CHECK (version=1))",
	job_prompt: `CREATE TABLE job_prompt (
	claim_id TEXT PRIMARY KEY NOT NULL,
	saved_at INTEGER NOT NULL,
	studio TEXT NOT NULL CHECK (studio IN ('image','video')),
	prompt TEXT CHECK (prompt IS NULL OR length(CAST(prompt AS BLOB)) BETWEEN 1 AND 200000),
	draft TEXT NOT NULL CHECK (json_valid(draft) AND json_type(draft)='object')
)`,
};

/** One saved prompt: the claim's Review ID, its studio, the wire prompt and the composer draft. */
export type PromptRow = {
	claimId: string;
	savedAt: number;
	studio: "image" | "video";
	prompt: string | null;
	draft: string;
};

/** An open store file. Tests wrap it to inject driver faults. */
export type PromptConnection = {
	insert(row: PromptRow): Promise<void>;
	/** The row saved under one claim ID, or null. */
	get(claimId: string): Promise<PromptRow | null>;
	fullPrompt(claimId: string): Promise<string | null>;
	previews(claimIds: readonly string[]): Promise<{
		previews: Record<string, string | null>;
		studios: Record<string, PromptRow["studio"]>;
	}>;
	count(): Promise<number>;
	close(): Promise<void>;
};
export type PromptFileOptions = {
	wrap?: (connection: PromptConnection) => PromptConnection;
	/** Takes a connection whose close failed after a refused open, to retry that close. */
	unclosed?: (connection: PromptConnection) => void;
	/** Unlinks one file; tests make it fail. */
	unlink?: (path: string) => Promise<void>;
	/** Flushes the folder's entries; tests interrupt it. */
	sync?: (folder: string) => Promise<void>;
};

/** Confirmed damage: the store is `unavailable` until a deletion removes its files. */
export class PromptDamage extends Error {}

const notDatabase = /(?:^|: )File is not a database$/u;
const corrupt = /(?:^|: )Corrupt database(?::|$)/u;
/** Drizzle wraps the driver error as its `cause`; test each message in the chain. */
export function isDamage(error: unknown) {
	if (error instanceof PromptDamage) return true;
	for (let at = error, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth++)
		if (notDatabase.test(at.message) || corrupt.test(at.message)) return true;
	return false;
}

const missing = (error: unknown) =>
	error instanceof Error && "code" in error && error.code === "ENOENT";
const inspect = (path: string) =>
	lstat(path).catch((error: unknown) => {
		if (missing(error)) return null;
		throw error;
	});
const owned = (info: Stats) => info.uid === process.getuid?.();

/** A refusal that is not damage: a link or another user's entry where the store expects its own. */
class Unsafe extends Error {}

/** The folder, created 0700 when `create` and absent; null when absent and not created. */
async function prepareFolder(folder: string, create: boolean) {
	let info = await inspect(folder);
	if (!info) {
		if (!create) return false;
		await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
			if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
		});
		info = await lstat(folder);
	}
	if (!info.isDirectory() || !owned(info)) throw new Unsafe("Prompt folder refused.");
	if (info.mode & 0o077) await chmod(folder, 0o700);
	return true;
}

/**
 * Each of this revision's files is absent or a regular file this user owns with one link, mode
 * 0600. A hard link elsewhere would keep the bytes a deletion of `prompts/` unlinks.
 */
async function checkFiles(folder: string, revision: number) {
	let present = false;
	for (const name of revisionFiles(revision)) {
		const info = await inspect(join(folder, name));
		if (!info) continue;
		if (!info.isFile() || !owned(info) || info.nlink !== 1)
			throw new Unsafe("Prompt file refused.");
		if (info.mode & 0o077) await chmod(join(folder, name), 0o600);
		if (name.endsWith(".db") && info.size > 0) present = true;
	}
	return present;
}

type Drizzle = ReturnType<typeof drizzle>;

// ECMAScript whitespace and line terminators other than ASCII space.
const whitespace =
	"\t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const previewLimit = 160;
const previewPrefix = 512;
const normalizePrompt = (text: SQL) =>
	[...whitespace].reduce((value, character) => sql`replace(${value}, ${character}, ' ')`, text);

/** Collapse whitespace, cut at 160 code points and keep stored NULL distinct from a missing row. */
async function readPreviews(db: Drizzle, claimIds: readonly string[]) {
	// Use a short text prefix when it proves truncation. An inconclusive prefix can end in
	// whitespace or at a NUL (where text substr stops), so only the full value can settle it.
	const nul = sql`instr(rest, char(0))`;
	const segment = sql`substr(rest, 1, remaining)`;
	const rows = await db.all<{
		id: string;
		preview: string | null;
		studio: PromptRow["studio"];
	}>(sql`
		WITH RECURSIVE sample(id, studio, prefix, bytes) AS (
			SELECT claim_id, studio, substr(prompt, 1, ${previewPrefix}), length(CAST(prompt AS BLOB))
			FROM job_prompt
			WHERE claim_id IN (SELECT value FROM json_each(${JSON.stringify(claimIds)}))
		), collapse(id, studio, rest, complete) AS (
			SELECT id, studio, trim(${normalizePrompt(sql`prefix`)}), prefix IS NULL OR length(CAST(prefix AS BLOB)) = bytes
			FROM sample
			UNION ALL
			SELECT id, studio, replace(rest, '  ', ' '), complete FROM collapse WHERE instr(rest, '  ') > 0
			UNION ALL
			SELECT id, collapse.studio, trim(${normalizePrompt(sql`prompt`)}), 1
			FROM collapse JOIN job_prompt ON claim_id = id
			WHERE NOT complete AND instr(rest, '  ') = 0 AND length(rest) <= ${previewLimit}
		), preview(id, studio, text, rest, remaining) AS (
			SELECT id, studio, '', rest, ${previewLimit} FROM collapse
			WHERE (complete OR length(rest) > ${previewLimit}) AND (rest IS NULL OR instr(rest, '  ') = 0)
			UNION ALL
			-- Advance past an embedded NUL by slicing bytes at its known code point boundary.
			SELECT id, studio, text || ${segment} || char(0),
				CAST(substr(CAST(rest AS BLOB), length(CAST(${segment} AS BLOB)) + 2) AS TEXT),
				remaining - ${nul}
			FROM preview WHERE ${nul} BETWEEN 1 AND remaining
		)
		SELECT id, studio, text || ${segment} ||
			CASE WHEN length(rest) > remaining OR ${nul} > remaining THEN '…' ELSE '' END AS preview
		FROM preview WHERE rest IS NULL OR ${nul} = 0 OR ${nul} > remaining
	`);
	return {
		previews: Object.fromEntries(rows.map(({ id, preview }) => [id, preview])),
		studios: Object.fromEntries(rows.map(({ id, studio }) => [id, studio])),
	};
}

function promptConnection(db: Drizzle, close: () => Promise<void>): PromptConnection {
	return {
		async insert(row) {
			await db.run(sql`INSERT INTO job_prompt (claim_id, saved_at, studio, prompt, draft)
				VALUES (${row.claimId}, ${row.savedAt}, ${row.studio}, ${row.prompt}, ${row.draft})`);
		},
		async get(claimId) {
			const row = await db.get<{
				claimId: string;
				savedAt: number;
				studio: PromptRow["studio"];
				prompt: string | null;
				draft: string;
			}>(sql`SELECT claim_id AS claimId, saved_at AS savedAt, studio, prompt, draft
				FROM job_prompt WHERE claim_id=${claimId}`);
			return row ?? null;
		},
		async fullPrompt(claimId) {
			const row = await db.get<{ prompt: string | null }>(
				sql`SELECT prompt FROM job_prompt WHERE claim_id=${claimId}`,
			);
			return row?.prompt ?? null;
		},
		previews: (claimIds) => readPreviews(db, claimIds),
		async count() {
			const row = await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM job_prompt`);
			return row?.n ?? 0;
		},
		close,
	};
}

async function createSchema(db: Drizzle) {
	await db.transaction(async (tx) => {
		await tx.run(sql.raw(ddl.prompt_schema));
		await tx.run(sql.raw(ddl.job_prompt));
		await tx.run(sql`INSERT INTO prompt_schema VALUES (1,1)`);
	});
}

const objectsOf = (db: Drizzle) =>
	db.all<{ type: string; name: string; sql: string }>(
		sql`SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY type,name`,
	);
let canonical: Promise<string> | undefined;
/** The DDL as this driver stores it, from a scratch in-memory database. */
function expectedObjects() {
	canonical ??= (async () => {
		const client = await connect(":memory:");
		try {
			const db = drizzle({ client });
			await createSchema(db);
			return JSON.stringify(await objectsOf(db));
		} finally {
			await client.close();
		}
	})();
	return canonical;
}

/** Exactly the two tables, their one schema row, and a clean quick check. */
async function verify(db: Drizzle) {
	if (JSON.stringify(await objectsOf(db)) !== (await expectedObjects()))
		throw new PromptDamage("schema");
	const rows = await db.all<{ singleton: number; version: number }>(
		sql`SELECT singleton, version FROM prompt_schema`,
	);
	if (rows.length !== 1 || rows[0].singleton !== 1 || rows[0].version !== 1)
		throw new PromptDamage("version");
	const checks = await db.all<{ quick_check: string }>(sql`PRAGMA quick_check`);
	if (checks.length !== 1 || checks[0].quick_check !== "ok") throw new PromptDamage("quick-check");
}

/**
 * Open the store file of `revision`, and no other. Without `create`, an absent folder or file,
 * or one whose schema was never created, opens nothing and answers null. Damage throws
 * `PromptDamage` or the driver's own error, which `isDamage` recognizes. Every other error
 * affects only this attempt. If the connection fails to close after a refused open, it goes
 * to `unclosed` before the error is thrown.
 */
export async function openPromptFile(
	folder: string,
	revision: number,
	{
		create,
		wrap = (connection) => connection,
		unclosed = () => {},
	}: { create: boolean } & PromptFileOptions,
): Promise<PromptConnection | null> {
	if (!(await prepareFolder(folder, create))) return null;
	const present = await checkFiles(folder, revision);
	if (!present && !create) return null;
	// The embedded Turso driver waits for a competing writer for at most 500 ms.
	const client = await connect(join(folder, `${revision}.db`), { timeout: 500 });
	const db = drizzle({ client });
	const connection = wrap(promptConnection(db, () => client.close()));
	try {
		// A file whose schema holds no user object was never created: a first creation that failed
		// after the header write left it, and it holds no prompt. It is absent to a read, and a
		// write creates it now, never damage.
		if (!present || (await objectsOf(db)).length === 0) {
			if (!create) {
				await connection.close().catch(() => unclosed(connection));
				return null;
			}
			await createSchema(db);
		}
		await checkFiles(folder, revision);
		await verify(db);
		return connection;
	} catch (error) {
		await connection.close().catch(() => unclosed(connection));
		throw error;
	}
}

/**
 * Unlink every file in `prompts/` but `keep`'s, then flush the folder. A link, another user's
 * entry, a directory or a file with another hard link, whose bytes an unlink would not remove,
 * is never unlinked or followed, and leaves the removal unfinished. An
 * absent folder is already empty. Answers whether the folder now holds only `keep`'s files and
 * any flush returned.
 */
export async function removePromptFiles(
	folder: string,
	keep: number | null,
	{ unlink: remove = unlink, sync = syncDirectory }: PromptFileOptions = {},
) {
	let info: Stats | null;
	try {
		info = await inspect(folder);
	} catch {
		return false;
	}
	if (!info) return true;
	if (!info.isDirectory() || !owned(info)) return false;
	const kept: readonly string[] = keep === null ? [] : revisionFiles(keep);
	let complete = true;
	try {
		for (const name of await readdir(folder)) {
			if (kept.includes(name)) continue;
			const path = join(folder, name);
			try {
				const entry = await inspect(path);
				if (!entry) continue;
				if (!entry.isFile() || !owned(entry) || entry.nlink !== 1) {
					complete = false;
					continue;
				}
				await remove(path);
			} catch (error) {
				if (!missing(error)) complete = false;
			}
		}
		await sync(folder);
	} catch {
		return false;
	}
	return complete;
}
