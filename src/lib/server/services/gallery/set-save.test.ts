// Automatic Save of an ordered set: member outcomes, retention between tries, expiry and the
// URL policy (multi-output image sets spec, "Member outcomes", "Expiry", "Between tries").
import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { readdir, rm } from "node:fs/promises";
import { basename } from "node:path";
import { sql } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { largeProfile, standardProfile } from "../../../shared/gallery/limits";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import type { InstallationTransaction, StudioDatabase } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { SetEntry } from "../../providers/image-job";
import type { SaveRead } from "../jobs/tracking";
import { imageJobContract } from "../queue/contract";
import { createAutoSave } from "./auto-save";
import { direct, downloadImage, type Transport } from "./download";
import { createGallery } from "./gallery";
import { memberName, memberPath } from "./image-set";
import { createSetSave } from "./set-save";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";
import { DamagedGalleryImage, UnsupportedGalleryImage, verifyImage } from "./verify-image";

/** Gallery paths sit under the installation's realpath (macOS adds /private), so compare names. */
function sameFile(path: unknown, expected: string) {
	return typeof path === "string" && basename(path) === basename(expected);
}

const start = 1_800_000_000_000;
const link = (name: string) => `https://cdn.example.net/${name}.png`;
let time: number;
let directory: string;
let install: RuntimeInstallation;
let pngs: Buffer<ArrayBuffer>[];
let damaged: Buffer<ArrayBuffer>;
let saves: ReturnType<typeof createAutoSave>;
let reads: string[];
let transfers: string[];
let deliveries: Map<string, SetEntry[]>;
let failing: Set<string>;

beforeAll(async () => {
	const png = (background: string) =>
		sharp({ create: { width: 32, height: 24, channels: 3, background } })
			.png()
			.toBuffer();
	pngs = [await png("#101010"), await png("#808080"), await png("#f0f0f0")];
	damaged = Buffer.from("decoder warns on this file");
});

function autoSave(retentionBytes?: number) {
	return createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id): Promise<SaveRead> => {
			reads.push(id);
			const set = deliveries.get(id);
			return set ? { kind: "delivered", delivery: { set } } : { kind: "failed" };
		},
		transferImage: async (url) => {
			transfers.push(url);
			if (failing.has(url)) throw new Error("Fixture CDN reset");
			if (url.endsWith("damaged.png")) return damaged;
			return pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)];
		},
		verify: async (bytes, profile) => {
			if (bytes === damaged) throw new DamagedGalleryImage();
			return verifyImage(bytes, profile);
		},
		...(retentionBytes !== undefined && { retentionBytes }),
	});
}

beforeEach(async () => {
	time = start;
	reads = [];
	transfers = [];
	deliveries = new Map();
	failing = new Set();
	directory = await createOwnerDirectory();
	install = await openRuntimeInstallation(directory);
	await providerStore(install).save("poyo", "fixture-key", 0, true, 0);
	saves = autoSave();
});
afterEach(async () => {
	await saves.close();
	await install.close();
	await rm(directory, { recursive: true, force: true });
});

/** A completed two-member Kling series, due to save. */
async function series(id: string, set: SetEntry[], expiresAt: number | null = null, count = 2) {
	deliveries.set(id, set);
	const contract = imageJobContract(klingSetKey, null, undefined, undefined, count);
	await install.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,operation,created_at,save_due,contract,
				task_id,submission_recorded_at,expires_at)
			VALUES (${id},'binding','poyo',1,'{}','completed',${klingSetKey.model},${klingSetKey.operation},
				${time},${time},${contract},'task',${time},${expiresAt})`),
	);
}
async function run() {
	saves.start();
	saves.recheck();
	await saves.idle();
}
const job = (id: string) => imageJobStore(install).get(id);
const staged = async () =>
	(await readdir(directory)).filter(
		(name) => name.startsWith("gallery-set-") && name.endsWith(".part"),
	);
const members = async (id: string) => (await createGallery(install).get(id))?.members;

async function single(id: string) {
	await install.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,created_at,save_due)
			VALUES (${id},'binding','poyo',1,'{}','completed','seedream-5.5',${time},${time})`),
	);
}

test("the image worker leaves room for an older set before allowing a younger single image", async () => {
	await saves.close();
	const held = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	let scanned = Promise.withResolvers<void>();
	const deliveries = {
		first: { url: link("first"), fallback: null },
		series: { set: [{ url: link("base") }, { url: link("panel") }] },
		last: { url: link("last"), fallback: null },
	};
	const dialect = new SQLiteDialect();
	const workerInstall: RuntimeInstallation = {
		...install,
		use: (work) =>
			install.use(async (db) => {
				const run = db.run.bind(db);
				using _run = spyOn(db, "run").mockImplementation((async (
					query: Parameters<typeof run>[0],
				) => {
					const result = await run(query);
					// Queue pruning is the last database operation in a completed scan.
					if (
						typeof query !== "string" &&
						dialect
							.sqlToQuery(query.getSQL())
							.sql.startsWith("DELETE FROM gallery_staging WHERE bytes=0")
					)
						scanned.resolve();
					return result;
				}) as typeof run);
				return await work(db);
			}),
	};
	saves = createAutoSave(workerInstall, {
		now: () => time,
		stagingBytes: 2 * largeProfile.bytes,
		readability: async () => () => true,
		readForSave: async (id): Promise<SaveRead> => {
			reads.push(id);
			const delivery = deliveries[id as keyof typeof deliveries];
			return delivery ? { kind: "delivered", delivery } : { kind: "failed" };
		},
		transferImage: async (url) => {
			if (url === link("first")) {
				started.resolve();
				await held.promise;
			}
			return pngs[0];
		},
	});
	await single("first");
	saves.start();
	try {
		await Promise.all([started.promise, scanned.promise]);
		await series("series", []);
		time++;
		await single("last");
		scanned = Promise.withResolvers<void>();
		saves.recheck();
		await scanned.promise;
		expect(await job("series")).toMatchObject({ save_tries: 0, save_attempt: null });
		expect(await job("last")).toMatchObject({ save_tries: 0, save_attempt: null });
		expect(reads).toEqual(["first"]);
	} finally {
		held.resolve();
	}
	await saves.idle();
	expect(reads).toEqual(["first", "series", "last"]);
	expect(await createGallery(install).get("last")).toMatchObject({ available: true });
	expect(await members("series")).toHaveLength(2);
});

test.each(["cleanup", "reservation"] as const)(
	"an older retry becomes eligible during %s and keeps its place",
	async (during) => {
		await saves.close();
		const staging = galleryStagingStore(install);
		const deadline = time + 10_000;
		await single("older");
		await single("younger");
		await staging.enqueue("older");
		await staging.enqueue("younger");
		await install.use((db) =>
			db.run(sql`UPDATE image_job SET save_due=${deadline}, save_tries=1 WHERE id='older'`),
		);
		const orphan = `${memberName("cleanup", crypto.randomUUID(), 1)}.part`;
		if (during === "cleanup") {
			await single("cleanup");
			await staging.enqueue("cleanup");
			await install.use(async (db) => {
				await db.run(sql`UPDATE image_job SET save_due=NULL WHERE id='cleanup'`);
				await db.run(
					sql`UPDATE gallery_staging SET bytes=${standardProfile.bytes} WHERE job_id='cleanup'`,
				);
			});
			await Bun.write(`${directory}/${orphan}`, pngs[0]);
		}
		const unlink = fs.rm;
		using _unlink = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (sameFile(path, orphan)) time = deadline;
			return unlink(path, options);
		});
		const dialect = new SQLiteDialect();
		const workerInstall: RuntimeInstallation = {
			...install,
			use: (work) =>
				install.use(async (db) => {
					const transaction = db.transaction.bind(db);
					using _transaction = spyOn(db, "transaction").mockImplementation(((work, options) =>
						transaction(async (tx) => {
							const get = tx.get.bind(tx);
							using _get = spyOn(tx, "get").mockImplementation((async (
								query: Parameters<typeof get>[0],
							) => {
								const result = await get(query);
								if (
									during === "reservation" &&
									typeof query !== "string" &&
									dialect.sqlToQuery(query.getSQL()).sql.includes("SELECT SUM(bytes)")
								)
									time = deadline;
								return result;
							}) as typeof get);
							return await work(tx);
						}, options)) as typeof transaction);
					return await work(db);
				}),
		};
		saves = createAutoSave(workerInstall, {
			now: () => time,
			stagingBytes: standardProfile.bytes,
			readability: async () => () => true,
			readForSave: async (id) => {
				reads.push(id);
				return { kind: "delivered", delivery: { url: link(id), fallback: null } };
			},
			transferImage: async () => pngs[0],
		});
		await run();
		expect(reads).toEqual(["older", "younger"]);
	},
);

test("an older image resumed by Refresh after the eligibility scan reserves first", async () => {
	await saves.close();
	const staging = galleryStagingStore(install);
	await single("older");
	await single("younger");
	await staging.enqueue("older");
	await staging.enqueue("younger");
	await install.use((db) =>
		db.run(
			sql`UPDATE image_job SET pause_reason='unknown-status', read_token='refresh' WHERE id='older'`,
		),
	);
	const older = await job("older");
	if (!older) throw new Error("Missing older job fixture.");
	const dialect = new SQLiteDialect();
	let refreshed = false;
	const workerInstall: RuntimeInstallation = {
		...install,
		async use(work) {
			let scanned = false;
			const result = await install.use(async (db) => {
				const transaction = db.transaction.bind(db);
				using _transaction = spyOn(db, "transaction").mockImplementation(((work, options) =>
					transaction(async (tx) => {
						const all = tx.all.bind(tx);
						using _all = spyOn(tx, "all").mockImplementation((async (
							query: Parameters<typeof all>[0],
						) => {
							const result = await all(query);
							if (
								typeof query !== "string" &&
								dialect
									.sqlToQuery(query.getSQL())
									.sql.includes("FROM gallery_staging ORDER BY position")
							)
								scanned = true;
							return result;
						}) as typeof all);
						return work(tx);
					}, options)) as typeof transaction);
				return work(db);
			});
			if (scanned && !refreshed) {
				refreshed = true;
				const observed = await imageJobStore(install).recordStatus(older, "refresh", time, {
					state: "completed",
					completedObservation: true,
					note: null,
					billing: null,
					expiresAt: null,
					nextReadAt: time,
					failures: 0,
					saveHold: null,
					transientFailure: null,
					retry: null,
					queryAfter: 0,
					failureReason: null,
				});
				expect(observed?.resumed).toBe(true);
				// Tracking's delivery handoff can run later than the write it observes.
			}
			return result;
		},
	};
	saves = createAutoSave(workerInstall, {
		now: () => time,
		stagingBytes: standardProfile.bytes,
		readability: async () => () => true,
		readForSave: async (id) => {
			reads.push(id);
			return { kind: "delivered", delivery: { url: link(id), fallback: null } };
		},
		transferImage: async () => pngs[0],
	});
	await run();
	expect(refreshed).toBe(true);
	expect(reads).toEqual(["older", "younger"]);
});

test("Download again verifies removal of the unavailable file even with the staging pool full", async () => {
	await saves.close();
	const held = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	saves = createAutoSave(install, {
		now: () => time,
		stagingBytes: standardProfile.bytes,
		readability: async () => () => true,
		readForSave: async (id) => {
			reads.push(id);
			return { kind: "delivered", delivery: { url: link(id), fallback: null } };
		},
		transferImage: async (url) => {
			if (url === link("blocking")) {
				started.resolve();
				await held.promise;
			}
			return pngs[0];
		},
	});
	await single("unavailable");
	await run();
	const old = (await readdir(directory)).find((name) => name.startsWith("gallery-"));
	if (!old) throw new Error("Missing saved image fixture.");
	const oldPath = `${directory}/${old}`;
	await Bun.write(oldPath, "damaged");
	const gallery = createGallery(install);
	expect(await gallery.get("unavailable")).toMatchObject({ available: false });
	await single("blocking");
	saves.recheck();
	try {
		await started.promise;
		let refuse = true;
		const unlink = fs.rm;
		using _unlink = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (refuse && sameFile(path, old)) throw new Error("Fixture unlink refused");
			return unlink(path, options);
		});
		expect(await saves.retry("unavailable")).toBe(false);
		expect(await gallery.get("unavailable")).toMatchObject({ available: false });
		expect(await Bun.file(oldPath).text()).toBe("damaged");
		expect(await job("unavailable")).toMatchObject({ save_due: null, save_tries: 0 });
		expect(reads).toEqual(["unavailable", "blocking"]);
		refuse = false;
		expect(await saves.retry("unavailable")).toBe(true);
		expect(await Bun.file(oldPath).exists()).toBe(false);
		expect(await gallery.get("unavailable")).toBeNull();
		expect(await job("unavailable")).toMatchObject({
			save_due: time,
			save_tries: 0,
			save_attempt: null,
		});
		expect(reads).toEqual(["unavailable", "blocking"]);
	} finally {
		held.resolve();
	}
	await saves.idle();
	expect(reads).toEqual(["unavailable", "blocking", "unavailable"]);
	expect(await gallery.get("unavailable")).toMatchObject({ available: true });
});

test.each(["in the running worker", "across restart"] as const)(
	"failed unlink keeps both 8K charges and the older waiter %s",
	async (when) => {
		await saves.close();
		const small = pngs[0];
		const extra = await sharp({
			create: { width: 96, height: 96, channels: 3, background: "#424242" },
		})
			.png()
			.toBuffer();
		expect(extra.length).toBeGreaterThan(small.length);
		const extraPaths = new Map<string, string>();
		const blocked = new Set(["older", "newer"]);
		const unlink = fs.rm;
		using _removal = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			for (const id of blocked)
				if (sameFile(path, extraPaths.get(id) ?? "")) throw new Error("Fixture unlink refused");
			return unlink(path, options);
		});
		const worker = () =>
			createAutoSave(install, {
				now: () => time,
				readability: async () => () => true,
				retentionBytes: 2 * small.length,
				readForSave: async (id): Promise<SaveRead> => {
					reads.push(id);
					const set = deliveries.get(id);
					return { kind: "delivered", delivery: set ? { set } : { url: link(id), fallback: null } };
				},
				transferImage: async (url) => {
					transfers.push(url);
					const id = new URL(url).pathname.split("/")[1];
					if (url.endsWith("/extra.png")) {
						const claim = (await job(id))?.save_attempt;
						if (!claim) throw new Error("Expected an active image Save claim.");
						extraPaths.set(id, `${memberName(id, claim, 2)}.part`);
						return extra;
					}
					if (url.endsWith("/broken.png") && blocked.has(id)) throw new Error("Fixture CDN reset");
					return small;
				},
			});
		const charge = async (id: string) =>
			(await galleryStagingStore(install).charges()).find((row) => row.job_id === id);
		const links = (id: string) =>
			["base", "extra", "broken"].map((name) => ({ url: link(`${id}/${name}`) }));
		const full = 10 * largeProfile.bytes;
		saves = worker();
		await series("older", links("older"), null, 10);
		time++;
		await series("newer", links("newer"), null, 10);
		await run();
		for (const id of blocked) {
			expect(await job(id)).toMatchObject({ save_tries: 1, save_attempt: null });
			expect(await charge(id)).toMatchObject({ bytes: full, attempt: expect.any(String) });
		}
		expect(await staged()).toHaveLength(4);
		await series("waiter", links("waiter"), null, 10);
		time++;
		await single("small");
		await run();
		expect(reads).toEqual(["older", "newer"]);
		const originalPosition = (await charge("waiter"))?.position;
		expect(originalPosition).toBeDefined();

		const restarted = when === "across restart";
		if (restarted) {
			// Startup loses the in-memory retention map, and both unlink failures persist.
			await install.close();
			install = await openRuntimeInstallation(directory);
			await createGallery(install).recover();
			await saveIntentStore(install).recoverCrashed(time);
			saves = worker();
		}
		time += 30_000;
		await single("arrival");
		await run();
		expect(await staged()).toHaveLength(restarted ? 2 : 4);
		for (const id of blocked) {
			expect(await job(id)).toMatchObject({ save_tries: 1, save_attempt: null });
			expect(await charge(id)).toMatchObject({ bytes: full });
		}
		expect(await charge("waiter")).toMatchObject({ position: originalPosition, bytes: 0 });
		for (const id of ["waiter", "small", "arrival"])
			expect(await job(id)).toMatchObject({ save_tries: 0, save_attempt: null });
		expect(reads).toEqual(["older", "newer"]);

		blocked.delete("older");
		time += 30_000;
		await run();
		expect(reads).toEqual([
			"older",
			"newer",
			...(restarted ? ["older"] : []),
			"waiter",
			"small",
			"arrival",
		]);
		expect(transfers.filter((url) => url === link("older/base"))).toHaveLength(restarted ? 2 : 1);
		expect(await charge("newer")).toMatchObject({ bytes: full });
		expect(await charge("waiter")).toBeUndefined();
		expect(await members("waiter")).toHaveLength(10);
		expect(await createGallery(install).get("small")).toMatchObject({ available: true });
	},
);

for (const phase of ["full attempt", "retained bytes"] as const) {
	test(`expiry can publish with a ${phase} charge and keep it until failed unlink resolves`, async () => {
		await saves.close();
		const id = "expire";
		const full = 3 * largeProfile.bytes;
		const retaining = phase === "retained bytes";
		const small = pngs[0];
		let orphan = "";
		let refuseUnlink = !retaining;
		const unlink = fs.rm;
		using _removal = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (refuseUnlink && sameFile(path, orphan)) throw new Error("Fixture unlink refused");
			return unlink(path, options);
		});
		const worker = () =>
			createAutoSave(install, {
				now: () => time,
				readability: async () => () => true,
				retentionBytes: retaining ? 2 * small.length : small.length,
				readForSave: async (): Promise<SaveRead> => {
					reads.push(id);
					return { kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } };
				},
				transferImage: async (url) => {
					transfers.push(url);
					if (url === link("broken")) throw new Error("Fixture CDN reset");
					if (url === link("extra")) {
						const claim = (await job(id))?.save_attempt;
						if (!claim) throw new Error("Expected an active image Save claim.");
						orphan = `${memberName(id, claim, 2)}.part`;
					}
					return small;
				},
			});
		// Three delivered entries let two verify before the failed last transfer.
		const expires = start + 20_000;
		await series(
			id,
			[{ url: link("base") }, { url: link("extra") }, { url: link("broken") }],
			expires,
			3,
		);
		saves = worker();
		await run();
		const bytes = retaining ? 2 * small.length : full;
		const charge = async () =>
			(await galleryStagingStore(install).charges()).find((row) => row.job_id === id);
		expect(await charge()).toMatchObject({ bytes });
		if (retaining) {
			await Bun.write(`${directory}/${orphan}`, Buffer.alloc(small.length));
			refuseUnlink = true;
		}
		time = expires;
		await run();
		expect(await members(id)).toMatchObject([
			{ position: 1, state: "saved" },
			{ position: 2, state: "unavailable", reason: "expired" },
			{ position: 3, state: "unavailable", reason: "expired" },
		]);
		expect(reads).toEqual([id]);
		expect(transfers).toEqual([link("base"), link("extra"), link("broken")]);
		expect(await staged()).toEqual([orphan]);
		expect(await charge()).toMatchObject({ bytes });
		await install.close();
		install = await openRuntimeInstallation(directory);
		await createGallery(install).recover();
		saves = worker();
		await run();
		expect(await charge()).toMatchObject({ bytes });
		expect((await galleryStorage(install).read(id))?.bytes).toEqual(small);
		refuseUnlink = false;
		time += 30_000;
		await run();
		expect(await staged()).toEqual([]);
		expect(await charge()).toBeUndefined();
		expect(reads).toEqual([id]);
	});
}

test("a request larger than the staging pool is held without reading the provider", async () => {
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		stagingBytes: standardProfile.bytes,
		readability: async () => () => true,
		readForSave: async (id) => {
			reads.push(id);
			return { kind: "delivered", delivery: { url: link(id), fallback: null } };
		},
		transferImage: async () => pngs[0],
	});
	await series("oversize", [], null, 2);
	time++;
	await single("fits");
	await run();
	expect(await job("oversize")).toMatchObject({ save_hold: "unsupported", save_tries: 0 });
	expect(reads).toEqual(["fits"]);
	expect(await createGallery(install).get("fits")).toMatchObject({ available: true });
});

test("a link that fails the URL policy is unavailable without a request, beside a saved member", async () => {
	await series("policy", [{ url: link("0") }, { url: null }]);
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await members("policy")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "link" },
	]);
});

test("a redirect to a blocked host retries, then becomes unavailable after the last try", async () => {
	await saves.close();
	const requests: string[] = [];
	const transport: Transport = {
		resolve: async () => "93.184.216.34",
		request: async (target) => {
			requests.push(target.pathname);
			if (target.pathname === "/0.png")
				return new Response(new Uint8Array(pngs[0]), { headers: { "content-type": "image/png" } });
			return new Response(null, { status: 302, headers: { location: "https://10.0.0.1/x.png" } });
		},
	};
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		transport,
		transferImage: downloadImage,
	});
	await series("redirect", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await job("redirect")).toMatchObject({ save_tries: 1 });
	for (const delay of [30_000, 120_000]) {
		time += delay;
		await run();
	}
	expect(requests).toEqual(["/0.png", "/1.png", "/1.png", "/1.png"]);
	expect(await members("redirect")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "transfer" },
	]);
	// A link that fails the policy before its first request is never fetched.
	await series("blocked", [{ url: "https://127.0.0.1/0.png" }, { url: link("0") }]);
	await run();
	expect(requests).toEqual(["/0.png", "/1.png", "/1.png", "/1.png", "/0.png"]);
	expect(await members("blocked")).toMatchObject([
		{ position: 1, state: "unavailable", reason: "link" },
		{ position: 2, state: "saved" },
	]);
});

test("expires_at passing mid-set saves the verified member and makes the rest unavailable with no request", async () => {
	await series("mid", [{ url: link("0") }, { url: link("1") }], start + 1_000);
	// The first transfer takes the clock past expiry.
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		transferImage: async (url) => {
			transfers.push(url);
			time += 2_000;
			return pngs[0];
		},
	});
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await members("mid")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "expired" },
	]);
});

test("a transfer failing as the links expire publishes every verified member without a backoff", async () => {
	await series("late", [{ url: link("0") }, { url: link("1") }], start + 1_000);
	// Retention between tries could keep nothing.
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		retentionBytes: 0,
		transferImage: async (url) => {
			transfers.push(url);
			if (url === link("0")) return pngs[0];
			time += 2_000;
			throw new Error("Fixture CDN reset");
		},
	});
	await run();
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await members("late")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "expired" },
	]);
	expect(await job("late")).toMatchObject({ save_due: null, save_attempt: null, save_tries: 0 });
	expect(await staged()).toEqual([]);
});

test("a transfer failing as the links expire with nothing verified expires the intent", async () => {
	await series("lost", [{ url: link("0") }, { url: link("1") }], start + 1_000);
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		transferImage: async (url) => {
			transfers.push(url);
			time += 2_000;
			throw new Error("Fixture CDN reset");
		},
	});
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await createGallery(install).get("lost")).toBeNull();
	expect(await job("lost")).toMatchObject({ save_due: null, save_hold: null, save_attempt: null });
});

test("the only member refused as the links expire expires the intent without a try", async () => {
	await series("short", [{ url: link("0") }], start + 1_000);
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		transferImage: async (url) => {
			transfers.push(url);
			return pngs[0];
		},
		verify: async () => {
			time += 2_000;
			throw new UnsupportedGalleryImage();
		},
	});
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await createGallery(install).get("short")).toBeNull();
	expect(await job("short")).toMatchObject({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
});

test("a shutdown during the last staging write publishes nothing", async () => {
	const id = "stopping";
	await series(id, []);
	const stop = new AbortController();
	const storage = galleryStorage(install);
	const sets = createSetSave({
		storage: {
			...storage,
			imageSetAttempt(...args: Parameters<typeof storage.imageSetAttempt>) {
				const attempt = storage.imageSetAttempt(...args);
				return {
					...attempt,
					async stage(...stage: Parameters<typeof attempt.stage>) {
						const member = await attempt.stage(...stage);
						if (stage[0] === 2) stop.abort(new Error("Siluet is stopping."));
						return member;
					},
				};
			},
		},
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)],
		verify: verifyImage,
		signal: stop.signal,
	});
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(id, token, time)).toBeDefined();
	const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
	const two = orderedSetSave(2, ["image/png"], "standard");
	await expect(sets.run(id, token, two, delivery, false, () => false)).rejects.toThrow("stopping");
	expect(await createGallery(install).get(id)).toBeNull();
	expect(await staged()).toEqual([]);
	await sets.close();
});

test("expiry during D9's backoff publishes the verified member with no request or read", async () => {
	failing.add(link("1"));
	await series("backoff", [{ url: link("0") }, { url: link("1") }], start + 60_000);
	await run();
	expect(await job("backoff")).toMatchObject({ save_tries: 1 });
	expect(await staged()).toHaveLength(1);
	time += 60_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(reads).toEqual(["backoff"]);
	expect(await members("backoff")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "expired" },
	]);
	expect(await staged()).toEqual([]);
	expect(await job("backoff")).toMatchObject({ save_due: null, save_attempt: null });
});

test("expiry before any verified member expires the intent as before", async () => {
	failing.add(link("0"));
	failing.add(link("1"));
	await series("none", [{ url: link("0") }, { url: link("1") }], start + 60_000);
	await run();
	time += 60_000;
	await run();
	expect(await createGallery(install).get("none")).toBeNull();
	expect(await job("none")).toMatchObject({ save_due: null, save_hold: null });
});

test("a refused position, then a transient failure, then expiry during backoff keep the refusal unfetched", async () => {
	const id = "three";
	const three = orderedSetSave(3, ["image/png"], "standard");
	await series(id, []);
	const sets = createSetSave({
		storage: galleryStorage(install),
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => {
			transfers.push(url);
			if (failing.has(url)) throw new Error("Fixture CDN reset");
			return url.endsWith("damaged.png") ? damaged : pngs[1];
		},
		verify: async (bytes, profile) => {
			if (bytes === damaged) throw new DamagedGalleryImage();
			return verifyImage(bytes, profile);
		},
		signal: new AbortController().signal,
	});
	const delivery = { set: [{ url: link("damaged") }, { url: link("1") }, { url: link("2") }] };
	failing.add(link("2"));
	const claim = async () => {
		const token = crypto.randomUUID();
		await install.use((db) => db.run(sql`UPDATE image_job SET save_attempt=NULL WHERE id=${id}`));
		expect(await saveIntentStore(install).claim(id, token, time)).toBeDefined();
		return token;
	};
	expect(await sets.run(id, await claim(), three, delivery, false, () => false)).toEqual({
		kind: "retry",
	});
	expect(await sets.run(id, await claim(), three, delivery, false, () => false)).toEqual({
		kind: "retry",
	});
	expect(transfers).toEqual([link("damaged"), link("1"), link("2"), link("2")]);
	expect(await sets.expire(id, await claim())).toEqual({ kind: "published", publication: "saved" });
	expect(transfers).toHaveLength(4);
	expect(await members(id)).toMatchObject([
		{ position: 1, state: "refused", reason: "decode" },
		{ position: 2, state: "saved" },
		{ position: 3, state: "unavailable", reason: "expired" },
	]);
	expect(await createGallery(install).get(id)).toMatchObject({
		set: { requested: 3, delivered: 3, saved: 1 },
	});
	await sets.close();
});

test("a Kling job whose stored contract is not the series is held unsupported before any transfer", async () => {
	await series("three", [{ url: link("0") }, { url: link("1") }]);
	const contract = JSON.parse(imageJobContract(klingSetKey, null, undefined, undefined, 2));
	contract.save = orderedSetSave(3, ["image/png"], "standard");
	await install.use((db) =>
		db.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id='three'`),
	);
	await run();
	expect(await job("three")).toMatchObject({ save_hold: "unsupported" });
	expect(transfers).toEqual([]);
});

test("a series with a refused first panel and a transient second keeps the refusal through expiry", async () => {
	failing.add(link("1"));
	await series("keep", [{ url: link("damaged") }, { url: link("1") }], start + 100_000);
	await run();
	time += 30_000;
	failing.delete(link("1"));
	await run();
	expect(transfers).toEqual([link("damaged"), link("1"), link("1")]);
	expect(await members("keep")).toMatchObject([
		{ position: 1, state: "refused", reason: "decode" },
		{ position: 2, state: "saved" },
	]);
});

test("Remove during the wait unlinks retained members, and the next pass drops them", async () => {
	failing.add(link("1"));
	await series("removed", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await staged()).toHaveLength(1);
	expect(saves.retainedBytes()).toBe(pngs[0].length);
	await createGallery(install).remove("removed");
	await run();
	expect(await staged()).toEqual([]);
	expect(saves.retainedBytes()).toBe(0);
	// The runtime's Remove also drops them at once.
	await series("discarded", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await staged()).toHaveLength(1);
	await saves.discard("discarded");
	expect(await staged()).toEqual([]);
});

test("with three sets in backoff, retention stays within its cap and the next try fetches the rest", async () => {
	await saves.close();
	const cap = pngs[0].length + pngs[1].length + pngs[0].length;
	saves = autoSave(cap);
	failing.add(link("2"));
	const set = [{ url: link("0") }, { url: link("1") }];
	// Each series' second link fails, so each try verifies only panel 1.
	for (const id of ["a", "b", "c", "d"]) await series(id, [set[0], { url: `${link("2")}?${id}` }]);
	for (const id of ["a", "b", "c", "d"]) failing.add(`${link("2")}?${id}`);
	await run();
	expect(saves.retainedBytes()).toBeLessThanOrEqual(cap);
	expect(await staged()).toHaveLength(3);
	for (const id of ["a", "b", "c", "d"]) failing.delete(`${link("2")}?${id}`);
	transfers = [];
	time += 30_000;
	await run();
	// Three sets re-checked their retained panel 1; the fourth fetched it again.
	expect(transfers.filter((url) => url === link("0"))).toHaveLength(1);
	for (const id of ["a", "b", "c", "d"])
		expect(await members(id)).toMatchObject([
			{ position: 1, state: "saved" },
			{ position: 2, state: "saved" },
		]);
	expect(await staged()).toEqual([]);
});

test("a crash leaves retained members to startup, and the next try fetches every position", async () => {
	failing.add(link("1"));
	await series("crash", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await staged()).toHaveLength(1);
	// No clean shutdown: reopen storage and run startup reconciliation.
	await install.close();
	install = await openRuntimeInstallation(directory);
	await createGallery(install).recover();
	expect(await staged()).toEqual([]);
	saves = autoSave();
	failing.delete(link("1"));
	transfers = [];
	time += 30_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await members("crash")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
});

test("a clean shutdown unlinks retained members", async () => {
	failing.add(link("1"));
	await series("shutdown", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await staged()).toHaveLength(1);
	await saves.close();
	expect(await staged()).toEqual([]);
});

test("a retained member that changed is unlinked and fetched again", async () => {
	failing.add(link("1"));
	await series("changed", [{ url: link("0") }, { url: link("1") }]);
	await run();
	const [part] = await staged();
	await Bun.write(`${directory}/${part}`, Buffer.alloc(pngs[0].length));
	failing.delete(link("1"));
	time += 30_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("0"), link("1")]);
	expect(await members("changed")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
});

test("a refused unlink after retry admission counts once and keeps the full staging charge", async () => {
	const id = "refused-unlink";
	const staging = galleryStagingStore(install);
	failing.add(link("1"));
	await series(id, [{ url: link("0") }, { url: link("1") }]);
	await run();
	const [part] = await staged();
	const original = (await staging.charges())[0];
	expect(original).toMatchObject({ job_id: id, bytes: pngs[0].length, attempt: null });
	await Bun.write(`${directory}/${part}`, Buffer.alloc(pngs[0].length));

	let refuse = true;
	const unlink = fs.rm;
	using _unlink = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		if (refuse && sameFile(path, part)) throw new Error("Fixture unlink refused");
		return unlink(path, options);
	});
	failing.delete(link("1"));
	time += 30_000;
	await run();
	expect(await job(id)).toMatchObject({
		save_tries: 2,
		save_attempt: null,
		save_due: time + 120_000,
	});
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await staged()).toEqual([part]);
	expect(await staging.charges()).toEqual([
		{ ...original, bytes: 2 * largeProfile.bytes, attempt: expect.any(String) },
	]);

	refuse = false;
	time += 120_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("0"), link("1")]);
	expect(await members(id)).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
	expect(await staging.charges()).toEqual([]);
});

test("after Poyo.ai's 3-day window, Remove warns and Retry missing positions is refused", async () => {
	failing.add(link("1"));
	await series("window", [{ url: link("0") }, { url: link("1") }]);
	await run();
	for (const delay of [30_000, 120_000]) {
		time += delay;
		await run();
	}
	expect(await members("window")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "transfer" },
	]);
	expect(await saves.linksExpired("window")).toBe(false);
	time = start + 3 * 86_400_000;
	expect(await saves.linksExpired("window")).toBe(true);
	expect(await saves.retryMissing("window")).toBe(false);
	await run();
	expect(reads).toEqual(["window"]);
});

/** A saved series whose second position stayed unavailable after the last try. */
async function partial(id: string, expiresAt: number | null = null) {
	failing.add(link("1"));
	await series(id, [{ url: link("0") }, { url: link("1") }], expiresAt);
	await run();
	for (const delay of [30_000, 120_000]) {
		time += delay;
		await run();
	}
	failing.delete(link("1"));
	expect(await members(id)).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "transfer" },
	]);
	transfers = [];
	reads = [];
}

test.each(["ready", "cooling"] as const)(
	"a %s Retry missing positions survives a capacity-blocked restart and younger arrivals",
	async (state) => {
		await partial("missing");
		await saves.close();
		const before = await members("missing");
		const header = await galleryStorage(install).setHeader("missing");
		if (!header || !before?.[0]) throw new Error("Missing partial set fixture.");
		const queuedAt = time;
		const due = time + 10_000;
		const worker = () =>
			createAutoSave(install, {
				now: () => time,
				stagingBytes: 2 * largeProfile.bytes,
				settleRetryDelay: 1_000,
				readability: async () => () => true,
				readForSave: async (id): Promise<SaveRead> => {
					reads.push(id);
					if (id === "missing" && state === "cooling" && time < due)
						return { kind: "cooldown", until: due };
					const set = deliveries.get(id);
					return { kind: "delivered", delivery: set ? { set } : { url: link(id), fallback: null } };
				},
				transferImage: async (url) => {
					transfers.push(url);
					return url === link("1") ? pngs[1] : pngs[0];
				},
			});
		saves = worker();
		expect(await saves.retryMissing("missing")).toBe(true);
		if (state === "cooling") {
			await run();
			expect(reads).toEqual(["missing"]);
			reads = [];
		}
		const charge = async () =>
			(await galleryStagingStore(install).charges()).find((row) => row.job_id === "missing");
		const position = (await charge())?.position;
		expect(position).toBeDefined();
		await single("blocker");
		await galleryStagingStore(install).enqueue("blocker");
		await install.use(async (db) => {
			await db.run(sql`UPDATE image_job SET save_due=NULL WHERE id='blocker'`);
			await db.run(
				sql`UPDATE gallery_staging SET bytes=${standardProfile.bytes} WHERE job_id='blocker'`,
			);
		});
		const orphan = `${memberName("blocker", crypto.randomUUID(), 1)}.part`;
		await Bun.write(`${directory}/${orphan}`, pngs[0]);
		let blocked = true;
		const unlink = fs.rm;
		using _unlink = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (blocked && sameFile(path, orphan)) throw new Error("Fixture unlink refused");
			return unlink(path, options);
		});
		await run();
		expect(reads).toEqual([]);
		// Close storage and reopen the same installation with a fresh worker and Gallery recovery.
		await saves.close();
		await install.close();
		install = await openRuntimeInstallation(directory);
		await createGallery(install).recover();
		await saveIntentStore(install).recoverCrashed(time);
		saves = worker();
		await run();
		expect(await charge()).toMatchObject({ position, bytes: 0, attempt: null });
		expect(
			await install.use((db) =>
				db.get(sql`SELECT revision,due FROM gallery_missing_retry
			WHERE job_id='missing'`),
			),
		).toEqual({
			revision: header.setAttempt,
			due: state === "cooling" ? due : queuedAt,
		});
		expect((await saves.missingRetries()).has("missing")).toBe(true);
		expect(await members("missing")).toEqual(before);
		expect(reads).toEqual([]);

		// With the orphan charge outstanding, a single fits and the full manual retry cannot.
		time = due;
		for (const arrival of ["small", "smaller", "last"]) {
			await single(arrival);
			await run();
			expect(reads).toEqual([]);
			expect(await job(arrival)).toMatchObject({ save_tries: 0, save_attempt: null });
		}
		blocked = false;
		time += 1_000;
		await run();
		expect(reads).toEqual(["missing", "small", "smaller", "last"]);
		expect(transfers[0]).toBe(link("1"));
		expect(transfers).not.toContain(link("0"));
		expect(await members("missing")).toMatchObject([before[0], { position: 2, state: "saved" }]);
		expect(await job("missing")).toMatchObject({ save_tries: 0, save_attempt: null });
		expect(await galleryStagingStore(install).charges()).toEqual([]);
	},
);

test.each(["expired", "replaced"] as const)(
	"startup drops a queued Retry missing positions if its target is %s",
	async (ending) => {
		const deadline = start + 200_000;
		await partial("target", deadline);
		expect(await saves.retryMissing("target")).toBe(true);
		await saves.close();
		await install.close();
		install = await openRuntimeInstallation(directory);
		if (ending === "expired") time = deadline;
		else {
			const revision = crypto.randomUUID();
			// A replacement preserves the existing member files under their writing attempts.
			await install.use((db) =>
				db.transaction(
					async (tx) => {
						await tx.run(
							sql`UPDATE gallery_image SET set_attempt=${revision} WHERE job_id='target'`,
						);
						await tx.run(
							sql`UPDATE gallery_member SET set_attempt=${revision} WHERE job_id='target'`,
						);
					},
					{ behavior: "immediate" },
				),
			);
		}
		await createGallery(install).recover();
		await saveIntentStore(install).recoverCrashed(time);
		saves = autoSave();
		expect((await saves.missingRetries()).has("target")).toBe(true);
		await run();
		expect(reads).toEqual([]);
		expect(transfers).toEqual([]);
		expect((await saves.missingRetries()).has("target")).toBe(false);
		expect(await galleryStagingStore(install).charges()).toEqual([]);
		expect(await members("target")).toMatchObject([
			{ position: 1, state: "saved" },
			{ position: 2, state: "unavailable" },
		]);
	},
);

test("Retry missing positions publishes nothing once the links expire during its status read", async () => {
	await partial("deadline", start + 200_000);
	const before = await members("deadline");
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => {
			reads.push(id);
			time = start + 200_000;
			return { kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } };
		},
		transferImage: async (url) => {
			transfers.push(url);
			return pngs[1];
		},
	});
	expect(await saves.retryMissing("deadline")).toBe(true);
	await run();
	expect(reads).toEqual(["deadline"]);
	expect(transfers).toEqual([]);
	expect(await members("deadline")).toEqual(before);
	expect(await job("deadline")).toMatchObject({
		save_attempt: null,
		save_due: null,
		save_tries: 0,
	});
});

test("Retry missing positions that starts after Poyo.ai's 3-day window reads nothing", async () => {
	await partial("queued");
	time = start + 3 * 86_400_000 - 1;
	expect(await saves.retryMissing("queued")).toBe(true);
	// The request waits for a slot past the window.
	time += 1;
	await run();
	expect(reads).toEqual([]);
	expect(transfers).toEqual([]);
});

test("Retry missing positions waits out a cooldown, then runs without counting a try", async () => {
	await partial("cooldown");
	await saves.close();
	let until: number | null = time + 10_000;
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id): Promise<SaveRead> => {
			reads.push(id);
			if (until !== null && time < until) return { kind: "cooldown", until };
			until = null;
			return { kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } };
		},
		transferImage: async (url) => {
			transfers.push(url);
			return pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)];
		},
	});
	expect(await saves.retryMissing("cooldown")).toBe(true);
	await run();
	expect(reads).toEqual(["cooldown"]);
	expect(await job("cooldown")).toMatchObject({
		save_attempt: null,
		save_due: null,
		save_tries: 0,
	});
	time += 10_000;
	await run();
	expect(reads).toEqual(["cooldown", "cooldown"]);
	expect(transfers).toEqual([link("1")]);
	expect(await members("cooldown")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
});

test("the links expiring during the status read with nothing saved expire the intent without a try", async () => {
	await series("read", [{ url: link("0") }, { url: link("1") }], start + 1_000);
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => {
			reads.push(id);
			time = start + 1_000;
			return { kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } };
		},
		transferImage: async (url) => {
			transfers.push(url);
			return pngs[0];
		},
	});
	await run();
	expect(reads).toEqual(["read"]);
	expect(transfers).toEqual([]);
	expect(await createGallery(install).get("read")).toBeNull();
	expect(await job("read")).toMatchObject({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
});

/** A set worker over this installation whose transfers always succeed. */
function setWorker(signal: AbortSignal) {
	return createSetSave({
		storage: galleryStorage(install),
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)],
		verify: verifyImage,
		signal,
	});
}
/** Run `during` as the first publication rename starts. */
function duringRename(during: () => void) {
	const rename = fs.rename;
	return spyOn(fs, "rename").mockImplementationOnce(async (...args) => {
		during();
		return rename(...args);
	});
}
const setFiles = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-set-")).sort();

test("Retry missing positions publishes nothing when the links expire during its rename", async () => {
	await partial("renaming", start + 200_000);
	const before = await members("renaming");
	const files = await setFiles();
	const storage = galleryStorage(install);
	const header = await storage.setHeader("renaming");
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claimMissing("renaming", token, time)).toBeDefined();
	const sets = setWorker(new AbortController().signal);
	const renamed = duringRename(() => {
		time = start + 200_000;
	});
	try {
		const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
		const two = orderedSetSave(2, ["image/png"], "standard");
		const linkExpired = () => time >= start + 200_000;
		expect(await sets.missing("renaming", token, two, header!, delivery, linkExpired)).toBeNull();
		expect(renamed).toHaveBeenCalled();
	} finally {
		renamed.mockRestore();
		await sets.close();
	}
	expect((await storage.setHeader("renaming"))?.setAttempt).toBe(header?.setAttempt);
	expect(await members("renaming")).toEqual(before);
	expect(await setFiles()).toEqual(files);
});

test("a shutdown during the publication rename publishes nothing", async () => {
	const id = "renaming";
	await series(id, []);
	const stop = new AbortController();
	const sets = setWorker(stop.signal);
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(id, token, time)).toBeDefined();
	const renamed = duringRename(() => stop.abort(new Error("Siluet is stopping.")));
	try {
		const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
		const two = orderedSetSave(2, ["image/png"], "standard");
		await expect(sets.run(id, token, two, delivery, false, () => false)).rejects.toThrow(
			"stopping",
		);
		expect(renamed).toHaveBeenCalled();
	} finally {
		renamed.mockRestore();
		await sets.close();
	}
	expect(await createGallery(install).get(id)).toBeNull();
	expect(await setFiles()).toEqual([]);
});

/** Storage whose publication runs `during` once its manifest write starts. */
function duringManifestWrite(during: () => void) {
	const forward = <T extends object>(target: T, prop: string | symbol) => {
		const value = Reflect.get(target, prop);
		return typeof value === "function" ? value.bind(target) : value;
	};
	const watched = (tx: InstallationTransaction) => {
		let fired = false;
		return new Proxy(tx, {
			get(target, prop) {
				if (prop !== "run") return forward(target, prop);
				return async (...args: Parameters<InstallationTransaction["run"]>) => {
					const result = await target.run(...args);
					if (!fired) {
						fired = true;
						during();
					}
					return result;
				};
			},
		});
	};
	const connection = (db: StudioDatabase) =>
		new Proxy(db, {
			get(target, prop) {
				if (prop !== "transaction") return forward(target, prop);
				return ((work, options) =>
					target.transaction((tx) => work(watched(tx)), options)) as StudioDatabase["transaction"];
			},
		});
	return galleryStorage({ ...install, use: (work) => install.use((db) => work(connection(db))) });
}

test("Retry missing positions publishes nothing when the links expire during its manifest write", async () => {
	await partial("writing", start + 200_000);
	const before = await members("writing");
	const files = await setFiles();
	const header = await galleryStorage(install).setHeader("writing");
	if (!header) throw new Error("The partial set has no committed revision.");
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claimMissing("writing", token, time)).toBeDefined();
	const storage = duringManifestWrite(() => {
		time = start + 200_000;
	});
	const sets = createSetSave({
		storage,
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)],
		verify: verifyImage,
		signal: new AbortController().signal,
	});
	try {
		const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
		const two = orderedSetSave(2, ["image/png"], "standard");
		const linkExpired = () => time >= start + 200_000;
		expect(await sets.missing("writing", token, two, header, delivery, linkExpired)).toBeNull();
		expect(time).toBe(start + 200_000);
	} finally {
		await sets.close();
	}
	expect((await storage.setHeader("writing"))?.setAttempt).toBe(header.setAttempt);
	expect(await members("writing")).toEqual(before);
	expect(await setFiles()).toEqual(files);
});

test("a shutdown during the manifest write publishes nothing", async () => {
	const id = "writing";
	await series(id, []);
	const stop = new AbortController();
	const storage = duringManifestWrite(() => stop.abort(new Error("Siluet is stopping.")));
	const sets = createSetSave({
		storage,
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)],
		verify: verifyImage,
		signal: stop.signal,
	});
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(id, token, time)).toBeDefined();
	try {
		const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
		const two = orderedSetSave(2, ["image/png"], "standard");
		await expect(sets.run(id, token, two, delivery, false, () => false)).rejects.toThrow(
			"stopping",
		);
		expect(stop.signal.aborted).toBe(true);
	} finally {
		await sets.close();
	}
	expect(await createGallery(install).get(id)).toBeNull();
	expect(await setFiles()).toEqual([]);
});

test("a Retry missing positions waiting out a cooldown is dropped once Remove retires its set", async () => {
	await partial("replaced");
	const storage = galleryStorage(install);
	await saves.close();
	let cooling = true;
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id): Promise<SaveRead> => {
			reads.push(id);
			if (cooling) return { kind: "cooldown", until: time + 1_000_000 };
			return { kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } };
		},
		transferImage: async (url) => {
			transfers.push(url);
			if (failing.has(url)) throw new Error("Fixture CDN reset");
			return pngs[Number(url.match(/(\d)\.png$/)?.[1] ?? 0)];
		},
	});
	expect(await saves.retryMissing("replaced")).toBe(true);
	await run();
	expect(reads).toEqual(["replaced"]);
	const until = time + 1_000_000;
	// Remove, then Download again saves a new partial revision before the cooldown ends.
	expect(await storage.remove("replaced")).toBe(true);
	await saves.discard("replaced");
	cooling = false;
	failing.add(link("1"));
	expect(await saves.retry("replaced")).toBe(true);
	await run();
	for (const delay of [30_000, 120_000]) {
		time += delay;
		await run();
	}
	const replacement = (await storage.setHeader("replaced"))?.setAttempt;
	expect(replacement).toBeDefined();
	failing.delete(link("1"));
	reads = [];
	transfers = [];
	time = until;
	await run();
	expect(reads).toEqual([]);
	expect(transfers).toEqual([]);
	expect((await storage.setHeader("replaced"))?.setAttempt).toBe(replacement);
	expect(await members("replaced")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "transfer" },
	]);
});

test("a Refresh that omits a delivered member during backoff keeps that member's earlier link", async () => {
	failing.add(link("1"));
	await series("short", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await job("short")).toMatchObject({ save_tries: 1 });
	failing.delete(link("1"));
	// Refresh during the backoff observes only the first panel.
	saves.deliver("short", { set: [{ url: link("0") }] });
	await saves.idle();
	time += 30_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("1")]);
	expect(await members("short")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
	expect(await createGallery(install).get("short")).toMatchObject({
		set: { requested: 2, delivered: 2, saved: 2 },
	});
});

test("Download again over an unavailable set keeps an intact member whose transfer fails", async () => {
	const storage = galleryStorage(install);
	await series("again", [{ url: link("0") }, { url: link("1") }]);
	await run();
	const first = await storage.setHeader("again");
	if (!first) throw new Error("Missing the first revision.");
	const [one, two] = (await storage.setMembers("again", first.setAttempt)) as {
		writingAttempt: string;
		position: number;
	}[];
	// The second file is damaged; reading it marks the set unavailable.
	await Bun.write(memberPath(directory, "again", two), Buffer.alloc(pngs[1].length));
	expect(await storage.read("again", undefined, 2)).toBeNull();
	expect(await storage.setHeader("again")).toBeUndefined();
	failing.add(link("0"));
	transfers = [];
	expect(await saves.retry("again")).toBe(true);
	await run();
	for (const delay of [30_000, 120_000]) {
		time += delay;
		await run();
	}
	// The intact first member carries forward; only the damaged one is fetched.
	expect(transfers).toEqual([link("1")]);
	expect(await members("again")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
	const second = await storage.setHeader("again");
	if (!second) throw new Error("Missing the replacement revision.");
	expect(second.setAttempt).not.toBe(first.setAttempt);
	expect(await storage.setMembers("again", second.setAttempt)).toMatchObject([
		{ position: 1, writingAttempt: one.writingAttempt },
		{ position: 2 },
	]);
	expect((await storage.read("again", undefined, 1))?.bytes).toEqual(pngs[0]);
});

test("retained members publish at expiry while reads are paused, independent of the backoff", async () => {
	failing.add(link("1"));
	// The links expire before the first backoff ends.
	await series("paused", [{ url: link("0") }, { url: link("1") }], start + 10_000);
	await run();
	expect(await job("paused")).toMatchObject({ save_tries: 1, save_due: start + 30_000 });
	await install.use((db) =>
		db.run(sql`UPDATE image_job SET pause_reason='credential-changed' WHERE id='paused'`),
	);
	const timers = spyOn(globalThis, "setTimeout");
	try {
		saves.recheck();
		await saves.idle();
		// The worker wakes when the links expire, not only when the backoff ends.
		expect(timers.mock.calls.some(([, delay]) => delay === 10_000)).toBe(true);
	} finally {
		timers.mockRestore();
	}
	time = start + 10_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await members("paused")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "expired" },
	]);
	expect(await staged()).toEqual([]);
	expect(await job("paused")).toMatchObject({ save_due: null, save_attempt: null });
});

test("Retry missing positions is refused while one is queued or automatic Save is pending", async () => {
	await partial("twice");
	expect((await saves.missingRetries()).has("twice")).toBe(false);
	expect(await saves.retryMissing("twice")).toBe(true);
	expect((await saves.missingRetries()).has("twice")).toBe(true);
	// A double submit or a stale tab reports nothing queued.
	expect(await saves.retryMissing("twice")).toBe(false);
	await run();
	expect((await saves.missingRetries()).has("twice")).toBe(false);
	expect(transfers).toEqual([link("1")]);
	// No unavailable member is left.
	expect(await saves.retryMissing("twice")).toBe(false);
	await partial("pending");
	await install.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=${time + 60_000} WHERE id='pending'`),
	);
	expect(await saves.retryMissing("pending")).toBe(false);
	await install.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=NULL, pause_reason='credential-changed'
			WHERE id='pending'`),
	);
	expect(await saves.retryMissing("pending")).toBe(false);
	expect((await saves.missingRetries()).has("pending")).toBe(false);
});

test("a GIF member is refused as a type outside the set's contract", async () => {
	const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } })
		.gif()
		.toBuffer();
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		transferImage: async (url) => (url === link("gif") ? gif : pngs[0]),
	});
	await series("gif", [{ url: link("0") }, { url: link("gif") }]);
	await run();
	expect(await members("gif")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "refused", reason: "mime" },
	]);
});

test("retained bytes stay charged until a failed finalization has unlinked them", async () => {
	const id = "charged";
	const two = orderedSetSave(2, ["image/png"], "standard");
	await series(id, []);
	const storage = galleryStorage(install);
	const sets = createSetSave({
		storage: {
			...storage,
			imageSetAttempt: (...args: Parameters<typeof storage.imageSetAttempt>) => {
				const attempt = storage.imageSetAttempt(...args);
				return {
					...attempt,
					publish: async () => {
						throw new Error("Fixture database failure");
					},
				};
			},
		},
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => {
			if (failing.has(url)) throw new Error("Fixture CDN reset");
			return pngs[0];
		},
		verify: verifyImage,
		signal: new AbortController().signal,
	});
	const claim = async () => {
		const token = crypto.randomUUID();
		await install.use((db) => db.run(sql`UPDATE image_job SET save_attempt=NULL WHERE id=${id}`));
		expect(await saveIntentStore(install).claim(id, token, time)).toBeDefined();
		return token;
	};
	failing.add(link("1"));
	const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
	expect(await sets.run(id, await claim(), two, delivery, false, () => false)).toEqual({
		kind: "retry",
	});
	expect(sets.charged()).toBe(pngs[0].length);
	const original = fs.rm;
	const during: number[] = [];
	const removed = spyOn(fs, "rm").mockImplementation(async (...args) => {
		during.push(sets.charged());
		return original(...args);
	});
	try {
		await expect(sets.expire(id, await claim())).rejects.toThrow("Fixture database failure");
	} finally {
		removed.mockRestore();
	}
	expect(during.length).toBeGreaterThan(0);
	expect(during.every((bytes) => bytes === pngs[0].length)).toBe(true);
	expect(sets.charged()).toBe(0);
	expect(await staged()).toEqual([]);
	await sets.close();
});

test("a JPEG member of the PNG-only Kling series is refused as a type outside the contract", async () => {
	const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } })
		.jpeg()
		.toBuffer();
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => ({ kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } }),
		transferImage: async (url) => (url === link("jpeg") ? jpeg : pngs[0]),
	});
	await series("jpeg", [{ url: link("0") }, { url: link("jpeg") }]);
	await run();
	expect(await members("jpeg")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "refused", reason: "mime" },
	]);
});

/** A saved two-panel series whose first file is damaged, so the set is unavailable. */
async function damagedFirst(id: string, expiresAt: number | null = null) {
	const storage = galleryStorage(install);
	await series(id, [{ url: link("0") }, { url: link("1") }], expiresAt);
	await run();
	const first = await storage.setHeader(id);
	if (!first) throw new Error("Missing the first revision.");
	const [one, two] = (await storage.setMembers(id, first.setAttempt)) as {
		writingAttempt: string;
		position: number;
	}[];
	await Bun.write(memberPath(directory, id, one), Buffer.alloc(pngs[0].length));
	expect(await storage.read(id, undefined, 1)).toBeNull();
	expect(await storage.setHeader(id)).toBeUndefined();
	transfers = [];
	reads = [];
	return { storage, second: memberPath(directory, id, two) };
}

test("Download again keeps an intact file whose check failed for a reason other than a mismatch", async () => {
	const { second } = await damagedFirst("busy");
	failing.add(link("1"));
	// The intact second file cannot be opened while Download again checks it.
	const original = fs.open;
	const opened = spyOn(fs, "open").mockImplementation(async (...args) => {
		if (sameFile(args[0], second))
			throw Object.assign(new Error("Fixture permission error"), { code: "EACCES" });
		return original(...args);
	});
	try {
		expect(await saves.retry("busy")).toBe(true);
		await run();
		for (const delay of [30_000, 120_000]) {
			time += delay;
			await run();
		}
	} finally {
		opened.mockRestore();
	}
	// No revision replaced the unavailable one, so its intact file was never retired.
	expect(await Bun.file(second).bytes()).toEqual(new Uint8Array(pngs[1]));
	expect(transfers.filter((url) => url === link("1"))).toEqual([]);
});

test("a Refresh with no usable link for a position keeps its earlier link", async () => {
	failing.add(link("1"));
	await series("nulled", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await job("nulled")).toMatchObject({ save_tries: 1 });
	failing.delete(link("1"));
	// Refresh during the backoff reads no usable link for the second panel.
	saves.deliver("nulled", { set: [{ url: link("0") }, { url: null }] });
	await saves.idle();
	time += 30_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("1")]);
	expect(await members("nulled")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
});

test("Download again counts a carried member as delivered when the new read omits it", async () => {
	await damagedFirst("carried");
	// The fresh read lists only the first panel; the intact second file carries forward.
	deliveries.set("carried", [{ url: link("0") }]);
	expect(await saves.retry("carried")).toBe(true);
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await createGallery(install).get("carried")).toMatchObject({
		available: true,
		set: { requested: 2, delivered: 2, saved: 2 },
	});
	// A read that delivers nothing usable still publishes the carried member as delivered.
	await damagedFirst("failed");
	deliveries.set("failed", [{ failed: true }]);
	expect(await saves.retry("failed")).toBe(true);
	await run();
	expect(transfers).toEqual([]);
	expect(await members("failed")).toMatchObject([
		{ position: 1, state: "failed", reason: "provider" },
		{ position: 2, state: "saved" },
	]);
	expect(await createGallery(install).get("failed")).toMatchObject({
		set: { requested: 2, delivered: 1, saved: 1 },
	});
});

test("two simultaneous Retry missing positions requests queue one", async () => {
	await partial("race");
	expect(await Promise.all([saves.retryMissing("race"), saves.retryMissing("race")])).toEqual([
		true,
		false,
	]);
	await run();
	expect(reads).toEqual(["race"]);
	expect(transfers).toEqual([link("1")]);
});

/** A file that refuses to open, as a temporary permission error would. */
function deniedOpen(path: string) {
	const original = fs.open;
	return spyOn(fs, "open").mockImplementation(async (...args) => {
		if (sameFile(args[0], path))
			throw Object.assign(new Error("Fixture permission error"), { code: "EACCES" });
		return original(...args);
	});
}

/**
 * Download again over `damagedFirst` whose first try retains the first panel: the intact second
 * file is briefly missing, so its transfer fails and the set waits for its next try.
 */
async function retainedFirst(id: string, expiresAt: number | null = null) {
	const { second } = await damagedFirst(id, expiresAt);
	failing.add(link("1"));
	await fs.rename(second, `${second}.away`);
	expect(await saves.retry(id)).toBe(true);
	await run();
	await fs.rename(`${second}.away`, second);
	expect(await job(id)).toMatchObject({ save_tries: 1 });
	expect(await staged()).toHaveLength(1);
	expect(transfers).toEqual([link("0"), link("1")]);
	return second;
}

test("a temporary check error on a predecessor file during a try keeps the retained first panel", async () => {
	const second = await retainedFirst("denied");
	const opened = deniedOpen(second);
	try {
		time += 30_000;
		await run();
	} finally {
		opened.mockRestore();
	}
	expect(await job("denied")).toMatchObject({ save_tries: 2 });
	expect(await staged()).toHaveLength(1);
	time += 120_000;
	await run();
	// The retained first panel publishes beside the carried second, with no transfer again.
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await members("denied")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
	expect(await staged()).toEqual([]);
});

test("a temporary check error on a predecessor file at expiry keeps the retained first panel", async () => {
	const second = await retainedFirst("lapsed", start + 20_000);
	const opened = deniedOpen(second);
	try {
		time = start + 20_000;
		await run();
	} finally {
		opened.mockRestore();
	}
	// The failed expiry pass counts one try and waits for its backoff.
	expect(await job("lapsed")).toMatchObject({ save_tries: 2 });
	expect(await staged()).toHaveLength(1);
	time += 120_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await members("lapsed")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
	expect(await staged()).toEqual([]);
});

test("a set whose predecessor check fails keeps retention within its cap while another set retains", async () => {
	const two = orderedSetSave(2, ["image/png"], "standard");
	await series("checked", []);
	await series("other", []);
	const storage = galleryStorage(install);
	let gate: PromiseWithResolvers<void> | undefined;
	const entered = Promise.withResolvers<void>();
	const sets = createSetSave({
		storage: {
			...storage,
			// The predecessor check of the retained set waits, then fails as a permission error would.
			intactMembers: async (...args: Parameters<typeof storage.intactMembers>) => {
				if (args[0] === "checked" && gate) {
					entered.resolve();
					await gate.promise;
					throw new Error("Fixture permission error");
				}
				return storage.intactMembers(...args);
			},
		},
		verification: createSlots(1),
		transport: direct,
		transferImage: async (url) => {
			if (failing.has(url)) throw new Error("Fixture CDN reset");
			return pngs[0];
		},
		verify: verifyImage,
		signal: new AbortController().signal,
		limit: pngs[0].length,
	});
	const claim = async (id: string) => {
		const token = crypto.randomUUID();
		await install.use((db) => db.run(sql`UPDATE image_job SET save_attempt=NULL WHERE id=${id}`));
		expect(await saveIntentStore(install).claim(id, token, time)).toBeDefined();
		return token;
	};
	failing.add(link("1"));
	const delivery = { set: [{ url: link("0") }, { url: link("1") }] };
	expect(
		await sets.run("checked", await claim("checked"), two, delivery, false, () => false),
	).toEqual({ kind: "retry" });
	expect(sets.charged()).toBe(pngs[0].length);
	gate = Promise.withResolvers<void>();
	const paused = sets.run("checked", await claim("checked"), two, delivery, false, () => false);
	await entered.promise;
	// Another set verifies a member while the first one's predecessor check runs.
	expect(await sets.run("other", await claim("other"), two, delivery, false, () => false)).toEqual({
		kind: "retry",
	});
	gate.resolve();
	await expect(paused).rejects.toThrow("Fixture permission error");
	expect(sets.retained("checked")).toBe(true);
	expect(sets.charged()).toBeLessThanOrEqual(pngs[0].length);
	expect(await staged()).toHaveLength(1);
	await sets.close();
	expect(await staged()).toEqual([]);
});

test("Download again retires nothing when a copy replaces an intact file during its check", async () => {
	const { second } = await damagedFirst("swapped");
	failing.add(link("1"));
	// A byte-identical copy atomically replaces the second file after each hash.
	const original = fs.lstat;
	const statted = spyOn(fs, "lstat").mockImplementation((async (
		...args: Parameters<typeof original>
	) => {
		if (sameFile(args[0], second)) {
			await fs.copyFile(second, `${second}.copy`);
			await fs.rename(`${second}.copy`, second);
		}
		return original(...args);
	}) as typeof original);
	try {
		expect(await saves.retry("swapped")).toBe(true);
		await run();
		for (const delay of [30_000, 120_000]) {
			time += delay;
			await run();
		}
	} finally {
		statted.mockRestore();
	}
	expect(await Bun.file(second).bytes()).toEqual(new Uint8Array(pngs[1]));
	expect(transfers.filter((url) => url === link("1"))).toEqual([]);
});

test("two Refreshes during one backoff keep the newest usable link", async () => {
	failing.add(link("1"));
	await series("twice", [{ url: link("0") }, { url: link("1") }]);
	await run();
	expect(await job("twice")).toMatchObject({ save_tries: 1 });
	// The first Refresh replaces the second panel's link; the next reads no usable link for it.
	saves.deliver("twice", { set: [{ url: link("0") }, { url: link("2") }] });
	saves.deliver("twice", { set: [{ url: link("0") }, { url: null }] });
	await saves.idle();
	time += 30_000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("2")]);
	expect(await members("twice")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
});
