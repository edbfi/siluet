import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { databaseFull } from "./database-error";
import { files, openDiagnosticStore, storeLimits, storeSize } from "./diagnostic-store";
import { maximumEvent, measuring } from "./diagnostic-store.fixture";

let directory: string;
let folder: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "siluet-diagnostics-"));
	folder = join(directory, "diagnostics");
});
afterEach(async () => {
	chmodSync(directory, 0o700);
	if (statSync(folder, { throwIfNoEntry: false })) chmodSync(folder, 0o700);
	await rm(directory, { recursive: true, force: true });
});

const open = async (wrap?: ReturnType<typeof measuring>["wrap"]) => {
	const opened = await openDiagnosticStore(directory, wrap ? { wrap } : {});
	if (!opened.store) throw new Error(`unavailable: ${opened.reason}`);
	return opened;
};
const snapshot = () =>
	files.map((name) => {
		const path = join(folder, name);
		return statSync(path, { throwIfNoEntry: false }) ? readFileSync(path).toString("base64") : null;
	});
const mode = (path: string) => statSync(path).mode & 0o777;

describe("driver messages on Turso 0.8.4", () => {
	// An upgrade that changes these fails here rather than resetting or keeping a store by mistake.
	const failure = async (work: () => Promise<unknown>) => {
		try {
			await work();
		} catch (error) {
			return (error as Error).message.replace(directory, "<dir>");
		}
		return "no error";
	};

	test("pins the messages the store tells apart", async () => {
		mkdirSync(folder);
		writeFileSync(join(folder, "garbage.db"), Buffer.alloc(8192, 7));
		expect(await failure(() => connect(join(folder, "garbage.db")))).toBe(
			"failed to open database <dir>/diagnostics/garbage.db: File is not a database",
		);
		const { store } = await open();
		await store.close();
		const bytes = readFileSync(join(folder, "diagnostics.db"));
		bytes.fill(0xff, 4096, 8192);
		writeFileSync(join(folder, "diagnostics.db"), bytes);
		const damaged = await connect(join(folder, "diagnostics.db"));
		expect(await failure(() => damaged.all("PRAGMA quick_check"))).toStartWith(
			"step failed: Corrupt database: ",
		);
		await damaged.close();
		const full = await connect(join(folder, "full.db"));
		await full.exec("CREATE TABLE t(x)");
		await full.all("PRAGMA max_page_count = 3");
		const message = await failure(async () => {
			for (let i = 0; i < 10; i++) await full.run("INSERT INTO t VALUES (?)", "y".repeat(3000));
		});
		expect(message).toBe("step failed: database or disk is full");
		expect(databaseFull(new Error(message))).toBe(true);
		await full.close();
		chmodSync(join(folder, "garbage.db"), 0);
		expect(await failure(() => connect(join(folder, "garbage.db")))).toBe(
			"failed to open database <dir>/diagnostics/garbage.db: I/O error (open): permission denied",
		);
	});

	test("another process holds the lock", async () => {
		const { store } = await open();
		await store.close();
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`const { connect } = await import("@tursodatabase/database"); const c = await connect(${JSON.stringify(join(folder, "diagnostics.db"))}); await c.all("SELECT 1"); console.log("ready"); await Bun.sleep(10000);`,
			],
			{ stdout: "pipe", cwd: process.cwd() },
		);
		try {
			await child.stdout.getReader().read();
			const before = snapshot();
			const message = await failure(() => connect(join(folder, "diagnostics.db")));
			expect(message).toContain("Locking error: Failed locking file");
			expect(message).toContain("locked by another process");
			expect(await openDiagnosticStore(directory)).toEqual({ store: null, reason: "failed" });
			expect(snapshot()).toEqual(before);
		} finally {
			child.kill();
			await child.exited;
		}
	});
});

describe("startup", () => {
	test("creates a private folder and files with schema version 1", async () => {
		const { store, reset } = await open();
		expect(reset).toBeNull();
		expect(mode(folder)).toBe(0o700);
		expect(mode(join(folder, "diagnostics.db"))).toBe(0o600);
		expect(store.generation).toMatch(/^[0-9a-f-]{36}$/);
		await store.close();
		const raw = await connect(join(folder, "diagnostics.db"));
		expect(await raw.all("PRAGMA user_version")).toEqual([{ user_version: 1 }]);
		await raw.close();
	});

	test("tightens existing files and folder", async () => {
		const { store } = await open();
		await store.close();
		chmodSync(join(folder, "diagnostics.db"), 0o644);
		chmodSync(folder, 0o755);
		const again = await open();
		expect(mode(folder)).toBe(0o700);
		expect(mode(join(folder, "diagnostics.db"))).toBe(0o600);
		await again.store.close();
	});

	test("a corrupt file, a damaged page and a changed user_version reset the store", async () => {
		mkdirSync(folder, { mode: 0o700 });
		writeFileSync(join(folder, "diagnostics.db"), Buffer.alloc(8192, 7), { mode: 0o600 });
		const first = await open();
		expect(first.reset).toBe("not-a-database");
		const generation = first.store.generation;
		await first.store.use((ops) => ops.insert([maximumEvent(Date.now(), 0)]));
		await first.store.close();

		const bytes = readFileSync(join(folder, "diagnostics.db"));
		bytes.fill(0xff, 4096, 8192);
		writeFileSync(join(folder, "diagnostics.db"), bytes);
		const second = await open();
		expect(second.reset).toBe("corrupt");
		expect(second.store.generation).not.toBe(generation);
		await second.store.close();

		const raw = await connect(join(folder, "diagnostics.db"));
		await raw.exec("PRAGMA user_version = 2");
		await raw.close();
		const third = await open();
		expect(third.reset).toBe("user-version");
		expect(await third.store.use((ops) => ops.page())).toEqual([]);
		await third.store.close();
	});

	test("permission, lock and disk-full errors leave the files byte-identical", async () => {
		const { store } = await open();
		await store.use((ops) => ops.insert([maximumEvent(Date.now(), 0)]));
		await store.close();
		const before = snapshot();

		chmodSync(join(folder, "diagnostics.db"), 0);
		expect(await openDiagnosticStore(directory)).toEqual({ store: null, reason: "failed" });
		chmodSync(join(folder, "diagnostics.db"), 0o600);

		for (const message of ["database is locked", "step failed: database or disk is full"]) {
			const fault = measuring();
			fault.state.fault = (step) => (step === "checkpoint" ? message : null);
			expect(await openDiagnosticStore(directory, { wrap: fault.wrap })).toEqual({
				store: null,
				reason: "failed",
			});
		}
		expect(snapshot()).toEqual(before);
	});

	test("a lock error during validation leaves a store with a nonempty WAL byte-identical", async () => {
		const { store } = await open();
		await store.close();
		// A process that exits without closing leaves its writes in the WAL.
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`const { connect } = await import("@tursodatabase/database"); const c = await connect(${JSON.stringify(join(folder, "diagnostics.db"))}); await c.run("INSERT INTO event (at, level, category, type, body) VALUES (1, 10, 'upload', 'upload.started', '{}')"); process.exit(0);`,
			],
			{ cwd: process.cwd() },
		);
		await child.exited;
		expect(statSync(join(folder, "diagnostics.db-wal")).size).toBeGreaterThan(0);
		const before = snapshot();
		for (const step of ["quick-check", "user-version", "generation"] as const) {
			const fault = measuring();
			fault.state.fault = (at) => (at === step ? "database is locked" : null);
			expect(await openDiagnosticStore(directory, { wrap: fault.wrap })).toEqual({
				store: null,
				reason: "failed",
			});
			expect(fault.state.steps).not.toContain("checkpoint");
		}
		expect(snapshot()).toEqual(before);
	});

	test("a symlinked or foreign-owned store file leaves diagnostics unavailable and the target untouched", async () => {
		mkdirSync(folder, { mode: 0o700 });
		const target = join(directory, "target");
		writeFileSync(target, "keep");
		chmodSync(target, 0o644);
		symlinkSync(target, join(folder, "diagnostics.db-wal"));
		expect(await openDiagnosticStore(directory)).toEqual({ store: null, reason: "unsafe" });
		expect(readFileSync(target, "utf8")).toBe("keep");
		expect(mode(target)).toBe(0o644);
		await rm(join(folder, "diagnostics.db-wal"));

		const { store } = await open();
		await store.close();
		const before = snapshot();
		const uid = spyOn(process, "getuid").mockReturnValue(4242);
		try {
			expect(await openDiagnosticStore(directory)).toEqual({ store: null, reason: "unsafe" });
		} finally {
			uid.mockRestore();
		}
		expect(snapshot()).toEqual(before);
	});

	test("a symlinked folder leaves diagnostics unavailable", async () => {
		mkdirSync(join(directory, "elsewhere"));
		symlinkSync(join(directory, "elsewhere"), folder);
		expect(await openDiagnosticStore(directory)).toEqual({ store: null, reason: "unsafe" });
	});
});

describe("size budget on the pinned engine", () => {
	test("near the cap with a blocked checkpoint, insert and prune batches stay within 16 MiB", async () => {
		const fault = measuring();
		const { store } = await open(fault.wrap);
		const limit = storeLimits.total;
		let index = 0;
		const batch = () =>
			Array.from({ length: storeLimits.insertBatch }, () => maximumEvent(Date.now(), index++));
		// Fill to near the cap, leaving room for one more insert and one prune with headroom.
		await store.use(async (ops) => {
			while ((await ops.size()) + 2.5 * 1024 * 1024 <= limit) {
				const outcome = await ops.insert(batch());
				expect(outcome).toMatchObject({ committed: true, settled: true });
			}
		});
		const blocker = await connect(join(folder, "diagnostics.db"));
		await blocker.exec("BEGIN");
		await blocker.all("SELECT count(*) FROM event");
		try {
			await store.use(async (ops) => {
				const insert = await ops.insert(batch());
				expect(insert).toMatchObject({ committed: true, settled: false });
				const prune = await ops.prune();
				expect(prune).toMatchObject({ committed: true, settled: false, rows: 100 });
				// Keep writing while blocked until the headroom check refuses.
				let refused = false;
				for (let i = 0; i < 20 && !refused; i++)
					refused = (await ops.insert(batch())).failure === "budget";
				expect(refused).toBe(true);
				expect(await ops.size()).toBeLessThanOrEqual(limit);
			});
		} finally {
			await blocker.exec("COMMIT");
			await blocker.close();
		}
		await store.use(async (ops) => {
			expect(await ops.checkpoint()).toBe(true);
			expect(await ops.insert(batch())).toMatchObject({ committed: true, settled: true });
			expect(await ops.prune()).toMatchObject({ committed: true, settled: true, rows: 100 });
		});
		await store.close();
		console.info(
			`diagnostics peak ${fault.state.peak} bytes; worst insert WAL ${fault.state.growth.insert}, prune WAL ${fault.state.growth.prune}`,
		);
		expect(fault.state.peak).toBeLessThanOrEqual(limit);
		expect(fault.state.growth.insert).toBeLessThanOrEqual(storeLimits.growth.insert);
		expect(fault.state.growth.prune).toBeLessThanOrEqual(storeLimits.growth.prune);
		expect(await storeSize(folder)).toBeLessThanOrEqual(limit);
	}, 120_000);
});
