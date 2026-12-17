import { afterEach, beforeEach, expect, type Mock, mock, spyOn, test } from "bun:test";
import type { EventEmitter } from "node:events";
import { exists, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import * as diagnosticStore from "../../db/diagnostic-store";
import { files as diagnosticFiles } from "../../db/diagnostic-store";
import { claimDraftMember, releaseDraftMember, stopDraftMember } from "../../db/draft-batch";
import * as fileAttempts from "../../db/file-attempt";
import { openInstallation } from "../../db/installation";
import * as promptStorage from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import * as runtimeInstallation from "../../db/runtime-installation";
import { UnsupportedPlatformError } from "../../platform";
import { readLog } from "../diagnostics/log";
import { consoleLines } from "../diagnostics/recorder";
import { pendingTaskChecks, protectSubmission } from "../jobs/live-submissions";
import * as expiry from "../jobs/result-expiry";
import * as tracking from "../jobs/tracking";
import * as promptClaims from "../prompts/claims";
import * as promptStores from "../prompts/store";
import { parseQueueRequest } from "../queue/request";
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

test("Image and Video observe one authenticated composer revision until close or restart", async () => {
	const runtime = await initializeOwner(true);
	const editor = { session: "s", composer: crypto.randomUUID(), revision: 1, attachments: [] };
	const scope = { ...editor, owner: "owner", revision: 3 };
	try {
		expect(await runtime.queue.observe("owner", editor)).toBeNull();
		expect(await runtime.updateComposer(scope, false)).toBe("ok");
		expect(await runtime.videoQueue.observe("owner", editor)).toBe("stale");
		expect(await runtime.updateComposer({ ...scope, revision: 2 }, true)).toBe("changed");
		expect(await runtime.queue.observe("owner", editor)).toBe("stale");
		expect(await runtime.videoQueue.observe("owner", { ...editor, session: "other" })).toBeNull();
		expect(await runtime.updateComposer(scope, true)).toBe("ok");
		expect(await runtime.queue.observe("owner", editor)).toBeNull();
	} finally {
		await runtime.close();
	}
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
	const createStore = promptStores.createPromptStore;
	spyOn(promptStores, "createPromptStore").mockImplementation((...args) => {
		const store = createStore(...args);
		return {
			...store,
			startup: record("prompts.startup", store.startup),
			close: record("prompts.close", store.close),
		};
	});
	const createAdmission = promptClaims.createClaimAdmission;
	spyOn(promptClaims, "createClaimAdmission").mockImplementation(() => {
		const admission = createAdmission();
		return { ...admission, close: record("claims.close", admission.close) };
	});
	const runtime = await initializeOwner(true);
	// The prompt store finishes an interrupted deletion before anything recovers or serves.
	expect(order).toEqual(["prompts.startup", "files.recover", "jobs.resume"]);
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
		// Every seam stops admitting, and each admitted claim queues its save or skips it.
		"claims.close",
		"files.close",
		"jobs.close",
		"stages.close",
		"autoSave.close",
		// Queued saves write, then the prompt connection closes before studio.db.
		"prompts.close",
		"installation.close",
		// Last, so the events of the closes before it still flush.
		"diagnostics.close",
	]);
});

test("restart logs each reserved copy once for its original reserver and all waiters", async () => {
	const db = await openInstallation(directory);
	const reserver = crypto.randomUUID();
	const authorizer = crypto.randomUUID();
	const waiter = crypto.randomUUID();
	const owner = "private-runtime";
	const batch = "private-batch";
	try {
		await db.use((c) =>
			c.transaction(
				async (tx) => {
					for (const job of [reserver, authorizer, waiter]) {
						await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,
							created_at,file_phase,file_owner,file_references)
							VALUES (${job},${`private-${job}`},'toapis',1,'{}','submitting','doubao-seedream-5-5',
							'edit',10,'waiting',${owner},4)`);
						const transfer = job === waiter ? null : "first";
						await claimDraftMember(
							tx,
							owner,
							job,
							batch,
							[
								{ position: 2, file: 2, copy: 1, transfer },
								{ position: 3, file: 3, copy: 1, transfer },
								{ position: 4, file: 2, copy: 1, transfer },
							],
							() => 10,
						);
					}
					expect(await stopDraftMember(tx, owner, reserver, "cancelled", 11)).toBeTrue();
					expect(await releaseDraftMember(tx, owner, reserver)).toBeTrue();
				},
				{ behavior: "immediate" },
			),
		);
	} finally {
		await db.close();
	}

	for (let boot = 0; boot < 2; boot++) {
		const runtime = await initializeOwner(true);
		try {
			const { diagnostics } = runtime;
			await diagnostics.ready;
			await diagnostics.flush();
			const uploads = (await diagnostics.page()).filter((e) => e.category === "upload");
			expect(uploads.map((e) => e.detail.position).sort()).toEqual([2, 3]);
			for (const event of uploads) {
				expect(event).toMatchObject({
					type: "upload.failed",
					provider: "toapis",
					model: "doubao-seedream-5-5",
					operation: "edit",
					ids: { job: reserver, request: null, providerRequest: null, providerTask: null },
					attempt: null,
					http: null,
					detail: { copy: 1, reason: "cancelled", outcome: "unsent", sent: false, retriesUsed: 0 },
				});
			}
			for (const job of [reserver, authorizer, waiter]) {
				const log = await readLog(diagnostics, new URLSearchParams({ job, report: "latest" }));
				expect(log.events).toEqual(uploads);
				expect(log.reportIds).toEqual({});
				expect(log.report).toBe("no-problem");
				expect(JSON.stringify(log)).not.toContain("private-");
			}
		} finally {
			await runtime.close();
		}
	}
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

test("a non-file Queue request paused before admission observes the production stop signal", async () => {
	process.env.SILUET_SERVER_PORT = "5999";
	process.env.SILUET_SERVER_ORIGIN = "http://127.0.0.1:5999";
	const lifecycle: EventEmitter = process;
	const ready = () => {};
	lifecycle.on("siluet:ready", ready);
	const paused = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let armed = false;
	const open = runtimeInstallation.openRuntimeInstallation;
	spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementationOnce(async (...args) => {
		const db = await open(...args);
		await providerStore(db).save("poyo", "fixture-poyo", Date.now(), true, 0);
		const use = db.use;
		return Object.assign(db, {
			use: (async (work) => {
				if (armed) {
					armed = false;
					paused.resolve();
					await release.promise;
				}
				return use(work);
			}) as typeof use,
		});
	});
	const track = tracking.createJobTracking;
	const dispatch = mock(async () => {});
	spyOn(tracking, "createJobTracking").mockImplementation((...args) => ({
		...track(...args),
		dispatch,
	}));
	const runtime = await initializeOwner(false);
	try {
		const input = parseQueueRequest({
			draft: { ...createSeedreamDraft("poyo", "generate"), prompt: "fixture" },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		if (!input) throw new Error("Invalid fixture.");
		const review = await runtime.queue.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review");
		armed = true;
		const submitted = runtime.queue.submit("owner", {
			...input,
			token: review.token,
			acceptUnknown: true,
		});
		await paused.promise;
		lifecycle.emit("siluet:stopping");
		release.resolve();
		expect(await submitted).toEqual({ error: "closing" });
		expect(dispatch).not.toHaveBeenCalled();
	} finally {
		release.resolve();
		await runtime.close();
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

test("a failed start closes the prompt store before studio.db", async () => {
	const order: string[] = [];
	const open = runtimeInstallation.openRuntimeInstallation;
	spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementationOnce(async (...args) => {
		const installation = await open(...args);
		const close = installation.close;
		return Object.assign(installation, {
			close: () => {
				order.push("installation.close");
				return close();
			},
		});
	});
	const createStore = promptStores.createPromptStore;
	spyOn(promptStores, "createPromptStore").mockImplementationOnce((...args) => {
		const store = createStore(...args);
		return {
			...store,
			close: () => {
				order.push("prompts.close");
				return store.close();
			},
		};
	});
	(console.info as Mock<typeof console.info>).mockImplementationOnce(() => {
		throw new Error("announce failed");
	});
	await expect(initializeOwner(true)).rejects.toThrow("announce failed");
	expect(order).toEqual(["prompts.close", "installation.close"]);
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

test("shutdown persists a pending task hold even if result link cleanup fails", async () => {
	process.env.SILUET_SERVER_PORT = "5999";
	process.env.SILUET_SERVER_ORIGIN = "http://127.0.0.1:5999";
	const lifecycle: EventEmitter = process;
	lifecycle.once("siluet:ready", () => {});
	const create = expiry.createResultExpiry;
	spyOn(expiry, "createResultExpiry").mockImplementationOnce((installation, ...args) => {
		const service = create(installation, ...args);
		return {
			...service,
			async close() {
				await service.close();
				throw new Error("result link cleanup failed");
			},
		};
	});
	const runtime = await initializeOwner(false);
	const second = await openInstallation(directory);
	try {
		await second.use(async (db) => {
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,dispatch_started_at)
				VALUES ('kling','binding','toapis',1,'{}','submitting','kling-v3',1,1)`);
			await db.run(sql`CREATE TRIGGER refused BEFORE UPDATE OF pause_reason ON image_job
				WHEN NEW.pause_reason='private-task-id' BEGIN SELECT RAISE(FAIL,'refused'); END`);
		});
		using check = protectSubmission(second.id, "kling");
		check.withhold();
		const connected = Object.getOwnPropertyDescriptor(process, "connected");
		if (!connected) throw Error("No IPC status");
		const warned = Promise.withResolvers<void>();
		const warning = spyOn(console, "error").mockImplementation(() => warned.resolve());
		Object.defineProperty(process, "connected", { value: true, configurable: true });
		try {
			const closing = runtime.close();
			await Promise.race([warned.promise, closing]);
			expect(warning).toHaveBeenCalledTimes(1);
			await second.use((db) => db.run(sql`DROP TRIGGER refused`));
			await expect(closing).rejects.toThrow("result link cleanup failed");
		} finally {
			Object.defineProperty(process, "connected", connected);
		}
	} finally {
		await second.close();
		lifecycle.removeAllListeners("siluet:stopping");
		lifecycle.removeAllListeners("sveltekit:shutdown");
	}
	expect(pendingTaskChecks(runtime.installationId)).toEqual([]);
	const reopened = await openInstallation(directory);
	try {
		expect(
			await reopened.use((db) =>
				db.get(sql`SELECT state,task_id,pause_reason FROM image_job WHERE id='kling'`),
			),
		).toEqual({
			state: "unknown",
			task_id: null,
			pause_reason: "private-task-id",
		});
	} finally {
		await reopened.close();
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

for (const storing of [true, false])
	test(`a dev reload drains a non-file claim paused between its commit and its save (storing ${storing ? "on" : "off"})`, async () => {
		const marker = `sentinel-reload-${storing ? "on" : "off"}`;
		let installation: Awaited<ReturnType<typeof runtimeInstallation.openRuntimeInstallation>>;
		const committed = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let armed = false;
		let claimRead = false;
		const read = promptStorage.readPromptStorageIn;
		spyOn(promptStorage, "readPromptStorageIn").mockImplementation((tx) => {
			if (armed) claimRead = true;
			return read(tx);
		});
		const open = runtimeInstallation.openRuntimeInstallation;
		spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementationOnce(
			async (...args) => {
				installation = await open(...args);
				const use = installation.use;
				return Object.assign(installation, {
					use: (async (work) => {
						const result = await use(work);
						// Hold the claim's answer after its commit, before the seam queues its save.
						if (armed && claimRead) {
							armed = false;
							committed.resolve();
							await release.promise;
						}
						return result;
					}) as typeof use,
				});
			},
		);
		const jobs = tracking.createJobTracking;
		const sent: string[] = [];
		spyOn(tracking, "createJobTracking").mockImplementation((...args) => {
			const created = jobs(...args);
			// No provider call: the claim's dispatch only notes the key it would send with.
			return {
				...created,
				dispatch: async (_id: string, _provider: string, key: string) => {
					sent.push(key);
				},
			} as typeof created;
		});
		const runtime = await initializeOwner(true);
		// @ts-expect-error assigned by the spy above
		const opened: typeof installation = installation;
		await providerStore(opened).save("poyo", "fixture-poyo", Date.now(), true, 0);
		if (!storing)
			expect(
				await runtime.prompts.privacy.set({ enabled: false, expectedRevision: 0, confirm: true }),
			).toMatchObject({ status: 200 });
		const input = parseQueueRequest({
			draft: { ...createSeedreamDraft("poyo", "generate"), prompt: marker },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		if (!input) throw new Error("Invalid fixture.");
		const review = await runtime.queue.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review");
		armed = true;
		const submitted = runtime.queue.submit("owner", {
			...input,
			token: review.token,
			acceptUnknown: true,
		});
		await committed.promise;
		let reloaded = false;
		const next = initializeOwner(true).then((value) => {
			reloaded = true;
			return value;
		});
		await Bun.sleep(50);
		// Shutdown waits for the admitted claim.
		expect(reloaded).toBe(false);
		release.resolve();
		expect(await submitted).toHaveProperty("jobId");
		const second = await next;
		try {
			expect(sent).toEqual(["fixture-poyo"]);
			const folder = join(directory, "prompts");
			const { readdir } = await import("node:fs/promises");
			const names = await readdir(folder).catch(() => [] as string[]);
			const bytes = Buffer.concat(
				await Promise.all(names.map((name) => readFile(join(folder, name)))),
			);
			expect(bytes.includes(marker)).toBe(storing);
			if (!storing) expect(names).toEqual([]);
		} finally {
			await second.close();
		}
	});

test("startup clears expired Jobs history without keys even when owner recovery blocks tracking", async () => {
	const first = await openInstallation(directory);
	try {
		await first.use(async (db) => {
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
				VALUES ('job','binding','poyo',1,'{}','completed','model',1)`);
			await db.run(sql`INSERT INTO job_result_cutoff(job_id,covers_first,deadline,end_at)
				VALUES ('job',1,2,3)`);
			await db.run(sql`UPDATE owner_security SET recovery_required=1`);
		});
	} finally {
		await first.close();
	}

	const runtime = await initializeOwner(true);
	await runtime.close();
	const reopened = await openInstallation(directory);
	try {
		expect(await reopened.use((db) => db.all(sql`SELECT job_id FROM job_result_cutoff`))).toEqual(
			[],
		);
	} finally {
		await reopened.close();
	}
});
