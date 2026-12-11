import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import * as diagnosticStore from "../../db/diagnostic-store";
import { files, storeLimits, type Wrap } from "../../db/diagnostic-store";
import { measuring, words } from "../../db/diagnostic-store.fixture";
import {
	consoleLines,
	createDiagnostics,
	type RecorderOptions,
	recorderLimits,
	startDiagnostics,
} from "./recorder";
import type { RecordInput } from "./redaction";

let directory: string;
let folder: string;
let lines: string[];
const clock = {
	t: Date.UTC(2026, 11, 9),
	now() {
		return this.t;
	},
};
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "siluet-recorder-"));
	folder = join(directory, "diagnostics");
	lines = [];
	clock.t = Date.UTC(2026, 11, 9);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const start = (options: RecorderOptions = {}) =>
	createDiagnostics(directory, {
		clock,
		interval: null,
		log: (line) => lines.push(line),
		...options,
	});
const poyoUpload = "https://api.poyo.ai/api/common/upload/stream";

const failed = (overrides: Partial<RecordInput> = {}): RecordInput => ({
	type: "upload.failed",
	provider: "poyo",
	ids: { job: crypto.randomUUID(), request: crypto.randomUUID() },
	attempt: { n: 6, of: 6 },
	http: { method: "POST", endpoint: poyoUpload, status: 504, ms: 56_000 },
	detail: { position: 1, files: 2, reason: "http-5xx" },
	...overrides,
});
const started = (): RecordInput => ({ type: "upload.started", detail: { position: 1, files: 1 } });
const attempt = (): RecordInput => ({
	type: "upload.attempt.failed",
	detail: { position: 1, files: 1 },
});

/** Upload failures whose redacted events are close to the 4 KiB cap. */
const bodies = Array.from({ length: 64 }, () =>
	JSON.stringify({
		msg: words(500),
		message: words(500),
		error: { message: words(500), type: "x" },
		detail: Array.from({ length: 5 }, () => ({ loc: ["body"], msg: words(500), type: "t" })),
	}),
);
let next = 0;
const maximum = () => failed({ response: { body: bodies[next++ % bodies.length] } });

const types = async (diagnostics: Awaited<ReturnType<typeof start>>) =>
	(await diagnostics.page({ limit: 5000 })).map((event) => event.type).reverse();
const raw = () =>
	files
		.map((name) => join(folder, name))
		.filter((path) => statSync(path, { throwIfNoEntry: false }))
		.map((path) => readFileSync(path).toString("latin1"))
		.join("");

describe("size", () => {
	test("50,000 maximum-size events stay within 16 MiB, oldest first, and pause while a checkpoint is blocked", async () => {
		const fault = measuring();
		const diagnostics = await start({ wrap: fault.wrap });
		const sample = await (async () => {
			diagnostics.record(maximum());
			await diagnostics.flush();
			return (await diagnostics.page({ limit: 1 }))[0];
		})();
		expect(Buffer.byteLength(JSON.stringify(sample))).toBeGreaterThan(3800);
		const begun = performance.now();
		let last = "";
		for (let written = 1; written < 50_000; written += storeLimits.insertBatch) {
			for (let i = 0; i < storeLimits.insertBatch; i++) {
				const input = maximum();
				last = input.ids?.job ?? "";
				diagnostics.record(input);
			}
			clock.t += 250;
			await diagnostics.flush();
			expect(diagnostics.state()).toBe("available");
		}
		const seconds = ((performance.now() - begun) / 1000).toFixed(1);
		const page = await diagnostics.page({ limit: 5000 });
		expect(page[0].ids.job).toBe(last);
		expect(page.at(-1)?.id).toBeGreaterThan(40_000);
		expect(fault.state.peak).toBeLessThanOrEqual(storeLimits.total);

		// Another connection blocks the checkpoint: the batch commits, then writes pause.
		const blocker = await connect(join(folder, "diagnostics.db"));
		await blocker.exec("BEGIN");
		await blocker.all("SELECT count(*) FROM event");
		const inserts = () => fault.state.steps.filter((step) => step === "insert").length;
		for (let i = 0; i < 16; i++) diagnostics.record(maximum());
		clock.t += 250;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		expect(lines).toEqual([consoleLines.paused]);
		const paused = inserts();
		for (let i = 0; i < 16; i++) diagnostics.record(maximum());
		clock.t += 60_000;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		expect(inserts()).toBe(paused);
		await blocker.exec("COMMIT");
		await blocker.close();
		clock.t += 60_000;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("available");
		expect(inserts()).toBe(paused + 16);
		expect(lines).toEqual([consoleLines.paused, consoleLines.resumed]);
		await diagnostics.close();
		console.info(`50,000 events in ${seconds} s; peak ${fault.state.peak} bytes`);
		expect(fault.state.peak).toBeLessThanOrEqual(storeLimits.total);
	}, 300_000);
});

describe("retention", () => {
	test("a 31-day-old event is gone after startup", async () => {
		const first = await start();
		first.record(started());
		await first.flush();
		clock.t += 24 * 60 * 60 * 1000;
		first.record(attempt());
		await first.flush();
		await first.close();
		clock.t += 30 * 24 * 60 * 60 * 1000;
		const second = await start();
		expect(await types(second)).toEqual(["upload.attempt.failed"]);
		await second.close();
	});

	test("an incomplete startup checkpoint starts paused and prunes nothing until it completes", async () => {
		const first = await start();
		first.record(started());
		await first.flush();
		await first.close();
		clock.t += storeLimits.retentionMs + 1;
		const blocker = await connect(join(folder, "diagnostics.db"));
		await blocker.exec("BEGIN");
		await blocker.all("SELECT count(*) FROM event");
		let second: Awaited<ReturnType<typeof start>>;
		try {
			second = await start();
			expect(second.state()).toBe("paused");
			expect(lines).toEqual([consoleLines.paused]);
		} finally {
			await blocker.exec("COMMIT");
			await blocker.close();
		}
		expect(await types(second)).toEqual(["upload.started"]);
		clock.t += recorderLimits.pauseMs;
		await second.flush();
		expect(second.state()).toBe("available");
		expect(await types(second)).toEqual([]);
		await second.close();
	});

	test("age pruning runs hourly", async () => {
		const diagnostics = await start();
		diagnostics.record(started());
		await diagnostics.flush();
		clock.t += storeLimits.retentionMs + 1;
		diagnostics.record(attempt());
		await diagnostics.flush();
		expect(await types(diagnostics)).toEqual(["upload.attempt.failed"]);
		await diagnostics.close();
	});

	test("a failed age prune is retried after the pause, not an hour later", async () => {
		const fault = measuring();
		const diagnostics = await start({ wrap: fault.wrap });
		diagnostics.record(started());
		await diagnostics.flush();
		clock.t += storeLimits.retentionMs + 1;
		let failures = 1;
		fault.state.fault = (step) =>
			step === "prune" && failures-- > 0 ? "database is locked" : null;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		expect(await types(diagnostics)).toEqual(["upload.started"]);
		clock.t += recorderLimits.pauseMs;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("available");
		expect(await types(diagnostics)).toEqual([]);
		await diagnostics.close();
	});
});

describe("queue and rate", () => {
	test("overflow keeps errors, drops what cannot be evicted and records the counts", async () => {
		const diagnostics = await start();
		for (let i = 0; i < 600; i++) diagnostics.record(failed());
		diagnostics.record(started());
		diagnostics.record(attempt());
		for (let i = 0; i < 500; i++) diagnostics.record(failed());
		for (let i = 0; i < 80; i++) await diagnostics.flush();
		const stored = await diagnostics.page({ limit: 2000 });
		expect(stored.filter((event) => event.type === "upload.failed")).toHaveLength(1024);
		const report = stored.find((event) => event.type === "diagnostics.dropped");
		expect(report?.detail).toMatchObject({ info: 1, warn: 1, error: 76, rejected: 0 });
		await diagnostics.close();
	});

	test("a full queue evicts the oldest info for a warn", async () => {
		const diagnostics = await start();
		for (let i = 0; i < 60; i++) diagnostics.record(started());
		for (let i = 0; i < 452; i++) diagnostics.record(failed());
		diagnostics.record(attempt());
		for (let i = 0; i < 40; i++) await diagnostics.flush();
		const stored = await diagnostics.page({ limit: 1000 });
		expect(stored.filter((event) => event.type === "upload.started")).toHaveLength(59);
		expect(stored.find((event) => event.type === "diagnostics.dropped")?.detail).toMatchObject({
			info: 1,
		});
		await diagnostics.close();
	});

	test("bursts above 100 per category drop info first, then warn; upload errors are exempt", async () => {
		const diagnostics = await start();
		for (let i = 0; i < 100; i++) diagnostics.record(started());
		for (let i = 0; i < 100; i++) diagnostics.record(attempt());
		for (let i = 0; i < 50; i++) diagnostics.record(failed());
		for (let i = 0; i < 40; i++) await diagnostics.flush();
		const stored = await diagnostics.page({ limit: 1000 });
		const count = (type: string) => stored.filter((event) => event.type === type).length;
		expect(count("upload.started")).toBe(60);
		expect(count("upload.attempt.failed")).toBe(20);
		expect(count("upload.failed")).toBe(50);
		clock.t += 2000;
		diagnostics.record(started());
		await diagnostics.flush();
		await diagnostics.flush();
		expect((await diagnostics.page({ limit: 1 }))[0].type).toBe("upload.started");
		await diagnostics.close();
	});

	test("record never throws and drops unregistered types", async () => {
		const diagnostics = await start();
		expect(() => diagnostics.record({ type: "nope" })).not.toThrow();
		expect(() => diagnostics.record(null as unknown as RecordInput)).not.toThrow();
		await diagnostics.flush();
		await diagnostics.flush();
		expect((await diagnostics.page())[0].detail).toMatchObject({ rejected: 1 });
		await diagnostics.close();
	});

	test("a sensitive value with an isolated surrogate still writes its event, the value hidden", async () => {
		const diagnostics = await start();
		const url = "https://files.example.org/hosted/upload-1?sig=lone-\uD800-surrogate-1";
		diagnostics.record(
			failed({
				sensitive: { urls: [url] },
				response: { body: JSON.stringify({ msg: `Stored at ${url}` }) },
			}),
		);
		await diagnostics.flush();
		const [event] = await diagnostics.page();
		expect(event?.type).toBe("upload.failed");
		expect(JSON.stringify(event)).not.toContain("files.example.org");
		await diagnostics.close();
	});
});

describe("full store", () => {
	test("at a real page cap, recovery checkpoints and prunes rather than pausing", async () => {
		const fault = measuring();
		fault.state.afterPageCap = async (queries) => {
			await queries.all("page-cap", sql`PRAGMA max_page_count = 400`);
		};
		const diagnostics = await start({ wrap: fault.wrap });
		for (let round = 0; round < 40; round++) {
			for (let i = 0; i < 16; i++) diagnostics.record(maximum());
			clock.t += 1000;
			await diagnostics.flush();
		}
		expect(diagnostics.state()).toBe("available");
		expect(lines).toEqual([]);
		expect(fault.state.steps).toContain("prune");
		const stored = await diagnostics.page({ limit: 1000 });
		expect(stored.length).toBeGreaterThan(100);
		expect(stored.every((event) => event.type === "upload.failed")).toBe(true);
		await diagnostics.close();
	});

	test("a disk that stays full pauses, keeps errors within 1,024 and drops and counts the rest", async () => {
		const fault = measuring();
		const diagnostics = await start({ wrap: fault.wrap });
		fault.state.fault = (step) =>
			step === "insert" || step === "prune" ? "step failed: database or disk is full" : null;
		diagnostics.record(started());
		diagnostics.record(attempt());
		for (let i = 0; i < 14; i++) diagnostics.record(failed());
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		expect(lines).toEqual([consoleLines.paused]);
		// The studio keeps serving: records still queue, and errors past 1,024 drop.
		for (let i = 0; i < 1100; i++) diagnostics.record(failed());
		clock.t += 60_000;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		fault.state.fault = () => null;
		clock.t += 60_000;
		for (let i = 0; i < 100; i++) await diagnostics.flush();
		expect(diagnostics.state()).toBe("available");
		const stored = await diagnostics.page({ limit: 2000 });
		expect(stored.filter((event) => event.type === "upload.failed")).toHaveLength(1024);
		const report = stored.find((event) => event.type === "diagnostics.dropped");
		// 14 + 1,100 errors against the 1,024 bound; the info and the warn of the failed batch.
		expect(report?.detail).toMatchObject({ info: 1, warn: 1, error: 90 });
		// Each retry after a pause resumes, fails and pauses again: one line per change.
		expect(lines).toEqual([
			consoleLines.paused,
			consoleLines.resumed,
			consoleLines.paused,
			consoleLines.resumed,
		]);
		await diagnostics.close();
	});
});

describe("full store recovery", () => {
	test("a blocked checkpoint stops recovery instead of pruning and retrying", async () => {
		const fault = measuring();
		const diagnostics = await start({ wrap: fault.wrap });
		diagnostics.record(failed());
		await diagnostics.flush();
		const blocker = await connect(join(folder, "diagnostics.db"));
		await blocker.exec("BEGIN");
		await blocker.all("SELECT count(*) FROM event");
		try {
			fault.state.fault = (step) =>
				step === "insert" ? "step failed: database or disk is full" : null;
			const from = fault.state.steps.length;
			diagnostics.record(failed());
			await diagnostics.flush();
			expect(diagnostics.state()).toBe("paused");
			const steps = fault.state.steps.slice(from);
			expect(steps.filter((step) => step === "insert")).toHaveLength(1);
			expect(steps).not.toContain("prune");
		} finally {
			await blocker.exec("COMMIT");
			await blocker.close();
		}
		await diagnostics.close();
	});

	test("a diagnostics.dropped report that cannot be written gives its counts back", async () => {
		const fault = measuring();
		const diagnostics = await start({ wrap: fault.wrap });
		for (let i = 0; i < 600; i++) diagnostics.record(failed());
		diagnostics.record(started());
		for (let i = 0; i < 500; i++) diagnostics.record(failed());
		// The first write succeeds and queues the report of 1 info and 76 errors in front.
		await diagnostics.flush();
		fault.state.fault = (step) =>
			step === "insert" || step === "prune" ? "step failed: database or disk is full" : null;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		fault.state.fault = () => null;
		clock.t += 60_000;
		for (let i = 0; i < 80; i++) await diagnostics.flush();
		const reports = (await diagnostics.page({ limit: 2000 })).filter(
			(event) => event.type === "diagnostics.dropped",
		);
		const total = (key: "info" | "error") =>
			reports.reduce((sum, event) => sum + Number(event.detail[key]), 0);
		expect(total("info")).toBe(1);
		expect(total("error")).toBe(76);
		await diagnostics.close();
	});
});

describe("opening in the background", () => {
	afterEach(() => mock.restore());

	test("events recorded while the store opens are kept and written once it is ready", async () => {
		const gate = Promise.withResolvers<void>();
		const open = diagnosticStore.openDiagnosticStore;
		spyOn(diagnosticStore, "openDiagnosticStore").mockImplementationOnce(async (...args) => {
			await gate.promise;
			return open(...args);
		});
		const diagnostics = startDiagnostics(directory, {
			clock,
			interval: null,
			log: (line) => lines.push(line),
		});
		diagnostics.record(started());
		diagnostics.record(failed());
		expect(diagnostics.state()).toBe("available");
		await diagnostics.flush();
		gate.resolve();
		await diagnostics.ready;
		await diagnostics.flush();
		expect(await types(diagnostics)).toEqual(["upload.started", "upload.failed"]);
		expect(lines).toEqual([]);
		await diagnostics.close();
	});

	test("close resolves within its limit while the startup prune stalls, and the store closes later", async () => {
		const gate = Promise.withResolvers<void>();
		const stalled = Promise.withResolvers<void>();
		let stalling = true;
		let closed = false;
		const wrap: Wrap = (inner) => {
			return {
				all: (step, query) => inner.all(step, query),
				run: (step, query) => inner.run(step, query),
				async transaction(step, work) {
					if (step === "prune" && stalling) {
						stalling = false;
						stalled.resolve();
						await gate.promise;
					}
					return inner.transaction(step, work);
				},
				async close() {
					closed = true;
					await inner.close();
				},
			};
		};
		const diagnostics = startDiagnostics(directory, {
			clock,
			wrap,
			interval: 5,
			closeMs: 100,
			log: (line) => lines.push(line),
		});
		diagnostics.record(failed());
		await stalled.promise;
		const intervals = spyOn(globalThis, "setInterval");
		const began = performance.now();
		await diagnostics.close();
		expect(performance.now() - began).toBeLessThan(1000);
		expect(closed).toBe(false);
		// The late store still closes once the prune it waits behind finishes.
		gate.resolve();
		for (let i = 0; i < 200 && !closed; i++) await Bun.sleep(5);
		expect(closed).toBe(true);
		// The late open starts no flush or prune interval once close has begun.
		await Bun.sleep(50);
		expect(intervals).not.toHaveBeenCalled();
		intervals.mockRestore();
	});

	test("a store that fails to open leaves diagnostics unavailable with one fixed line", async () => {
		spyOn(diagnosticStore, "openDiagnosticStore").mockRejectedValueOnce(
			new Error("/private/path driver message"),
		);
		const diagnostics = startDiagnostics(directory, {
			clock,
			interval: null,
			log: (line) => lines.push(line),
		});
		diagnostics.record(failed());
		await diagnostics.ready;
		expect(diagnostics.state()).toBe("unavailable");
		expect(diagnostics.canClear()).toBe(false);
		expect(lines).toEqual([consoleLines.unavailable]);
		await diagnostics.close();
	});
});

describe("startup and Clear", () => {
	test("a corrupt store resets and records diagnostics.reset", async () => {
		mkdirSync(folder, { mode: 0o700 });
		writeFileSync(join(folder, "diagnostics.db"), Buffer.alloc(8192, 7), { mode: 0o600 });
		const diagnostics = await start();
		await diagnostics.flush();
		const [reset] = await diagnostics.page();
		expect(reset).toMatchObject({
			type: "diagnostics.reset",
			detail: { reason: "not-a-database" },
		});
		await diagnostics.close();
	});

	test("an unsafe store leaves diagnostics unavailable, Clear disabled and the target untouched", async () => {
		mkdirSync(folder, { mode: 0o700 });
		const target = join(directory, "target");
		writeFileSync(target, "keep");
		symlinkSync(target, join(folder, "diagnostics.db"));
		const diagnostics = await start();
		expect(diagnostics.state()).toBe("unavailable");
		expect(diagnostics.canClear()).toBe(false);
		expect(await diagnostics.clear()).toBe(false);
		expect(() => diagnostics.record(failed())).not.toThrow();
		await diagnostics.flush();
		await diagnostics.close();
		expect(readFileSync(target, "utf8")).toBe("keep");
		expect(lines).toEqual([consoleLines.unavailable]);
	});

	test("Clear during a Jobs flush discards old reports and keeps later events after restart", async () => {
		const fault = measuring();
		const first = await start({ wrap: fault.wrap });
		const job = crypto.randomUUID();
		for (let i = 0; i < 40; i++) first.record(failed({ ids: { job } }));
		await first.flush();
		const generation = first.generation;
		let clearing: Promise<boolean> | undefined;
		fault.state.fault = (step) => {
			if (step === "insert" && !clearing) {
				clearing = first.clear();
				first.record(attempt());
			}
			return null;
		};
		expect(await first.jobsWithReports([job])).toEqual([]);
		expect(await clearing).toBe(true);
		expect(first.generation).not.toBe(generation);
		expect(await first.jobsWithReports([job])).toEqual([]);
		first.record(started());
		for (let i = 0; i < 4; i++) await first.flush();
		await first.close();
		const second = await start();
		expect(await types(second)).toEqual([
			"diagnostics.cleared",
			"upload.attempt.failed",
			"upload.started",
		]);
		await second.close();
	});

	test("a flush scheduled before Clear never writes events recorded after it", async () => {
		const diagnostics = await start();
		diagnostics.record(started());
		await diagnostics.flush();
		diagnostics.record(failed());
		const reading = diagnostics.page();
		const flushing = diagnostics.flush();
		const clearing = diagnostics.clear();
		diagnostics.record(attempt());
		await Promise.all([reading, flushing]);
		expect(await clearing).toBe(true);
		for (let i = 0; i < 3; i++) await diagnostics.flush();
		expect(await types(diagnostics)).toEqual(["diagnostics.cleared", "upload.attempt.failed"]);
		await diagnostics.close();
	});

	test("Clear racing close resolves false instead of rejecting", async () => {
		const diagnostics = await start();
		const closing = diagnostics.close();
		const clearing = diagnostics.clear();
		await closing;
		expect(await clearing).toBe(false);
	});

	test("Clear discards the dropped counts from before it", async () => {
		const diagnostics = await start();
		diagnostics.record({ type: "upload.exploded" });
		expect(await diagnostics.clear()).toBe(true);
		for (let i = 0; i < 3; i++) await diagnostics.flush();
		expect(await types(diagnostics)).toEqual(["diagnostics.cleared"]);
		await diagnostics.close();
	});

	test("a checkpoint another connection blocks makes Clear unlink nothing", async () => {
		const diagnostics = await start();
		diagnostics.record(failed());
		await diagnostics.flush();
		const path = join(folder, "diagnostics.db");
		const inode = statSync(path).ino;
		const blocker = await connect(path);
		await blocker.exec("BEGIN");
		await blocker.all("SELECT count(*) FROM event");
		try {
			expect(await diagnostics.clear()).toBe(false);
			expect(diagnostics.state()).toBe("unavailable");
			expect(statSync(path).ino).toBe(inode);
		} finally {
			await blocker.exec("COMMIT");
			await blocker.close();
		}
		await diagnostics.close();
	});
});

describe("sentinels on the raw database bytes", () => {
	const key = "sk-live-KEYMARKER0123456789abcdef";
	const prompt = "Nora Vale PROMPTMARKER in the old harbor at dusk";
	const hosted = "https://files.hosted.test/u/HOSTPATHMARKER/upload-object.png?sig=SIGMARKER123456";
	const markers = [
		"KEYMARKER",
		"PROMPTMARKER",
		"HOSTPATHMARKER",
		"SIGMARKER",
		"files.hosted.test",
		"FILEMARKER",
		"EMAILMARKER",
		"ABSMARKER",
		"NULKEYMARKER",
		"NULBEARERMARKER",
		"NULEMAILMARKER",
		"CLAIRMARK",
	];
	// A non-ASCII file name, as written and as a provider quotes it with JSON escapes.
	const accented = "ÉCLAIRMARKÉ.png";
	const escapedName = [...accented]
		.map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
		.join("");
	const planted = [
		key,
		prompt,
		hosted,
		"FILEMARKER.png",
		"EMAILMARKER@example.test",
		"/home/me/ABSMARKER/x",
		directory,
		// A control character or an encoded NUL never splits a match.
		`${hosted.slice(0, 30)}\n${hosted.slice(30)}`,
		"sk-%00NULKEYMARKER12345678",
		"Bea%00rer NULBEARERMARKERxxxx",
		"NULEMAILMARKER@ex%00ample.test",
		accented,
		"\\u00c9CLAIRMARK\\u00c9.png",
		escapedName,
	];
	// The name's UTF-8 bytes and its fully escaped spelling, as the raw bytes would hold them.
	const rawForms = [Buffer.from(accented).toString("latin1"), escapedName.replaceAll("\\", "")];
	const leaked = (bytes: string) => {
		const bare = bytes.replaceAll("\\", "");
		return [
			...markers.filter((marker) => bytes.includes(marker)),
			...rawForms.filter((form) => bare.includes(form)),
		];
	};

	test("no marker reaches diagnostics.db or its WAL after a flush and after Clear, or the console", async () => {
		const diagnostics = await start();
		const sensitive = {
			credential: key,
			texts: [prompt],
			urls: [hosted],
			filenames: ["FILEMARKER.png", accented],
		};
		for (const value of planted) {
			diagnostics.record(
				failed({
					sensitive,
					model: value,
					operation: value,
					ids: { job: value, request: value, providerTask: value },
					http: { method: value, endpoint: poyoUpload, status: 400, ms: 1 },
					detail: { position: 1, files: 1, reason: value, [value]: value },
					response: {
						headers: { "x-request-id": value, "cf-ray": value },
						body: JSON.stringify({
							code: value,
							msg: `failed ${value}`,
							message: value,
							detail: [{ loc: [value], msg: value, type: value }],
							error: { type: value, code: value, message: `${value}.` },
						}),
					},
				}),
			);
			diagnostics.record({ type: "upload.waiting", sensitive, detail: { wait: value } });
		}
		for (let i = 0; i < 4; i++) await diagnostics.flush();
		const flushed = raw();
		expect(flushed).toContain("upload.failed");
		expect(leaked(flushed)).toEqual([]);
		expect(flushed).not.toContain(directory);
		await diagnostics.clear();
		await diagnostics.flush();
		expect(leaked(raw())).toEqual([]);
		await diagnostics.close();
		expect(leaked(lines.join("\n"))).toEqual([]);
	});

	test("a key encoded past the decoding budget never reaches diagnostics.db", async () => {
		const diagnostics = await start();
		// Letters only, so only the known-value pass can catch it.
		const credential = "plainlettersecretvalue";
		const once = encodeURIComponent("plainletter%7%0A3ecretvalue");
		for (const value of [once, encodeURIComponent(once)])
			diagnostics.record(
				failed({
					sensitive: { credential },
					http: { method: "POST", endpoint: poyoUpload, status: 400, ms: 1 },
					response: {
						body: JSON.stringify({ msg: `failed ${value}`, error: { message: value } }),
					},
				}),
			);
		for (let i = 0; i < 4; i++) await diagnostics.flush();
		const flushed = raw();
		expect(flushed).toContain("upload.failed");
		for (const marker of ["plainletter", "ecretvalue"]) expect(flushed).not.toContain(marker);
		await diagnostics.close();
	});

	test("no marker after an astral character reaches diagnostics.db or its WAL", async () => {
		const diagnostics = await start();
		const sensitive = {
			credential: key,
			texts: [prompt, "Ilse NAMEMARKER"],
			urls: [hosted],
		};
		const secrets = [
			key,
			"sk-TOKMARKER0123456789AB",
			"EMAILMARKER@example.test",
			"files.hosted.test",
			hosted,
			"sig=SIGMARKER123456",
			prompt,
			"Ilse NAMEMARKER",
			"sk-%00NULKEYMARKER12345678",
		];
		const astral = ["KEYMARKER", "TOKMARKER", "EMAILMARKER", "files.hosted.test", "HOSTPATHMARKER"];
		astral.push("SIGMARKER", "PROMPTMARKER", "NAMEMARKER", "NULKEYMARKER");
		let recorded = 0;
		for (const prefix of ["😀", "𠮷", "😀".repeat(8)])
			for (const secret of secrets)
				for (const text of [
					`${prefix} ${secret}`,
					`${prefix} ${secret} ok`,
					`${prefix} failed: ${encodeURIComponent(secret)}`,
					encodeURIComponent(`${prefix} ${secret}`),
				]) {
					diagnostics.record(
						failed({
							sensitive,
							response: {
								body: JSON.stringify({ msg: text, message: text, error: { message: text } }),
							},
						}),
					);
					// A flush writes at most one insert batch.
					if (++recorded % 32 === 0) await diagnostics.flush();
				}
		for (let i = 0; i < 4; i++) await diagnostics.flush();
		expect((await types(diagnostics)).filter((type) => type === "upload.failed")).toHaveLength(
			recorded,
		);
		const flushed = raw();
		expect(astral.filter((marker) => flushed.includes(marker))).toEqual([]);
		await diagnostics.close();
	});
});
