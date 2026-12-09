import { afterEach, beforeEach, expect, type Mock, mock, spyOn, test } from "bun:test";
import type { EventEmitter } from "node:events";
import { exists, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import * as diagnosticStore from "../../db/diagnostic-store";
import { files as diagnosticFiles } from "../../db/diagnostic-store";
import * as fileAttempts from "../../db/file-attempt";
import * as runtimeInstallation from "../../db/runtime-installation";
import { UnsupportedPlatformError } from "../../platform";
import { consoleLines } from "../diagnostics/recorder";
import * as tracking from "../jobs/tracking";
import { initializeOwner } from "./runtime";

const keys = ["SILUET_DATA_DIR", "SILUET_SERVER_PORT", "SILUET_SERVER_ORIGIN"] as const;
const saved = keys.map((key) => process.env[key]);
let directory: string;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	process.env.SILUET_DATA_DIR = directory;
	spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
	for (const [index, key] of keys.entries()) {
		if (saved[index] === undefined) delete process.env[key];
		else process.env[key] = saved[index];
	}
	mock.restore();
	await rm(directory, { recursive: true, force: true });
});

test("a dev reload closes the previous runtime before opening the installation again", async () => {
	const first = await initializeOwner(true);
	// Vite re-evaluates hooks.server.ts and its imports in the same process.
	const reloaded: typeof import("./runtime") = await import(
		`./runtime.ts?reload=${crypto.randomUUID()}`
	);
	const second = await reloaded.initializeOwner(true);
	try {
		await expect(first.hasOwner()).rejects.toThrow();
		expect(await second.hasOwner()).toBe(false);
	} finally {
		await second.close();
	}
	const third = await initializeOwner(true);
	await third.close();
});

test("file recovery runs before job recovery, and close stops work before storage closes", async () => {
	const order: string[] = [];
	const record =
		<T extends (...args: never[]) => unknown>(name: string, run: T) =>
		(...args: Parameters<T>) => {
			order.push(name);
			return run(...args) as ReturnType<T>;
		};
	const files = fileAttempts.fileAttemptStore;
	spyOn(fileAttempts, "fileAttemptStore").mockImplementation((...args) => {
		const store = files(...args);
		return { ...store, recover: record("files.recover", store.recover) };
	});
	const jobs = tracking.createJobTracking;
	spyOn(tracking, "createJobTracking").mockImplementation((...args) => {
		const created = jobs(...args);
		return {
			...created,
			resume: record("jobs.resume", created.resume),
			close: record("jobs.close", created.close),
		};
	});
	const open = runtimeInstallation.openRuntimeInstallation;
	spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementationOnce(async (...args) => {
		const installation = await open(...args);
		return Object.assign(installation, {
			close: record("installation.close", installation.close),
		});
	});
	const runtime = await initializeOwner(true);
	expect(order).toEqual(["files.recover", "jobs.resume"]);
	order.length = 0;
	for (const [name, part] of [
		["files.close", runtime.files],
		["stages.close", runtime.stages],
		["autoSave.close", runtime.autoSave],
		["diagnostics.close", runtime.diagnostics],
	] as const) {
		const close = part.close.bind(part);
		spyOn(part, "close").mockImplementation(record(name, close));
	}
	await runtime.close();
	// File Queue stops admitting first; claimed file and job dispatches then drain together.
	expect(order).toEqual([
		"files.close",
		"jobs.close",
		"stages.close",
		"autoSave.close",
		"installation.close",
		// Last, so the events of the closes before it still flush.
		"diagnostics.close",
	]);
});

test("a started studio still refuses a second runtime in the same process", async () => {
	process.env.SILUET_SERVER_PORT = "5999";
	process.env.SILUET_SERVER_ORIGIN = "http://127.0.0.1:5999";
	const lifecycle: EventEmitter = process;
	const ready = () => {};
	lifecycle.on("siluet:ready", ready);
	try {
		const first = await initializeOwner(false);
		try {
			await expect(initializeOwner(false)).rejects.toThrow("Studio installation is in use.");
			expect(await first.hasOwner()).toBe(false);
		} finally {
			await first.close();
		}
	} finally {
		lifecycle.off("siluet:ready", ready);
		lifecycle.removeAllListeners("siluet:stopping");
		lifecycle.removeAllListeners("sveltekit:shutdown");
	}
});

test("a failed dev start leaves the next dev reload free to open", async () => {
	(console.info as Mock<typeof console.info>).mockImplementationOnce(() => {
		throw new Error("announce failed");
	});
	await expect(initializeOwner(true)).rejects.toThrow("announce failed");
	const next = await initializeOwner(true);
	expect(await next.hasOwner()).toBe(false);
	await next.close();
});

test("overlapping dev reloads close and open the runtime one at a time", async () => {
	const first = await initializeOwner(true);
	const [second, third] = await Promise.all([initializeOwner(true), initializeOwner(true)]);
	try {
		await expect(first.hasOwner()).rejects.toThrow();
		await expect(second.hasOwner()).rejects.toThrow();
		expect(await third.hasOwner()).toBe(false);
	} finally {
		await third.close();
	}
});

test("a dev reload still opens after the previous runtime failed to close", async () => {
	const error = spyOn(console, "error").mockImplementation(() => {});
	const open = runtimeInstallation.openRuntimeInstallation;
	spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementationOnce(async (...args) => {
		const installation = await open(...args);
		const close = installation.close;
		// Storage closes, then the close reports a failure.
		Object.assign(installation, {
			close: async () => {
				await close();
				throw new Error("close failed");
			},
		});
		return installation;
	});
	const first = await initializeOwner(true);
	// The reload's close of `first` rejects; it still opens, and so does the next.
	const second = await initializeOwner(true);
	await expect(first.close()).rejects.toThrow("close failed");
	expect(error.mock.calls).toEqual([["Unable to close the previous studio runtime."]]);
	const third = await initializeOwner(true);
	try {
		await expect(second.hasOwner()).rejects.toThrow();
		expect(await third.hasOwner()).toBe(false);
		expect(error.mock.calls).toHaveLength(1);
		// The failed close flushed its event before diagnostics closed.
		expect(await types(third)).toContain("app.runtime.close-failed");
	} finally {
		await third.close();
	}
});

/** The event types in the store, oldest first. */
async function types(runtime: Awaited<ReturnType<typeof initializeOwner>>) {
	// Startup never waits for diagnostics to open.
	await runtime.diagnostics.ready;
	await runtime.diagnostics.flush();
	return (await runtime.diagnostics.page()).map((event) => event.type).reverse();
}

test("the claim token stays on the console and never reaches the diagnostics files", async () => {
	const info = console.info as Mock<typeof console.info>;
	const runtime = await initializeOwner(true);
	await runtime.close();
	const [setup, claim] = info.mock.calls;
	expect(setup).toEqual(["Setup URL:", "http://127.0.0.1:5173/setup"]);
	expect(claim).toEqual(["Claim token:", expect.any(String)]);
	const token = String(claim[1]);
	expect(token.length).toBeGreaterThanOrEqual(16);
	let bytes = "";
	for (const name of diagnosticFiles)
		bytes += await readFile(join(directory, "diagnostics", name), "latin1").catch(() => "");
	expect(bytes).toContain("app.setup.announced");
	for (const form of [token, encodeURIComponent(token), token.slice(0, 16), token.slice(-16)])
		expect(bytes).not.toContain(form);
});

test("a storage check that fails while waiting for setup keeps its line and records an event", async () => {
	process.env.SILUET_SERVER_PORT = "5999";
	process.env.SILUET_SERVER_ORIGIN = "http://127.0.0.1:5999";
	const error = spyOn(console, "error").mockImplementation(() => {});
	const lifecycle: EventEmitter = process;
	let ready: () => void = () => {};
	const listen = (announce: () => void) => {
		ready = announce;
	};
	lifecycle.on("siluet:ready", listen);
	let failing = false;
	const open = runtimeInstallation.openRuntimeInstallation;
	spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementationOnce(async (...args) => {
		const installation = await open(...args);
		const hasOwner = installation.hasOwner;
		return Object.assign(installation, {
			hasOwner: () => (failing ? Promise.reject(new Error("storage")) : hasOwner()),
		});
	});
	try {
		const runtime = await initializeOwner(false);
		try {
			failing = true;
			ready();
			await Bun.sleep(0);
			expect(error.mock.calls).toEqual([["Unable to verify studio storage."]]);
			failing = false;
			expect(await types(runtime)).toContain("app.storage.check-failed");
		} finally {
			await runtime.close();
		}
	} finally {
		lifecycle.off("siluet:ready", listen);
		lifecycle.removeAllListeners("siluet:stopping");
		lifecycle.removeAllListeners("sveltekit:shutdown");
	}
});

test("startup completes while diagnostics are still opening", async () => {
	const gate = Promise.withResolvers<void>();
	const open = diagnosticStore.openDiagnosticStore;
	spyOn(diagnosticStore, "openDiagnosticStore").mockImplementationOnce(async (...args) => {
		await gate.promise;
		return open(...args);
	});
	const runtime = await initializeOwner(true);
	try {
		expect(await runtime.hasOwner()).toBe(false);
		// The setup event waits in the queue until the store is ready.
		gate.resolve();
		expect(await types(runtime)).toContain("app.setup.announced");
	} finally {
		gate.resolve();
		await runtime.close();
	}
});

test("a failed diagnostics open leaves the studio running and diagnostics unavailable", async () => {
	const error = spyOn(console, "error").mockImplementation(() => {});
	spyOn(diagnosticStore, "openDiagnosticStore").mockRejectedValueOnce(new Error("disk"));
	const runtime = await initializeOwner(true);
	try {
		await runtime.diagnostics.ready;
		expect(runtime.diagnostics.state()).toBe("unavailable");
		expect(error.mock.calls).toEqual([[consoleLines.unavailable]]);
		expect(await runtime.hasOwner()).toBe(false);
	} finally {
		await runtime.close();
	}
});

test("initializeOwner refuses a foreign platform before creating data", async () => {
	const data = join(directory, "siluet");
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	if (!platform) throw new Error("Expected process.platform.");
	process.env.SILUET_DATA_DIR = data;
	Object.defineProperty(process, "platform", { ...platform, value: "freebsd" });
	try {
		await expect(initializeOwner(false)).rejects.toThrow(UnsupportedPlatformError);
		expect(await exists(data)).toBe(false);
	} finally {
		Object.defineProperty(process, "platform", platform);
	}
});

test("startup settles an earlier runtime's file attempts by phase before ordinary recovery", async () => {
	const { openInstallation } = await import("../../db/installation");
	const { sql } = await import("drizzle-orm");
	const seeded = await openInstallation(directory);
	try {
		await seeded.use(async (db) => {
			const insert = (id: string, phase: string | null) =>
				db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase)
					VALUES(${id},${id},'toapis',0,'{}','submitting','doubao-seedream-5-5',1,120001,${phase && "earlier"},${phase})`);
			await insert("claimed", "claimed");
			await insert("uploading", "uploading");
			await insert("uploaded", "uploaded");
			await insert("url", null);
		});
	} finally {
		await seeded.close();
	}
	const runtime = await initializeOwner(true);
	try {
		await runtime.checkAccess().catch(() => {});
		const jobs = Object.fromEntries(
			(await runtime.jobs.list()).map((job) => [job.id, [job.state, job.filePhase]]),
		);
		expect(jobs).toEqual({
			claimed: ["rejected", "unsent"],
			uploading: ["unknown", "upload-unknown"],
			uploaded: ["rejected", "stored"],
			url: ["unknown", undefined],
		});
	} finally {
		await runtime.close();
	}
});
