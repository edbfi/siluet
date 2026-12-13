import { constants } from "node:fs";
import { access, chmod, lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import {
	type Category,
	type DiagnosticProvider,
	type Level,
	type StoredEvent,
	severity,
} from "../../shared/diagnostics/event";

import type { CopyIndex } from "./diagnostic-copies";
import {
	logMembership,
	readEvents,
	reportAnchor,
	reportableIds,
	reportableJobs,
	reportTimeline,
} from "./diagnostic-reports";

const KiB = 1024;
const MiB = 1024 * KiB;

/** SPEC-diagnostics "Caps and retention". */
export const storeLimits = {
	/** `diagnostics.db` plus every `diagnostics.db-*` sidecar. */
	total: 16 * MiB,
	pageSize: 4 * KiB,
	pages: 3840,
	pruneAbove: 12 * MiB,
	pruneTo: 10 * MiB,
	insertBatch: 16,
	pruneBatch: 100,
	/**
	 * Worst-case WAL growth of one batch on the pinned Turso 0.8.4, rounded up from the
	 * measurement in `diagnostic-store.test.ts`. Raising the driver re-runs that test.
	 */
	growth: { insert: 512 * KiB, prune: 512 * KiB },
	retentionMs: 30 * 24 * 60 * 60 * 1000,
} as const;

export const files = ["diagnostics.db", "diagnostics.db-wal", "diagnostics.db-shm"] as const;

/** Each driver step, so a wrapper can inject faults or measure files around it. */
export type Step =
	| "page-cap"
	| "schema"
	| "quick-check"
	| "user-version"
	| "generation"
	| "checkpoint"
	| "insert"
	| "prune"
	| "used"
	| "read";

export type Queries = {
	all<T extends Record<string, unknown>>(step: Step, query: SQL): Promise<T[]>;
	run(step: Step, query: SQL): Promise<void>;
};
export type Connection = Queries & {
	transaction<T>(step: Step, work: (queries: Queries) => Promise<T>): Promise<T>;
	close(): Promise<void>;
};
/** Tests wrap the connection to inject driver faults and measure the files. */
export type Wrap = (connection: Connection, folder: string) => Connection;

export type ResetReason = "not-a-database" | "corrupt" | "quick-check" | "user-version";
export type Failure = "budget" | "full" | "failed";
export type Outcome = {
	/** The transaction committed. */
	committed: boolean;
	failure: Failure | null;
	/** The checkpoint after it completed and the files are within the cap. */
	settled: boolean;
	rows: number;
};

const notDatabase = /(?:^|: )File is not a database$/u;
const corrupt = /(?:^|: )Corrupt database(?::|$)/u;
const full = /(?:^|: )database or disk is full$/u;
/** Drizzle wraps the driver error as its `cause`; test each message in the chain. */
function matches(error: unknown, pattern: RegExp) {
	for (let at = error, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth++)
		if (pattern.test(at.message)) return true;
	return false;
}
export const isFull = (error: unknown) => matches(error, full);

class Damage extends Error {
	constructor(readonly reason: ResetReason) {
		super(reason);
	}
}

function damage(error: unknown): ResetReason | null {
	if (error instanceof Damage) return error.reason;
	if (matches(error, notDatabase)) return "not-a-database";
	if (matches(error, corrupt)) return "corrupt";
	return null;
}

const missing = (error: unknown) =>
	error instanceof Error && "code" in error && error.code === "ENOENT";
const inspect = (path: string) =>
	lstat(path).catch((error: unknown) => {
		if (missing(error)) return null;
		throw error;
	});

/** Regular files, not links, owned by this process's user. */
async function filesSafe(folder: string) {
	for (const name of files) {
		const info = await inspect(join(folder, name));
		if (info && (!info.isFile() || info.uid !== process.getuid?.())) return false;
	}
	return true;
}

async function prepareFolder(folder: string) {
	let info = await inspect(folder);
	if (!info) {
		await mkdir(folder, { mode: 0o700 });
		info = await lstat(folder);
	}
	if (!info.isDirectory() || info.uid !== process.getuid?.()) return false;
	if (info.mode & 0o077) await chmod(folder, 0o700);
	return true;
}

async function tighten(folder: string) {
	for (const name of files) {
		const info = await inspect(join(folder, name));
		if (info?.isFile() && info.mode & 0o077) await chmod(join(folder, name), 0o600);
	}
}

/** The combined size of `diagnostics.db` and every `diagnostics.db-*` sidecar. */
export async function storeSize(folder: string) {
	let total = 0;
	for (const name of await readdir(folder))
		if (name === "diagnostics.db" || name.startsWith("diagnostics.db-"))
			total += (await inspect(join(folder, name)))?.size ?? 0;
	return total;
}

async function connectDriver(path: string): Promise<Connection> {
	// The embedded Turso driver waits for a competing writer for at most 500 ms.
	const client = await connect(path, { timeout: 500 });
	const db = drizzle({ client });
	type Runner = Pick<typeof db, "all" | "run">;
	const queries = (runner: Runner): Queries => ({
		all: <T extends Record<string, unknown>>(_step: Step, query: SQL) => runner.all<T>(query),
		run: async (_step, query) => {
			await runner.run(query);
		},
	});
	return {
		...queries(db),
		transaction: (_step, work) => db.transaction((tx) => work(queries(tx))),
		close: () => client.close(),
	};
}

async function createSchema(connection: Connection) {
	await connection.transaction("schema", async (tx) => {
		await tx.run(
			"schema",
			sql`CREATE TABLE event (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				at INTEGER NOT NULL,
				level INTEGER NOT NULL,
				category TEXT NOT NULL,
				type TEXT NOT NULL,
				provider TEXT,
				job_id TEXT,
				body TEXT NOT NULL
			)`,
		);
		for (const column of ["category", "level", "provider", "job_id", "at"])
			await tx.run("schema", sql.raw(`CREATE INDEX event_${column} ON event(${column}, id)`));
		await tx.run(
			"schema",
			sql`CREATE TABLE store (singleton INTEGER PRIMARY KEY, generation TEXT NOT NULL)`,
		);
		await tx.run(
			"schema",
			sql`INSERT INTO store (singleton, generation) VALUES (1, ${crypto.randomUUID()})`,
		);
	});
	await connection.run("schema", sql`PRAGMA user_version = 1`);
}

async function checkpointOf(connection: Queries, folder: string) {
	const [row] = await connection.all<{ busy: number; log: number | null }>(
		"checkpoint",
		sql`PRAGMA wal_checkpoint(TRUNCATE)`,
	);
	const wal = await inspect(join(folder, "diagnostics.db-wal"));
	return row?.busy === 0 && row.log === 0 && (wal?.size ?? 0) === 0;
}

/** Open `diagnostics.db`, creating it when absent; damage surfaces as a `Damage` or driver error. */
async function openFile(folder: string, wrap: Wrap) {
	const path = join(folder, "diagnostics.db");
	const fresh = !(await inspect(path))?.size;
	const connection = wrap(await connectDriver(path), folder);
	try {
		await connection.all("page-cap", sql.raw(`PRAGMA max_page_count = ${storeLimits.pages}`));
		if (fresh) await createSchema(connection);
		await tighten(folder);
		// Validate before the first checkpoint, so an error that keeps the store leaves its
		// files, WAL included, byte-identical.
		const checks = await connection.all<{ quick_check: string }>(
			"quick-check",
			sql`PRAGMA quick_check`,
		);
		if (checks.length !== 1 || checks[0].quick_check !== "ok") throw new Damage("quick-check");
		const [version] = await connection.all<{ user_version: number }>(
			"user-version",
			sql`PRAGMA user_version`,
		);
		if (version?.user_version !== 1) throw new Damage("user-version");
		const [row] = await connection.all<{ generation: string }>(
			"generation",
			sql`SELECT generation FROM store WHERE singleton = 1`,
		);
		if (typeof row?.generation !== "string") throw new Error("Missing generation.");
		// Another connection can leave the checkpoint incomplete; writes then start paused.
		const checkpointed = await checkpointOf(connection, folder);
		return { connection, generation: row.generation, checkpointed };
	} catch (error) {
		await connection.close().catch(() => {});
		throw error;
	}
}

/** Unlink exactly the three store files after a fresh ownership check. */
async function removeFiles(folder: string) {
	if (!(await filesSafe(folder))) return false;
	await access(folder, constants.W_OK);
	for (const name of files)
		await unlink(join(folder, name)).catch((error: unknown) => {
			if (!missing(error)) throw error;
		});
	return true;
}

export type StoreOptions = { wrap?: Wrap };
export type Opened =
	| { store: DiagnosticStore; reset: ResetReason | null; checkpointed: boolean }
	| { store: null; reason: "unsafe" | "failed" };

/**
 * Open the diagnostics store under the verified private data directory (SPEC-diagnostics,
 * "Startup"). Only confirmed damage resets it; any other error leaves the files untouched.
 */
export async function openDiagnosticStore(
	dataDirectory: string,
	{ wrap = (connection) => connection }: StoreOptions = {},
): Promise<Opened> {
	const folder = join(dataDirectory, "diagnostics");
	try {
		if (!(await prepareFolder(folder)) || !(await filesSafe(folder)))
			return { store: null, reason: "unsafe" };
		await tighten(folder);
	} catch {
		return { store: null, reason: "failed" };
	}
	let reset: ResetReason | null = null;
	let opened: Awaited<ReturnType<typeof openFile>>;
	try {
		opened = await openFile(folder, wrap);
	} catch (error) {
		reset = damage(error);
		if (!reset) return { store: null, reason: "failed" };
		try {
			if (!(await removeFiles(folder))) return { store: null, reason: "unsafe" };
			opened = await openFile(folder, wrap);
		} catch {
			return { store: null, reason: "failed" };
		}
	}
	return { store: createStore(folder, wrap, opened), reset, checkpointed: opened.checkpointed };
}

export type StoreOps = ReturnType<typeof storeOps>;

export type EventFilters = {
	level?: Level;
	category?: Category;
	provider?: DiagnosticProvider;
	job?: string;
	from?: number;
	to?: number;
};

function storeOps(folder: string, state: { connection: Connection }) {
	let recovering = false;
	const size = () => storeSize(folder);
	const checkpoint = () => checkpointOf(state.connection, folder);

	/** Run one write or prune transaction within the size budget, then checkpoint. */
	async function guarded(
		kind: "insert" | "prune",
		work: (queries: Queries) => Promise<number>,
	): Promise<Outcome> {
		// After a failed transaction, checkpoint before the size check so recovery can prune.
		if (recovering) {
			recovering = !(await checkpoint().catch(() => false));
		}
		const growth = storeLimits.growth[kind];
		if ((await size()) + 2 * growth > storeLimits.total)
			return { committed: false, failure: "budget", settled: false, rows: 0 };
		let rows: number;
		try {
			rows = await state.connection.transaction(kind, work);
		} catch (error) {
			recovering = true;
			return {
				committed: false,
				failure: isFull(error) ? "full" : "failed",
				settled: false,
				rows: 0,
			};
		}
		const peak = await size();
		const complete = await checkpoint().catch(() => false);
		const settled = complete && peak <= storeLimits.total && (await size()) <= storeLimits.total;
		return { committed: true, failure: null, settled, rows };
	}

	return {
		size,
		checkpoint,
		/** Bytes in pages that hold data. */
		async used() {
			const [pages] = await state.connection.all<{ page_count: number }>(
				"used",
				sql`PRAGMA page_count`,
			);
			const [free] = await state.connection.all<{ freelist_count: number }>(
				"used",
				sql`PRAGMA freelist_count`,
			);
			return (pages.page_count - free.freelist_count) * storeLimits.pageSize;
		},
		insert(events: readonly StoredEvent[]) {
			return guarded("insert", async (tx) => {
				for (const event of events)
					await tx.run(
						"insert",
						sql`INSERT INTO event (at, level, category, type, provider, job_id, body) VALUES (
							${Date.parse(event.at)}, ${severity[event.level]}, ${event.category}, ${event.type},
							${event.provider}, ${event.ids.job}, ${JSON.stringify(event)})`,
					);
				return events.length;
			});
		},
		/** Delete one batch of the oldest events, or of those older than `before`. */
		prune(before?: number) {
			return guarded("prune", async (tx) => {
				const filter = before === undefined ? sql.raw("") : sql`WHERE at < ${before}`;
				const [row] = await tx.all<{ n: number }>(
					"prune",
					sql`SELECT count(*) AS n FROM (SELECT id FROM event ${filter} ORDER BY id LIMIT ${storeLimits.pruneBatch})`,
				);
				if (!row?.n) return 0;
				await tx.run(
					"prune",
					sql`DELETE FROM event WHERE id IN (SELECT id FROM event ${filter} ORDER BY id LIMIT ${storeLimits.pruneBatch})`,
				);
				return row.n;
			});
		},
		/** Read a whole page. For newer events, find the closest IDs first. */
		async page({
			level,
			category,
			provider,
			job,
			copies,
			from,
			to,
			before,
			after,
			limit = 50,
		}: EventFilters & {
			copies?: CopyIndex;
			before?: number;
			after?: number;
			limit?: number;
		} = {}) {
			const filters: SQL[] = [];
			if (level !== undefined) filters.push(sql`level >= ${severity[level]}`);
			if (category !== undefined) filters.push(sql`category = ${category}`);
			if (provider !== undefined) filters.push(sql`provider = ${provider}`);
			if (job !== undefined) filters.push(logMembership(job, copies));
			if (from !== undefined) filters.push(sql`at >= ${from}`);
			if (to !== undefined) filters.push(sql`at <= ${to}`);
			const ascending = before === undefined && after !== undefined;
			if (before !== undefined) filters.push(sql`id < ${before}`);
			else if (after !== undefined) filters.push(sql`id > ${after}`);
			return readEvents(
				state.connection,
				filters.length ? sql.join(filters, sql` AND `) : sql`1`,
				ascending,
				limit,
			);
		},
		event: async (id: number) => (await readEvents(state.connection, sql`id = ${id}`, false, 1))[0],
		reportAnchor: (copies: CopyIndex, job: string | undefined, id?: number) =>
			reportAnchor(state.connection, copies, job, id),
		reportableJobs: (copies: CopyIndex, jobs: string[]) =>
			reportableJobs(state.connection, copies, jobs),
		reportableIds: (copies: CopyIndex, ids: number[]) =>
			reportableIds(state.connection, copies, ids),
		reportTimeline: (copies: CopyIndex, anchor: StoredEvent & { id: number }, limit: number) =>
			reportTimeline(state.connection, copies, anchor, limit),
	};
}

function createStore(folder: string, wrap: Wrap, opened: Awaited<ReturnType<typeof openFile>>) {
	const state = { connection: opened.connection, generation: opened.generation, open: true };
	const ops = storeOps(folder, state);
	let tail: Promise<unknown> = Promise.resolve();
	/** One queue serializes reads, flushes, prunes, checkpoints, Clear and close. */
	function use<T>(work: (ops: StoreOps) => Promise<T>): Promise<T> {
		const result = tail.then(() => {
			if (!state.open) throw new Error("The diagnostics store is closed.");
			return work(ops);
		});
		tail = result.catch(() => {});
		return result;
	}
	return {
		folder,
		get generation() {
			return state.generation;
		},
		use,
		/**
		 * Discard the store and recreate it with a new generation. A lock or permission
		 * error never unlinks; the store closes and the caller treats diagnostics as unavailable.
		 */
		clear: () =>
			use(async () => {
				// A checkpoint that another connection blocks, a lock, a permission error or a
				// failed close never unlinks.
				let ready = false;
				try {
					ready = await checkpointOf(state.connection, folder);
					await access(folder, constants.W_OK);
				} catch {
					ready = false;
				}
				state.open = false;
				try {
					await state.connection.close();
				} catch {
					return false;
				}
				if (!ready) return false;
				try {
					if (!(await removeFiles(folder))) return false;
					const next = await openFile(folder, wrap);
					state.connection = next.connection;
					state.generation = next.generation;
					state.open = true;
					return true;
				} catch {
					return false;
				}
			}),
		close: () =>
			use(async () => {
				state.open = false;
				await state.connection.close();
			}).catch(() => {}),
	};
}
export type DiagnosticStore = ReturnType<typeof createStore>;
