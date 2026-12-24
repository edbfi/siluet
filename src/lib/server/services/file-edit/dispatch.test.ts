import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { claimFileSlots } from "../../db/file-attempt";
import { fileDispatchStore } from "../../db/file-dispatch";
import { imageJobStore } from "../../db/image-job-store";
import { openInstallation } from "../../db/installation";
import { submitCooldown } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { pinFilePost } from "../../providers/file-post";
import type { ReviewedImageRequest } from "../../providers/image-job";
import { sendFileVideo } from "../../providers/poyo/file-edit";
import { seedreamThrottled } from "../../providers/poyo/seedream-sets.fixture";
import type { RecordInput } from "../diagnostics/redaction";
import { summarizeJob } from "../jobs/summary";
import { poyoBinding } from "../queue/contracts/poyo-input";
import { reviewSigner } from "../queue/review-signature";
import { failSubmitHoldUntilReceipt } from "../queue/submit-hold.fixture";
import { fileDispatcher } from "./dispatch";
import { accepted, frameDispatch, openingFrame, receipt } from "./poyo-handoff.fixture";
import type { FileRequest } from "./request";
import { orderedBody, parsedRequest } from "./request.fixture";
import { heldBytes } from "./stages.fixture";
import { sendFileEdit } from "./submission";
import { uploadFile } from "./transfer";
import { createUploadProgress } from "./upload-progress";

async function claimedFile(
	db: Awaited<ReturnType<typeof openInstallation>>,
	provider: "poyo" | "toapis",
) {
	await providerStore(db).save(provider, "fixture", 0, true, 0);
	await db.use((c) =>
		c.transaction(async (tx) => {
			await tx.run(
				sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_dispatch_place) VALUES('file','binding',${provider},1,'{}','submitting',${provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5"},0,120000,'runtime','waiting',1)`,
			);
			await claimFileSlots(tx, "file", [1], 1);
		}),
	);
	await fileDispatchStore(db, "runtime").grant(
		"file",
		provider,
		() => 10,
		() => false,
	);
	return parsedRequest(
		orderedBody(
			{ ...createSeedreamDraft(provider, "edit"), prompt: "Draw the garden again" },
			[
				{
					draft: crypto.randomUUID(),
					handle: crypto.randomUUID(),
					size: 1,
					digest: "f".repeat(64),
					mime: "image/png",
					transform: "none",
					deadline: 100,
				},
			],
			{ acceptUnknown: true },
		),
	);
}

for (const outcome of [
	{ kind: "stored" },
	{ kind: "ready", url: "https://storage.example.org/reference" },
	{ kind: "unknown" },
	{ kind: "rejected", reason: "quota" },
] as const) {
	test(`Poyo wallet and edit boundary after ${outcome.kind} upload`, async () => {
		const dir = await createOwnerDirectory();
		let db = await openInstallation(dir);
		try {
			const live = await claimedFile(db, "poyo");
			let balances = 0,
				releases = 0,
				uploads = 0,
				edits = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				now: () => 10,
				async upload() {
					if (outcome.kind === "ready")
						await db.use((tx) =>
							tx.run(sql`UPDATE provider_gate SET submit_after=200 WHERE provider='poyo'`),
						);
					uploads++;
					return outcome;
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
				async balance() {
					balances++;
					return balances === 1 ? "10" : "8";
				},
			});
			const held = heldBytes(new Uint8Array(1), () => {
				releases++;
			});
			await dispatch("file", "fixture", live, held);
			await dispatch("file", "fixture", live, held);
			await db.close();
			db = await openInstallation(dir);
			const jobs = imageJobStore(db);
			const row = await jobs.get("file");
			if (!row) throw new Error("Missing file job after restart");
			if (outcome.kind === "ready") {
				const until = 200;
				expect(row.retry_at).toBe(until);
				expect(summarizeJob(row, true, until + 1).message).toBe(
					`Provider cooldown until ${new Date(until).toISOString()}. Review again before queuing.`,
				);
			}
			const unknown = outcome.kind === "unknown";
			// An uncertain upload closes its own wallet with no after-read; its window withholds
			// the next job's comparison instead.
			expect(await jobs.get("file")).toMatchObject({
				wallet_open: 0,
				wallet_before: "10",
				wallet_after: unknown ? null : "8",
				state: unknown ? "unknown" : "rejected",
			});
			if (outcome.kind === "ready") expect((await jobs.get("file"))?.file_phase).toBe("stored");
			expect([uploads, edits, releases, balances]).toEqual([1, 0, 2, unknown ? 1 : 2]);
			await db.use((tx) =>
				tx.run(
					sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline) VALUES('next','next','poyo',2,'{}','submitting','seedream-5.5',0,120000)`,
				),
			);
			await jobs.beginDispatch("next", "poyo", 20);
			expect((await jobs.get("next"))?.wallet_overlap).toBe(Number(unknown));
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});
}

for (const gate of ["window-full", "pre-upload-cooldown", "hold"] as const)
	test(`a ${gate} before a Poyo upload is a wait outside the send lock, not a stop`, async () => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedFile(db, "poyo");
			let time = 10;
			const slept: number[] = [];
			const until = gate === "window-full" ? 60_010 : gate === "hold" ? 90_000 : 200;
			if (gate === "window-full")
				await db.use((tx) =>
					tx.run(sql`WITH RECURSIVE starts(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM starts WHERE i<10)
					INSERT INTO poyo_upload_start SELECT 10 FROM starts`),
				);
			if (gate === "hold")
				await db.use((tx) =>
					tx.run(sql`UPDATE provider_gate SET upload_after=${until} WHERE provider='poyo'`),
				);
			const uploads: number[] = [];
			let edits = 0;
			const progress = createUploadProgress();
			const waits: unknown[] = [];
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => time,
				progress,
				record: (event) => {
					if (event.type === "upload.waiting") waits.push(event.detail?.wait);
				},
				sleep: async (ms) => {
					waits.push(progress.read("file")?.wait);
					slept.push(ms);
					time += ms;
				},
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				async upload() {
					uploads.push(time);
					return { kind: "ready", url: "https://storage.example.org/reference" };
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
				async balance() {
					if (gate === "pre-upload-cooldown")
						await db.use((tx) =>
							tx.run(sql`UPDATE provider_gate SET submit_after=${until} WHERE provider='poyo'`),
						);
					return "10";
				},
			});
			await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
			expect(slept).toEqual([until - 10]);
			expect(uploads).toEqual([until]);
			const kind = gate === "window-full" ? "window" : "hold";
			expect(waits).toEqual([kind, kind]);
			expect(edits).toBe(1);
			expect((await imageJobStore(db).get("file"))?.file_phase).toBe("edit-unknown");
			// Uploads never write submit_after.
			const gates = await db.use((tx) =>
				tx.get<{ submit_after: number }>(
					sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
				),
			);
			expect(gates?.submit_after).toBe(gate === "pre-upload-cooldown" ? until : 0);
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

test.each(["poyo", "toapis"] as const)(
	"%s expiry during edit pin keeps the uploaded copy and sends zero edits",
	async (provider) => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedFile(db, provider);
			let time = 10,
				edits = 0,
				uploads = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => time,
				pin: async (url) => {
					if (url === live.request.url) time = 20;
					return async () => {
						throw new Error("unexpected transport");
					};
				},
				balance: async () => "10",
				async upload() {
					uploads++;
					return { kind: "ready", url: "https://storage.example.org/reference", expiresAt: 20 };
				},
				async edit() {
					edits++;
					return { kind: "accepted", taskId: "unexpected" };
				},
			});
			await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
			expect([uploads, edits]).toEqual([1, 0]);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				state: "rejected",
				file_phase: "stored",
				task_id: null,
				wallet_open: 0,
			});
			expect(
				await db.use((tx) =>
					tx.get(sql`SELECT count(*) AS starts FROM provider_start WHERE kind='submit'`),
				),
			).toEqual({ starts: 0 });
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test.each(["before", "during"] as const)(
	"a Poyo key rotation %s the closing wallet read leaves the comparison unavailable",
	async (when) => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedFile(db, "poyo");
			const keys = providerStore(db);
			const rotate = () => keys.save("poyo", "replacement", 15, true, 1);
			const balanceKeys: string[] = [];
			let edits = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				now: () => 20,
				upload: async () => ({ kind: "ready", url: "https://storage.example.org/reference" }),
				async edit() {
					edits++;
					if (when === "before") await rotate();
					return { kind: "rejected", reason: "quota" };
				},
				async balance(key) {
					balanceKeys.push(key);
					if (balanceKeys.length === 1) return "10";
					if (when === "during") await rotate();
					return "8";
				},
			});
			await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
			expect(edits).toBe(1);
			expect(balanceKeys).toEqual(when === "before" ? ["fixture"] : ["fixture", "fixture"]);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				revision: 1,
				state: "rejected",
				file_phase: "edit-recorded",
				wallet_open: 0,
				wallet_before: "10",
				wallet_after: null,
				wallet_after_at: null,
			});
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test("a failed gate write preserves a throttled edit without repeating either POST", async () => {
	const dir = await createOwnerDirectory();
	const db = await openInstallation(dir);
	try {
		const live = await claimedFile(db, "poyo");
		await failSubmitHoldUntilReceipt(db);
		let uploads = 0;
		let edits = 0;
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			now: () => 10,
			balance: async () => "10",
			upload: async () => {
				uploads++;
				return receipt;
			},
			pin: async () => async () => {
				edits++;
				return seedreamThrottled();
			},
		});
		const run = () => dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
		await run();
		await run();
		expect(await imageJobStore(db).get("file")).toMatchObject({
			state: "unknown",
			file_phase: "edit-unknown",
			throttle: 1,
			retry_at: 15_010,
		});
		expect(await db.use((tx) => submitCooldown(tx, "poyo"))).toBe(15_010);
		expect([uploads, edits]).toEqual([1, 1]);
	} finally {
		await db.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("expiry after the file edit marker preserves the upload and reverses only the unsent generation start", async () => {
	const root = await createOwnerDirectory();
	const db = await openInstallation(root);
	try {
		const live = await claimedFile(db, "poyo");
		const expiresAt = 20;
		let time = 10,
			physical = 0;
		await db.use((tx) => tx.run(sql`INSERT INTO provider_start VALUES('poyo','submit',10)`));
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			now: () => time,
			balance: async () => "10",
			pin: async (endpoint, timeout) =>
				pinFilePost(
					endpoint,
					typeof timeout === "number" ? timeout : timeout.bounds.connectMs,
					async () => "93.184.216.34",
					async () => {
						physical++;
						return Response.json({ code: 200, data: { task_id: "unexpected" } });
					},
				),
			upload: async () => ({
				kind: "ready",
				url: "https://storage.example.org/reference",
				expiresAt,
			}),
			edit: (provider, key, request, read) => {
				time = expiresAt;
				return sendFileEdit(provider, key, request, read);
			},
		});
		await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
		expect(physical).toBe(0);
		expect(await imageJobStore(db).get("file")).toMatchObject({
			state: "rejected",
			file_phase: "stored",
			task_id: null,
			wallet_open: 0,
		});
		expect(
			await db.use((tx) => tx.get(sql`SELECT count(*) n FROM provider_start WHERE kind='submit'`)),
		).toEqual({ n: 1 });
		expect(await db.use((tx) => tx.get(sql`SELECT count(*) n FROM poyo_upload_start`))).toEqual({
			n: 1,
		});
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("a Poyo pin expiring before physical upload is undone, and the attempt pins afresh", async () => {
	const root = await createOwnerDirectory();
	const db = await openInstallation(root);
	try {
		const live = await claimedFile(db, "poyo");
		let monotonic = 0,
			physical = 0,
			pins = 0,
			edits = 0;
		await db.use((tx) => tx.run(sql`INSERT INTO poyo_upload_start VALUES(10)`));
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			now: () => 10,
			balance: async () => "10",
			pin: async (endpoint) => {
				pins++;
				return pinFilePost(
					endpoint,
					100,
					async () => "93.184.216.34",
					async (_target, init) => {
						physical++;
						await new Response(init.body).arrayBuffer();
						return Response.json({
							success: true,
							code: 200,
							data: {
								file_id: "f1",
								file_url: "https://storage.example.org/f1",
								file_size: 1,
								mime_type: "image/png",
							},
						});
					},
					() => monotonic,
				);
			},
			upload: async (provider, key, stage, bytes, read) => {
				// The first pin expires before the transport is handed the POST.
				if (pins === 1) monotonic = 100;
				return uploadFile(provider, key, stage, bytes, read);
			},
			edit: async () => {
				edits++;
				return { kind: "unknown" };
			},
		});
		await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
		// Two upload pins and the edit's.
		expect([pins, physical, edits]).toEqual([3, 1, 1]);
		// The expired attempt's marker and window start were undone; the fresh one counts once.
		expect(
			await db.use((tx) =>
				tx.all(sql`SELECT attempts,uncertain FROM file_slot WHERE job_id='file'`),
			),
		).toEqual([{ attempts: 1, uncertain: 0 }]);
		expect(await db.use((tx) => tx.get(sql`SELECT count(*) AS n FROM poyo_upload_start`))).toEqual({
			n: 2,
		});
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("a stop frees the buffer and the Poyo upload slot before its closing wallet read", async () => {
	const root = await createOwnerDirectory();
	const db = await openInstallation(root);
	try {
		const live = await claimedFile(db, "poyo");
		const events: string[] = [];
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			now: () => 10,
			pin: async () => async () => {
				throw new Error("unexpected transport");
			},
			balance: async () => {
				events.push("balance");
				return "10";
			},
			upload: async () => ({ kind: "rejected", reason: "quota" }),
			edit: async () => ({ kind: "unknown" }),
		});
		await dispatch(
			"file",
			"fixture",
			live,
			heldBytes(new Uint8Array(1), () => events.push("release")),
		);
		expect(events).toEqual(["balance", "release", "balance"]);
		expect(await imageJobStore(db).get("file")).toMatchObject({
			wallet_open: 0,
			wallet_after: "10",
		});
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});

test.each(["poyo", "toapis"] as const)(
	"%s shutdown during the last upload stops as interrupted before the edit pin",
	async (provider) => {
		const root = await createOwnerDirectory();
		const db = await openInstallation(root);
		try {
			const live = await claimedFile(db, provider);
			let closing = false,
				edits = 0;
			const pinned: string[] = [];
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				balance: async () => "10",
				pin: async (endpoint) => {
					pinned.push(endpoint);
					return async () => {
						throw new Error("unexpected transport");
					};
				},
				async upload() {
					// Shutdown begins once the last upload is in flight, after its handoff.
					await Promise.resolve();
					closing = true;
					return { kind: "ready", url: "https://storage.example.org/reference" };
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
			});
			await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)), () => closing);
			expect(pinned).toEqual([fileUploadRoutes[provider]]);
			expect(edits).toBe(0);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				state: "rejected",
				file_phase: "stored",
				file_stop: "interrupted",
			});
		} finally {
			await db.close();
			await rm(root, { recursive: true, force: true });
		}
	},
);

test("a shutdown that begins after the upload marker sends nothing and undoes the Poyo window entry", async () => {
	const root = await createOwnerDirectory();
	const db = await openInstallation(root);
	try {
		const live = await claimedFile(db, "poyo");
		let closing = false,
			physical = 0,
			edits = 0;
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			now: () => 10,
			balance: async () => "10",
			pin: async (endpoint) =>
				pinFilePost(
					endpoint,
					60_000,
					async () => "93.184.216.34",
					async () => {
						physical++;
						return Response.json({});
					},
				),
			// The marker has committed; shutdown begins as the transport is handed the body.
			upload: async (provider, key, stage, bytes, read) => {
				closing = true;
				return uploadFile(provider, key, stage, bytes, read);
			},
			edit: async () => {
				edits++;
				return { kind: "unknown" };
			},
		});
		await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)), () => closing);
		expect([physical, edits]).toEqual([0, 0]);
		expect(await imageJobStore(db).get("file")).toMatchObject({
			state: "rejected",
			file_phase: "unsent",
			file_stop: "interrupted",
			file_stop_slot: 1,
			wallet_open: 0,
		});
		expect(await slotOutcomes(db)).toEqual([{ position: 1, outcome: "unsent" }]);
		expect(await db.use((tx) => tx.all(sql`SELECT started FROM poyo_upload_start`))).toEqual([]);
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});

const middle = "https://images.example.com/middle.png";
/** A claimed file, URL, file job with slots 1 and 3, and a handle over each file's bytes. */
async function claimedOrdered(
	db: Awaited<ReturnType<typeof openInstallation>>,
	provider: "poyo" | "toapis",
) {
	await providerStore(db).save(provider, "fixture", 0, true, 0);
	await db.use((c) =>
		c.transaction(async (tx) => {
			await tx.run(
				sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_dispatch_place) VALUES('file','binding',${provider},1,'{}','submitting',${provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5"},0,120000,'runtime','waiting',1)`,
			);
			await claimFileSlots(tx, "file", [1, 3], 3);
		}),
	);
	await fileDispatchStore(db, "runtime").grant(
		"file",
		provider,
		() => 10,
		() => false,
	);
	const stage = (digest: string) => ({
		draft: crypto.randomUUID(),
		handle: crypto.randomUUID(),
		size: 2,
		digest: digest.repeat(64),
		mime: "image/png" as const,
		transform: "none" as const,
		deadline: 100,
	});
	return parsedRequest(
		orderedBody(
			{ ...createSeedreamDraft(provider, "edit"), prompt: "Blend them" },
			[stage("a"), middle, stage("b")],
			{ acceptUnknown: true },
		),
	);
}
const slotOutcomes = (db: Awaited<ReturnType<typeof openInstallation>>) =>
	db.use((c) =>
		c.all<{ position: number; outcome: string }>(
			sql`SELECT position,outcome FROM file_slot WHERE job_id='file' ORDER BY position`,
		),
	);
const files = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
const ordered = (next = async (index: number) => files[index]) => {
	let released = 0;
	return {
		held: { next, release: async () => void released++ },
		released: () => released,
	};
};

for (const provider of ["poyo", "toapis"] as const) {
	test(`${provider}: an unknown second file closes the wallet, withholds a later job in its window and sends no edit`, async () => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedOrdered(db, provider);
			const sent: number[][] = [];
			let edits = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				balance: async () => "10",
				async upload(_provider, _key, _stage, bytes) {
					if (!(bytes instanceof Uint8Array)) throw new Error("Expected a buffered image.");
					sent.push([...bytes]);
					return sent.length === 1
						? { kind: "ready", url: "https://storage.example.org/1" }
						: { kind: "unknown" };
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
			});
			const { held, released } = ordered();
			await dispatch("file", "fixture", live, held);
			expect(sent).toEqual([
				[1, 2],
				[3, 4],
			]);
			expect([edits, released()]).toEqual([0, 1]);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				state: "unknown",
				file_phase: "upload-unknown",
				wallet_open: 0,
				wallet_after: null,
			});
			expect(await slotOutcomes(db)).toEqual([
				{ position: 1, outcome: "stored" },
				{ position: 3, outcome: "unknown" },
			]);
			// A replacement key cannot attribute this account's movement to a later job.
			await providerStore(db).save(provider, "replacement", 20, true, 1);
			await db.use((tx) =>
				tx.run(
					sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline) VALUES('next','next',${provider},2,'{}','submitting','seedream-5.5',0,120000)`,
				),
			);
			await imageJobStore(db).beginDispatch("next", provider, 30);
			expect((await imageJobStore(db).get("next"))?.wallet_overlap).toBe(
				Number(provider === "poyo"),
			);
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	test(`${provider}: a receipt equal to the middle URL stops the last file and the edit`, async () => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedOrdered(db, provider);
			let uploads = 0,
				edits = 0;
			const events: RecordInput[] = [];
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				balance: async () => "10",
				record: (event) => events.push(event),
				async upload() {
					uploads++;
					return { kind: "ready", url: middle };
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
			});
			await dispatch("file", "fixture", live, ordered().held);
			expect([uploads, edits]).toEqual([1, 0]);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				state: "rejected",
				file_phase: "stored",
				file_stop: "duplicate",
				file_stop_slot: 1,
				file_other_slot: 2,
			});
			// Row 11: confirmed storage with a colliding URL settles unusable.
			expect(await slotOutcomes(db)).toEqual([
				{ position: 1, outcome: "unusable" },
				{ position: 3, outcome: "unsent" },
			]);
			expect(events.at(-1)).toMatchObject({
				type: "upload.failed",
				detail: { position: 1, outcome: "unusable", reason: "unusable" },
			});
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	test(`${provider}: a later stage that changed is never sent`, async () => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedOrdered(db, provider);
			const sent: number[][] = [];
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				balance: async () => "10",
				async upload(_provider, _key, _stage, bytes) {
					if (!(bytes instanceof Uint8Array)) throw new Error("Expected a buffered image.");
					sent.push([...bytes]);
					return { kind: "ready", url: "https://storage.example.org/1" };
				},
			});
			const { held, released } = ordered(async (index) => {
				if (index === 1) throw new Error("Staged file changed.");
				return files[index];
			});
			await dispatch("file", "fixture", live, held);
			expect(sent).toEqual([[1, 2]]);
			expect(released()).toBe(1);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				file_phase: "stored",
				file_stop: "stage-changed",
				file_stop_slot: 3,
			});
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	test(`${provider}: shutdown during the second upload sends no later file or edit`, async () => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			await providerStore(db).save(provider, "fixture", 0, true, 0);
			await db.use((c) =>
				c.transaction(async (tx) => {
					await tx.run(
						sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_dispatch_place) VALUES('file','binding',${provider},1,'{}','submitting','seedream-5.5',0,120000,'runtime','waiting',1)`,
					);
					await claimFileSlots(tx, "file", [1, 2, 3], 3);
				}),
			);
			await fileDispatchStore(db, "runtime").grant(
				"file",
				provider,
				() => 10,
				() => false,
			);
			const stage = (digest: string) => ({
				draft: crypto.randomUUID(),
				handle: crypto.randomUUID(),
				size: 2,
				digest: digest.repeat(64),
				mime: "image/png" as const,
				transform: "none" as const,
				deadline: 100,
			});
			const live = parsedRequest(
				orderedBody(
					{ ...createSeedreamDraft(provider, "edit"), prompt: "Blend them" },
					[stage("a"), stage("b"), stage("c")],
					{ acceptUnknown: true },
				),
			);
			let closing = false;
			let uploads = 0,
				edits = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				balance: async () => "10",
				async upload() {
					uploads++;
					// Shutdown begins once the second upload is in flight, after its handoff.
					await Promise.resolve();
					if (uploads === 2) closing = true;
					return { kind: "ready", url: `https://storage.example.org/${uploads}` };
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
			});
			await dispatch(
				"file",
				"fixture",
				live,
				{ next: async () => new Uint8Array(2), release: async () => {} },
				() => closing,
			);
			expect([uploads, edits]).toEqual([2, 0]);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				state: "rejected",
				file_phase: "stored",
				file_stop: "interrupted",
				file_stop_slot: 3,
			});
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	test(`${provider}: an expired hosted link stops the edit and names its slot`, async () => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedOrdered(db, provider);
			let time = 10,
				uploads = 0,
				edits = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => time,
				pin: async (endpoint) => {
					if (endpoint === live.request.url) time = 50;
					return async () => {
						throw new Error("unexpected transport");
					};
				},
				balance: async () => "10",
				async upload() {
					uploads++;
					return {
						kind: "ready",
						url: `https://storage.example.org/${uploads}`,
						...(uploads === 2 && { expiresAt: 40 }),
					};
				},
				async edit() {
					edits++;
					return { kind: "unknown" };
				},
			});
			await dispatch("file", "fixture", live, ordered().held);
			expect([uploads, edits]).toEqual([2, 0]);
			expect(await imageJobStore(db).get("file")).toMatchObject({
				file_phase: "stored",
				file_stop: "expired-link",
				file_stop_slot: 3,
			});
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	});
}

describe("a derived template dispatch", () => {
	const hostedUrl = (n: number) => `https://storage.example.org/reference-${n}`;
	async function claimedTwo(db: Awaited<ReturnType<typeof openInstallation>>) {
		await providerStore(db).save("poyo", "fixture", 0, true, 0);
		await db.use((c) =>
			c.transaction(async (tx) => {
				await tx.run(
					sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_dispatch_place) VALUES('file','binding','poyo',1,'{}','submitting','wan-2.7-image',0,120000,'runtime','waiting',1)`,
				);
				await claimFileSlots(tx, "file", [1, 3], 3);
			}),
		);
		await fileDispatchStore(db, "runtime").grant(
			"file",
			"poyo",
			() => 10,
			() => false,
		);
		const stage = () => ({
			draft: crypto.randomUUID(),
			handle: crypto.randomUUID(),
			size: 1,
			digest: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0"),
			mime: "image/png" as const,
			transform: "none" as const,
			deadline: 100,
		});
		return parsedRequest(
			orderedBody(
				{ ...createSeedreamDraft("poyo", "edit"), prompt: "Draw the garden again" },
				[stage(), "https://media.example.com/middle.png", stage()],
				{ acceptUnknown: true },
			),
		);
	}
	async function run(
		change: (live: FileRequest) => FileRequest,
		upload: (n: number) => { kind: "ready"; url: string } = (n) => ({
			kind: "ready",
			url: hostedUrl(n),
		}),
	) {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = change(await claimedTwo(db));
			const uploaded: number[] = [];
			const posted: unknown[] = [];
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				balance: async () => "10",
				async upload() {
					uploaded.push(uploaded.length + 1);
					return upload(uploaded.length);
				},
				async edit(_provider, _key, request) {
					posted.push(request);
					return { kind: "accepted", taskId: "task-1" };
				},
			});
			await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
			const job = await imageJobStore(db).get("file");
			return { uploaded, posted, job };
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	}
	const template = (urls: readonly string[]) =>
		({
			method: "POST",
			url: "https://api.poyo.ai/api/generate/submit",
			body: { model: "wan-2.7-image", input: { prompt: "Draw", image_urls: [...urls], n: 1 } },
		}) as unknown as ReviewedImageRequest;

	test("Seedream dispatch is unchanged: its own builder fills each slot", async () => {
		const { posted } = await run((live) => live);
		expect(posted).toHaveLength(1);
		expect(
			(posted[0] as { body: { input: { image_urls: string[] } } }).body.input.image_urls,
		).toEqual([hostedUrl(1), "https://media.example.com/middle.png", hostedUrl(2)]);
	});

	test("the request's own build uploads in order, then sends one POST with the filled body", async () => {
		const { uploaded, posted, job } = await run((live) => ({ ...live, build: template }));
		expect(uploaded).toEqual([1, 2]);
		expect(posted).toEqual([
			template([hostedUrl(1), "https://media.example.com/middle.png", hostedUrl(2)]),
		]);
		expect(job).toMatchObject({ task_id: "task-1" });
	});

	test("a receipt that fails the slot's item constraint halts with unusable and its slot", async () => {
		const strict = (_position: number, url: string) => url.endsWith("-1");
		const { uploaded, posted, job } = await run((live) => ({
			...live,
			build: template,
			accepts: strict,
		}));
		expect(uploaded).toEqual([1, 2]);
		expect(posted).toEqual([]);
		expect(job).toMatchObject({
			state: "rejected",
			file_stop: "unusable",
			file_stop_slot: 3,
			task_id: null,
		});
		expect(summarizeJob(job as NonNullable<typeof job>, true, 20).message).toBe(
			"The upload for reference 3 returned a link the edit cannot use.",
		);
	});

	test("a filled body that fails either schema sends nothing and names no slot", async () => {
		const { uploaded, posted, job } = await run((live) => ({ ...live, build: () => null }));
		expect(uploaded).toEqual([1, 2]);
		expect(posted).toEqual([]);
		expect(job).toMatchObject({ state: "rejected", file_stop: "unusable", file_stop_slot: null });
		expect(summarizeJob(job as NonNullable<typeof job>, true, 20).message).toBe(
			"The uploaded links do not fit this model's request, so the edit was not sent.",
		);
	});
});

test.each(["ready", "unknown"] as const)(
	"the progress map follows the upload in flight and clears when uploads end (%s)",
	async (kind) => {
		const dir = await createOwnerDirectory();
		const db = await openInstallation(dir);
		try {
			const live = await claimedFile(db, "toapis");
			const progress = createUploadProgress();
			const seen: unknown[] = [];
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => 10,
				progress,
				pin: async () => async () => {
					throw new Error("unexpected transport");
				},
				async upload(_provider, _key, _file, _bytes, _read, sink) {
					seen.push(progress.read("file"));
					sink?.onSent?.(1);
					sink?.onProduced?.();
					seen.push(progress.read("file"));
					return kind === "ready"
						? { kind, url: "https://storage.example.org/reference" }
						: { kind };
				},
				async edit() {
					// Uploads have ended: nothing of the file is in flight.
					seen.push(progress.read("file"));
					return { kind: "unknown" };
				},
			});
			await dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
			const fresh = { position: 1, total: 1, attempt: 1, wait: null, waitUntil: null };
			expect(seen).toEqual([
				{ ...fresh, sent: 0, confirming: false },
				{ ...fresh, sent: 1, confirming: true },
				...(kind === "ready" ? [undefined] : []),
			]);
			expect(progress.read("file")).toBeUndefined();
		} finally {
			await db.close();
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test("a filled ToAPIs request targeting the old host stops before the edit pin", async () => {
	const dir = await createOwnerDirectory();
	const db = await openInstallation(dir);
	try {
		const live = await claimedFile(db, "toapis");
		const pins: string[] = [];
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			now: () => 10,
			pin: async (url) => {
				pins.push(url);
				return async () => {
					throw new Error("unexpected transport");
				};
			},
			upload: async () => ({ kind: "ready", url: "https://storage.example.org/reference" }),
		});
		const build = (urls: readonly string[]) => {
			const wire = live.build(urls);
			if (wire) Object.assign(wire, { url: "https://toapis.com/v1/images/generations" });
			return wire;
		};
		await dispatch("file", "fixture", { ...live, build }, heldBytes(new Uint8Array(1)));
		expect(pins).toEqual(["https://api.toapis.com/v1/uploads/images"]);
		expect(await imageJobStore(db).get("file")).toMatchObject({
			file_stop: "unusable",
			state: "rejected",
		});
	} finally {
		await db.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("an image job cannot send an MP4 stage to the video endpoint", async () => {
	const db = await openInstallation(await createOwnerDirectory());
	try {
		const live = await claimedFile(db, "toapis");
		const stage = { ...live.files[0].stage, mime: "video/mp4", transform: "none" } as const;
		const pins: string[] = [];
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			pin: async (url) => {
				pins.push(url);
				throw new Error("Unexpected destination");
			},
		});
		await dispatch(
			"file",
			"fixture",
			{
				...live,
				slots: [{ kind: "file", stage }],
				files: [{ position: 1, stage }],
			},
			heldBytes(new Uint8Array(1)),
		);
		expect(pins).toEqual([]);
		expect(await imageJobStore(db).get("file")).toMatchObject({
			state: "rejected",
			file_stop: "unusable",
		});
	} finally {
		await db.close();
		await rm(db.directory, { recursive: true, force: true });
	}
});

test.each([
	["pixverse-v7", "unknown"],
	["pixverse-v7", "expire"],
	["pixverse-v7", "no signer"],
	["pixverse-v7", "failed write"],
	["h3-max", "unknown"],
	["h3-max", "expire"],
	["h3-max", "changed limit"],
] as const)(
	"Poyo standalone video handoff for %s with submission outcome %s",
	async (model, outcome) => {
		const db = await openInstallation(await createOwnerDirectory());
		try {
			const { files } = await claimedFile(db, "poyo");
			const { operation, contract } = openingFrame(model);
			const live = frameDispatch(files[0].stage, "garden", model);
			const limit = model === "h3-max" ? 15 : 60;
			await db.use(async (tx) => {
				await tx.run(
					sql`UPDATE image_job SET model=${model},operation=${operation},contract=${contract},binding=${accepted},video_terms='[]',save_seconds=${limit} WHERE id='file'`,
				);
				if (outcome === "no signer") await tx.run(sql`DELETE FROM image_review_key`);
				if (outcome === "failed write")
					await tx.run(
						sql`CREATE TRIGGER refused BEFORE UPDATE OF binding ON image_job BEGIN SELECT RAISE(IGNORE); END`,
					);
			});
			let time = 10;
			let posts = 0;
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => time,
				balance: async () => null,
				pin: async () => async () => {
					posts++;
					throw new Error("Lost response");
				},
				upload: async () => {
					if (outcome === "changed limit")
						await db.use((tx) => tx.run(sql`UPDATE image_job SET save_seconds=30 WHERE id='file'`));
					return receipt;
				},
				video: (...args) => {
					if (outcome === "expire") time = receipt.expiresAt;
					return sendFileVideo(...args);
				},
			});
			const run = () => dispatch("file", "fixture", live, heldBytes(new Uint8Array(1)));
			if (outcome === "failed write" || outcome === "changed limit")
				await expect(run()).rejects.toThrow();
			else await run();
			const row = await imageJobStore(db).get("file");
			expect(row?.contract).toBe(contract);
			if (outcome === "unknown") {
				await run();
				expect(row).toMatchObject({ state: "unknown", file_phase: "edit-unknown" });
				expect(row?.binding).toBe(
					poyoBinding(await reviewSigner(db), "file", contract, accepted, [receipt.url]),
				);
				expect(posts).toBe(1);
			} else {
				expect(row).toMatchObject({
					binding: accepted,
					file_phase:
						outcome === "expire" ? "stored" : outcome === "no signer" ? "unsent" : "uploaded",
				});
				expect(posts).toBe(0);
				expect(
					await db.use((tx) => tx.all(sql`SELECT * FROM provider_start WHERE kind='submit'`)),
				).toEqual([]);
			}
		} finally {
			await db.close();
			await rm(db.directory, { recursive: true, force: true });
		}
	},
);
