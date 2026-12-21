// Automatic Save of an ordered set: member outcomes, retention between tries, expiry and the
// URL policy (multi-output image sets spec, "Member outcomes", "Expiry", "Between tries").
import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { readdir, rm } from "node:fs/promises";
import { basename } from "node:path";
import { sql } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referenceGif, referencePng } from "../../../../../tests/fixtures/reference-image";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { largeProfile, standardProfile } from "../../../shared/gallery/limits";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import type { InstallationTransaction, StudioDatabase } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { SetEntry } from "../../providers/image-job";
import { summarizeJob } from "../jobs/summary";
import { createJobTracking, type SaveRead } from "../jobs/tracking";
import { freeSpaceFloor } from "../media-staging/disk-space";
import { imageJobContract } from "../queue/contract";
import { videoByteLimit } from "../video-media/limits";
import { createAutoSave } from "./auto-save";
import { direct, downloadImage, type Transport } from "./download";
import { createGallery } from "./gallery";
import { memberName, memberPath } from "./image-set";
import { originalStorage } from "./original-storage";
import { pausedExport } from "./paused-export.fixture";
import { createSetSave } from "./set-save";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";
import {
	DamagedGalleryImage,
	UnsupportedGalleryFormat,
	UnsupportedGalleryImage,
	verifyImage,
} from "./verify-image";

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
							.sql.startsWith("DELETE FROM gallery_staging AS s WHERE bytes=0")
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
									.sql.includes(
										"FROM gallery_staging s WHERE s.media_position=0 ORDER BY s.position",
									)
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
		const gallery = createGallery(install);
		const copy = BigInt(videoByteLimit + small.length);
		const entry = runtimeEntry(install);
		await pausedExport(
			() => gallery.exportOriginal(id, new AbortController().signal, 1),
			async () => {
				// A full attempt remains charged through failed cleanup. Retained bytes are on disk.
				expect(entry.pendingDisk).toBe(copy + (retaining ? 0n : BigInt(full)));
				refuseUnlink = false;
				time += 30_000;
				await run();
				expect(await staged()).toEqual([]);
				expect(await charge()).toBeUndefined();
				expect(entry.pendingDisk).toBe(copy);
			},
		);
		expect(entry.pendingDisk).toBe(0n);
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

test.each(["before request", "during admission", "queued", "during status"])(
	"Retry missing positions refuses a single marked %s",
	async (state) => {
		await partial("marked");
		await saves.close();
		const binding = `original-v1:${"a".repeat(64)}`;
		const mark = () =>
			install.use((db) => db.run(sql`UPDATE image_job SET binding=${binding} WHERE id='marked'`));
		saves = createAutoSave(install, {
			now: () => time,
			readability: async () => {
				if (state === "during admission") await mark();
				return () => true;
			},
			readForSave: async (id) => {
				reads.push(id);
				if (state === "during status") await mark();
				return { kind: "delivered", delivery: { set: [{ url: link("0") }, { url: link("1") }] } };
			},
			transferImage: async (url) => {
				transfers.push(url);
				return pngs[1];
			},
		});
		if (state === "before request") await mark();
		expect(await saves.retryMissing("marked")).toBe(
			state === "queued" || state === "during status",
		);
		if (state === "queued") await mark();
		await run();
		expect(reads).toEqual(state === "during status" ? ["marked"] : []);
		expect(transfers).toEqual([]);
		expect(await saves.missingRetries()).toBeEmpty();
		expect(await galleryStagingStore(install).charges()).toEqual([]);
	},
);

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
	if (!header) throw new Error("Missing set for the expiry test.");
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
		expect(await sets.missing("renaming", token, two, header, delivery, linkExpired)).toBeNull();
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

function captureWorker(
	verification = createSlots(1),
	response?: (url: string) => Promise<Response>,
	verify = verifyImage,
	stagingBytes?: number,
) {
	return createAutoSave(install, {
		now: () => time,
		verification,
		verify,
		stagingBytes,
		readability: async () => () => true,
		captureLimits: {
			bytes: stagingBytes ?? 1024 * 1024,
			headersMs: 5000,
			stallMs: 5000,
			totalMs: 10000,
		},
		readForSave: async (id) => {
			reads.push(id);
			return { kind: "delivered", delivery: { set: deliveries.get(id) ?? [] } };
		},
		transport: {
			resolve: async () => "93.184.216.34",
			request: async (target) => {
				const url = new URL(target.pathname, link("")).href;
				transfers.push(url);
				if (response) return response(url);
				if (failing.has(url)) return new Response(null, { status: 503 });
				if (url === link("damaged")) return new Response(pngs[0].subarray(0, -1));
				return new Response(url === link("gif") ? referenceGif : pngs[url === link("0") ? 0 : 1]);
			},
		},
	});
}

async function capturing(...options: Parameters<typeof captureWorker>) {
	await saves.close();
	saves = captureWorker(...options);
	return originalStorage(install);
}
const deliveredLinks = (...names: string[]) => names.map((name) => ({ url: link(name) }));

test("set capture keeps unsupported originals beside verified previews and preserves delivery positions", async () => {
	const originals = await capturing();
	await series("mixed", [...deliveredLinks("gif", "1"), null, { failed: true }], null, 4);
	await run();
	expect(await originals.list("mixed")).toMatchObject([
		{ position: 1, classification: "unsupported", reason: "format" },
		{ position: 2, classification: "verified" },
	]);
	expect(await members("mixed")).toMatchObject([
		{ position: 1, state: "refused", reason: "mime" },
		{ position: 2, state: "saved" },
		{ position: 3, state: "undelivered" },
		{ position: 4, state: "failed", reason: "provider" },
	]);
	const [first, second] = await originals.list("mixed");
	expect(await fs.readFile(first.path)).toEqual(referenceGif);
	expect(await fs.readFile(second.path)).toEqual(pngs[1]);
	expect(await createGallery(install).get("mixed")).toMatchObject({
		available: true,
		set: { delivered: 2, requested: 4, saved: 1 },
	});
	expect(transfers).toEqual([link("gif"), link("1")]);
	expect(await staged()).toEqual([]);
});

test("set capture with no preview retains every original and ordered outcome through restart", async () => {
	const originals = await capturing();
	await series("zero", [...deliveredLinks("gif", "gif"), { url: null }], null, 3);
	await run();
	await saves.close();
	await originals.recover();
	await capturing();
	await run();
	expect(await originals.list("zero")).toMatchObject([
		{ position: 1, classification: "unsupported" },
		{ position: 2, classification: "unsupported" },
	]);
	expect(JSON.parse((await job("zero"))?.save_outcome ?? "null")).toMatchObject({
		requested: 3,
		delivered: 3,
		saved: 0,
		members: [
			{ position: 1, state: "refused" },
			{ position: 2, state: "refused" },
			{ position: 3, state: "unavailable", reason: "link" },
		],
	});
	expect(await members("zero")).toBeUndefined();
	expect(transfers).toEqual([link("gif"), link("gif")]);
	expect(reads).toEqual(["zero"]);
});

async function captureWithOneImageAllowance() {
	const reservations: number[] = [];
	const originals = await capturing(
		undefined,
		async (url) => {
			const [charge] = await galleryStagingStore(install).charged();
			reservations.push(charge.bytes);
			if (failing.has(url)) return new Response(null, { status: 503 });
			return new Response(url === link("damaged") ? referencePng.subarray(0, -1) : referencePng);
		},
		undefined,
		100,
	);
	return { originals, reservations };
}

test("a verified first position leaves the full staging allowance for retrying the second", async () => {
	const { originals, reservations } = await captureWithOneImageAllowance();
	failing.add(link("1"));
	await series("partial", deliveredLinks("0", "1"));
	await run();
	expect(await originals.list("partial")).toMatchObject([
		{ position: 1, classification: "verified" },
	]);
	failing.clear();
	time += 30000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("1")]);
	expect(reservations).toEqual([100, 100, 100]);
	expect(await members("partial")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "saved" },
	]);
	expect(await galleryStagingStore(install).charged()).toEqual([]);
});

test("losing a retained original cannot spend the same staging allowance twice", async () => {
	const { originals } = await captureWithOneImageAllowance();
	failing.add(link("1"));
	await series("lost", deliveredLinks("0", "1"));
	await run();
	const [first] = await originals.list("lost");
	await rm(first.path);
	failing.clear();
	time += 30000;
	await run();
	expect(transfers).toEqual([link("0"), link("1"), link("0")]);
	expect(await members("lost")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable" },
	]);
});

test("a set publishes its verified member when two replacements cannot fit staging", async () => {
	await captureWithOneImageAllowance();
	await series("tight", deliveredLinks("0", "damaged", "damaged"), null, 3);
	await run();
	expect(await job("tight")).toMatchObject({ save_tries: 1, save_due: start + 30000 });
	time += 30000;
	await run();
	expect(transfers).toEqual([link("0"), link("damaged"), link("damaged")]);
	expect(await members("tight")).toMatchObject([
		{ position: 1, state: "saved" },
		{ position: 2, state: "refused", reason: "decode" },
		{ position: 3, state: "refused", reason: "decode" },
	]);
});

test("set capture retries only damaged or interrupted members and Retry missing keeps verified names", async () => {
	const originals = await capturing();
	failing.add(link("1"));
	await series("recover", deliveredLinks("damaged", "0", "1"), null, 3);
	await run();
	expect(await originals.list("recover")).toMatchObject([
		{ position: 1, classification: "damaged" },
		{ position: 2, classification: "verified" },
	]);
	for (const delay of [30000, 120000]) {
		time += delay;
		await run();
	}
	expect(transfers).toEqual(["damaged", "0", "1", "damaged", "1", "damaged", "1"].map(link));
	expect(await members("recover")).toMatchObject([
		{ state: "refused", reason: "decode" },
		{ state: "saved" },
		{ state: "unavailable", reason: "transfer" },
	]);
	const previous = await originals.list("recover");
	// Only the third position is retryable. The damaged refusal is final.
	await captureWithOneImageAllowance();
	saves.start();
	failing.clear();
	expect(await saves.retryMissing("recover")).toBe(true);
	await saves.idle();
	expect(reads).toEqual(["recover", "recover"]);
	expect(transfers.slice(7)).toEqual([link("1")]);
	const current = await originals.list("recover");
	expect(current.map((c) => c.classification)).toEqual(["damaged", "verified", "verified"]);
	expect(current[0].revision).toBe(previous[0].revision);
	expect(current[1].revision).toBe(previous[1].revision);
	expect(await members("recover")).toMatchObject([
		{ state: "refused" },
		{ state: "saved" },
		{ state: "saved" },
	]);
});

test("set capture releases transfer slots before classification and resumes offline after expiry and key loss", async () => {
	const verification = createSlots(1);
	const release = await verification.take(new AbortController().signal);
	try {
		const originals = await capturing(verification);
		for (const id of ["a", "b", "c"]) await series(id, deliveredLinks("0", "1"), time + 100);
		saves.start();
		for (let i = 0; i < 150 && (await originals.pending()).length < 6; i++) await Bun.sleep(10);
		expect(await originals.pending()).toHaveLength(6);
		await saves.close();
		time += 200;
		await providerStore(install).remove("poyo");
		await originals.recover();
		await saveIntentStore(install).recoverCrashed(time);
		await capturing();
		await run();
		expect(await originals.pending()).toEqual([]);
		for (const id of ["a", "b", "c"])
			expect(await members(id)).toMatchObject([{ state: "saved" }, { state: "saved" }]);
		expect(reads).toHaveLength(3);
		expect(transfers).toHaveLength(6);
	} finally {
		release();
	}
});

test("set capture finalizes intact positions locally if the remaining links expire during backoff", async () => {
	const originals = await capturing();
	failing.add(link("1"));
	await series("expire", deliveredLinks("0", "1"), time + 5000);
	await run();
	expect((await job("expire"))?.save_due).toBe(time + 30000);
	time += 5000;
	await run();
	expect(await members("expire")).toMatchObject([
		{ state: "saved" },
		{ state: "unavailable", reason: "expired" },
	]);
	expect(await originals.list("expire")).toHaveLength(1);
	expect(transfers).toEqual([link("0"), link("1")]);
	expect((await job("expire"))?.save_outcome).toBeNull();
});

test("set capture preserves completed originals and blocks a later transfer after key replacement", async () => {
	const originals = await capturing(undefined, async (url) => {
		if (url === link("1"))
			await providerStore(install).save("poyo", "replacement-key", time, true, 1);
		return new Response(pngs[0]);
	});
	await series("key", deliveredLinks("0", "1", "2"), null, 3);
	await run();
	expect(await originals.list("key")).toMatchObject([{ position: 1, classification: "verified" }]);
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await members("key")).toMatchObject([
		{ state: "saved" },
		{ state: "unavailable" },
		{ state: "unavailable" },
	]);
	expect((await job("key"))?.save_attempt).toBeNull();
});

test("set capture Remove cancels the next body and retires the first position and its pending work", async () => {
	let cancelled = false;
	const started = Promise.withResolvers<void>();
	const originals = await capturing(undefined, async (url) => {
		if (url === link("0")) return new Response(pngs[0]);
		return new Response(
			new ReadableStream<Uint8Array>({
				start() {
					started.resolve();
				},
				cancel() {
					cancelled = true;
				},
			}),
		);
	});
	await series("discard", deliveredLinks("0", "1"));
	saves.start();
	await started.promise;
	expect(await originals.list("discard")).toHaveLength(1);
	expect(
		await createGallery(install, { onRemovalCommitted: saves.discard }).remove("discard"),
	).toBe(true);
	await saves.idle();
	expect(cancelled).toBe(true);
	expect(await originals.list("discard")).toEqual([]);
	expect(await job("discard")).toMatchObject({ save_hold: "removed", save_outcome: null });
	expect(
		(await readdir(directory)).filter((name) => /^(gallery-set-|original-|capture-)/.test(name)),
	).toEqual([]);
});

test("set capture Retry missing cannot replace a revision when links expire during publication", async () => {
	await capturing();
	await series("manual", [{ url: link("0") }, { url: null }], time + 1000);
	await run();
	const before = await galleryStorage(install).setHeader("manual");
	deliveries.set("manual", deliveredLinks("0", "1"));
	const linkFile = fs.link;
	using _link = spyOn(fs, "link").mockImplementation(async (source, path) => {
		await linkFile(source, path);
		if (String(path).includes("gallery-set-")) time += 1000;
	});
	expect(await saves.retryMissing("manual")).toBe(true);
	await saves.idle();
	expect(transfers).toEqual([link("0"), link("1")]);
	expect(await galleryStorage(install).setHeader("manual")).toEqual(before);
	expect((await job("manual"))?.save_outcome).toBeNull();
});

test("set capture reports complete unsupported originals as such, with every position represented in Jobs", async () => {
	await capturing();
	await series("unsupported", deliveredLinks("gif", "gif"));
	await run();
	const retained = await job("unsupported");
	if (!retained) throw new Error("Missing completed set");
	expect(summarizeJob(retained, true, time)).toMatchObject({
		library: "unsupported",
		set: {
			saved: 0,
			delivered: 2,
			members: [
				{ position: 1, state: "refused" },
				{ position: 2, state: "refused" },
			],
		},
	});
	expect(retained.save_tries).toBe(0);
	expect(await saves.retry("unsupported")).toBe(false);
});

test("set capture keeps a paused recovery read pending until Refresh resumes the missing position", async () => {
	await capturing();
	failing.add(link("1"));
	await series("paused", deliveredLinks("0", "1"));
	await run();
	const pending = await job("paused");
	expect(pending).toMatchObject({ save_tries: 1, save_due: start + 30000 });
	await saves.close();
	time += 30000;
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async (id) => {
			reads.push(id);
			await install.use((db) =>
				db.run(sql`UPDATE image_job SET pause_reason='status-size' WHERE id=${id}`),
			);
			return { kind: "paused", note: "status-size" };
		},
		captureLimits: { bytes: 1024, headersMs: 1000, stallMs: 1000, totalMs: 1000 },
	});
	await run();
	await capturing();
	await run();
	const paused = await job("paused");
	expect(paused).toMatchObject({
		save_attempt: null,
		save_due: pending?.save_due,
		save_tries: 1,
		save_outcome: pending?.save_outcome,
		pause_reason: "status-size",
	});
	expect(await members("paused")).toBeUndefined();
	const jobs = imageJobStore(install);
	const reserved = await jobs.reserveRead("paused", "refresh", () => time, 5000, false);
	if (!reserved) throw new Error("Could not reserve Refresh.");
	const refreshed = await jobs.recordStatus(reserved, "refresh", time, {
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
	expect(refreshed?.resumed).toBe(true);
	saves.deliver("paused", { set: deliveredLinks("0", "2") });
	await saves.idle();
	expect(await members("paused")).toMatchObject([{ state: "saved" }, { state: "saved" }]);
	expect(transfers).toEqual(["0", "1", "2"].map(link));
	expect(reads).toEqual(["paused", "paused"]);
});

test("discard during the last capture cannot restore the delivery for a deferred set", async () => {
	await capturing();
	const id = "discard-link";
	failing.add(link("0"));
	await series(id, deliveredLinks("0", "1"));
	// Cancel after transfer, while the last member's private file is being committed.
	const publish = fs.link;
	{
		using _publish = spyOn(fs, "link").mockImplementationOnce(async (source, path) => {
			await saves.discard(id);
			await publish(source, path);
		});
		await run();
	}
	expect(await job(id)).toMatchObject({ save_tries: 1, save_due: time + 30000 });
	time += 30000;
	deliveries.set(id, deliveredLinks("2", "1"));
	await run();
	expect(reads).toEqual([id, id]);
	expect(transfers).toEqual([link("0"), link("1"), link("2")]);
});

test("expiry after a deferred set claim preserves the previous report without another try", async () => {
	await capturing();
	const id = "claimed";
	const expires = time + 30001;
	failing.add(link("1"));
	await series(id, [{ failed: true }, { url: link("1") }], expires);
	await run();
	expect(await job(id)).toMatchObject({ save_tries: 1, save_due: expires - 1 });
	time = expires - 1;
	const db = await install.use(async (db) => db);
	const transaction = db.transaction.bind(db);
	using _commit = spyOn(db, "transaction").mockImplementation((work, options) =>
		transaction(async (tx) => {
			const result = await work(tx);
			if (await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND save_attempt IS NOT NULL`))
				time = expires;
			return result;
		}, options),
	);
	await run();
	const row = await job(id);
	expect(row).toMatchObject({ save_tries: 1, save_due: null, save_hold: "failed" });
	expect(JSON.parse(row?.save_outcome ?? "null")).toMatchObject({
		members: [{ reason: "provider" }, { reason: "expired" }],
	});
	expect(transfers).toEqual([link("1")]);
	expect(reads).toEqual([id]);
});

test("expiry between the local and download scans still publishes a deferred set", async () => {
	await capturing();
	failing.add(link("1"));
	const expires = time + 30001;
	await series("boundary", deliveredLinks("0", "1"), expires);
	await run();
	await saves.close();
	time = expires - 1;
	saves = createAutoSave(install, {
		now: () => Math.min(time++, expires),
		readability: async () => () => true,
		readForSave: async () => {
			throw new Error("Expired set attempted a provider read");
		},
		captureLimits: { bytes: 1024, headersMs: 1000, stallMs: 1000, totalMs: 1000 },
	});
	saves.start();
	await saves.idle();
	expect(await members("boundary")).toMatchObject([
		{ state: "saved" },
		{ state: "unavailable", reason: "expired" },
	]);
	expect(transfers).toEqual([link("0"), link("1")]);
});

test("set capture waits through a status-size pause in backoff but settles on expiry without another try", async () => {
	await capturing(undefined, async () => {
		// A concurrent Refresh pauses reads before the failed transfer enters backoff.
		await install.use((db) =>
			db.run(sql`UPDATE image_job SET pause_reason='status-size' WHERE id='expired'`),
		);
		return new Response(null, { status: 503 });
	});
	await series("expired", [{ failed: true }, { url: link("1") }], time + 5000);
	await run();
	expect(await job("expired")).toMatchObject({ save_due: start + 30000, save_tries: 1 });
	time += 5000;
	await run();
	const row = await job("expired");
	expect(row).toMatchObject({ save_due: null, save_tries: 1, save_hold: "failed" });
	expect(JSON.parse(row?.save_outcome ?? "null")).toMatchObject({
		members: [{ reason: "provider" }, { reason: "expired" }],
	});
	expect(transfers).toEqual([link("1")]);
	expect(reads).toEqual(["expired"]);
});

test("set capture keeps previously verified positions if a recovery read finds no links", async () => {
	const originals = await capturing();
	failing.add(link("1"));
	await series("read", deliveredLinks("0", "1"));
	await run();
	await saves.close();
	time += 30000;
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => true,
		readForSave: async () => ({ kind: "failed" }),
		captureLimits: { bytes: 1024, headersMs: 1000, stallMs: 1000, totalMs: 1000 },
	});
	await run();
	expect(await members("read")).toMatchObject([{ state: "saved" }, { state: "unavailable" }]);
	expect(await originals.list("read")).toHaveLength(1);
	expect((await job("read"))?.save_due).toBeNull();
});

test("set capture never seeds a verified preview from an original swapped during publication", async () => {
	const originals = await capturing();
	const actualLink = fs.link;
	let replaced = false;
	using _link = spyOn(fs, "link").mockImplementation(async (source, path) => {
		if (!replaced && String(path).includes("gallery-set-")) {
			replaced = true;
			await fs.rename(source, `${String(source)}.moved`);
			await fs.writeFile(source, Buffer.alloc(pngs[0].length));
		}
		await actualLink(source, path);
	});
	await series("race", deliveredLinks("0", "1"));
	await run();
	expect(replaced).toBe(true);
	expect(await members("race")).toBeUndefined();
	expect((await originals.get("race", 1))?.available).toBe(0);
	expect((await readdir(directory)).filter((name) => name.startsWith("gallery-set-"))).toEqual([]);
});

test("set capture stops on disk pressure, reports space, and retries just the unsaved body", async () => {
	const actual = disk.statfsSync(directory, { bigint: true });
	const space = spyOn(disk, "statfsSync");
	try {
		const originals = await capturing(undefined, async (url) => {
			if (url === link("1")) space.mockReturnValue({ ...actual, bavail: 0n });
			return new Response(pngs[0]);
		});
		await series("space", deliveredLinks("0", "1", "2"), null, 3);
		await run();
		expect(await members("space")).toMatchObject([
			{ state: "saved" },
			{ state: "unavailable" },
			{ state: "unavailable" },
		]);
		expect((await job("space"))?.save_outcome).toBe('{"reason":"disk"}');
		expect(transfers).toEqual([link("0"), link("1")]);
		const first = (await originals.get("space", 1))?.revision;
		space.mockRestore();
		await capturing();
		saves.start();
		expect(await saves.retryMissing("space")).toBe(true);
		await saves.idle();
		expect(transfers.slice(2)).toEqual([link("1"), link("2")]);
		expect((await originals.get("space", 1))?.revision).toBe(first);
		expect((await job("space"))?.save_outcome).toBeNull();
	} finally {
		space.mockRestore();
	}
});

test.each(["automatic", "missing"] as const)(
	"set capture retains a disk hold and cleanup ownership on a failed %s write",
	async (mode) => {
		const originals = await capturing();
		const id = "quota";
		const missing = mode === "missing";
		await series(
			id,
			missing ? [{ url: link("0") }, { url: null }, { url: null }] : deliveredLinks("0", "1", "2"),
			null,
			3,
		);
		if (missing) {
			await run();
			deliveries.set(id, deliveredLinks("0", "1", "2"));
		}
		const { open, rm: unlink } = fs;
		{
			using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
				const file = await open(path, flags, mode);
				if (transfers.length === 2 && String(path).endsWith(".part") && flags === "wx")
					spyOn(file, "writeFile").mockRejectedValueOnce(
						Object.assign(new Error("quota"), { code: "EDQUOT" }),
					);
				return file;
			});
			using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				if (transfers.length === 2 && String(path).endsWith(".part")) throw new Error("busy");
				return unlink(path, options);
			});
			if (missing) expect(await saves.retryMissing(id)).toBe(true);
			await run();
			expect(runtimeEntry(install).pendingDisk).toBeGreaterThan(0n);
			expect(await galleryStagingStore(install).charged()).toHaveLength(1);
			expect(await job(id)).toMatchObject({
				save_outcome: '{"reason":"disk"}',
				save_due: null,
				save_tries: 0,
			});
			expect(await members(id)).toMatchObject([
				{ state: "saved" },
				{ state: "unavailable" },
				{ state: "unavailable" },
			]);
			time += 120000;
			await run();
		}
		await run();
		expect(transfers).toEqual([link("0"), link("1")]);
		expect(await originals.list(id)).toMatchObject([{ position: 1, classification: "verified" }]);
		expect(runtimeEntry(install).pendingDisk).toBe(0n);
		expect(await galleryStagingStore(install).charged()).toEqual([]);
		expect((await readdir(directory)).filter((name) => name.endsWith(".part"))).toEqual([]);
		expect(await saves.retryMissing(id)).toBe(true);
		await saves.idle();
		expect(transfers.slice(2)).toEqual([link("1"), link("2")]);
		expect((await job(id))?.save_outcome).toBeNull();
	},
);

test("a quota error that first appears during set cleanup prevents automatic retransfer", async () => {
	await capturing(
		undefined,
		async () =>
			new Response(pngs[0], {
				headers: { "content-length": String(pngs[0].length + 1) },
			}),
	);
	await series("late", deliveredLinks("0", "1"));
	const unlink = fs.rm;
	{
		let failure = new Error("busy");
		using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).endsWith(".part")) throw failure;
			return unlink(path, options);
		});
		await run();
		expect(runtimeEntry(install).pendingDisk).toBe(1n);
		failure = Object.assign(new Error("quota"), { code: "EDQUOT" });
		await run();
	}
	time += 120000;
	await run();
	expect(runtimeEntry(install).pendingDisk).toBe(0n);
	expect(transfers).toEqual([link("0")]);
	const row = await job("late");
	expect(row).toMatchObject({ save_hold: "failed", save_due: null, save_tries: 0 });
	if (row) expect(summarizeJob(row, true, time)).toMatchObject({ diskFull: true, retryable: true });
});

test("set capture stops before later members if the first private link exhausts disk", async () => {
	const originals = await capturing();
	await series("link", deliveredLinks("0", "1"));
	using _quota = spyOn(fs, "link").mockRejectedValueOnce(
		Object.assign(new Error("full"), { code: "ENOSPC" }),
	);
	await run();
	time += 120000;
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await originals.list("link")).toEqual([]);
	const state = await job("link");
	expect(state).toMatchObject({ save_hold: "failed", save_due: null, save_tries: 0 });
	expect(JSON.parse(state?.save_outcome ?? "null")).toMatchObject({
		reason: "disk",
		saved: 0,
		requested: 2,
	});
});

test("set capture and Retry missing share one disk floor with a concurrent single and export", async () => {
	const held: ReadableStreamDefaultController<Uint8Array>[] = [];
	const bytes = BigInt(pngs[0].length);
	const entry = runtimeEntry(install);
	const headers = { "content-length": String(bytes) };
	const originals = await capturing(undefined, async (url) => {
		if (url !== link("held")) return new Response(pngs[0], { headers });
		return new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					held.push(controller);
				},
			}),
			{ headers },
		);
	});
	const awaitPending = async (size: bigint) => {
		for (let i = 0; i < 150 && entry.pendingDisk !== size; i++) await Bun.sleep(10);
		expect(entry.pendingDisk).toBe(size);
	};
	await single("one");
	saves.deliver("one", { url: link("held"), fallback: null });
	saves.start();
	try {
		await awaitPending(bytes);
		const stat = disk.statfsSync(directory, { bigint: true });
		const exact = { ...stat, bsize: 1n, bavail: 512n * 1024n * 1024n + 2n * bytes };
		using space = spyOn(disk, "statfsSync").mockReturnValue({
			...exact,
			bavail: exact.bavail - 1n,
		});
		space.mockReturnValueOnce(exact);
		await series("pair", deliveredLinks("0", "1"));
		saves.recheck();
		for (let i = 0; i < 150 && !(await members("pair")); i++) await Bun.sleep(10);
		expect(await members("pair")).toMatchObject([{ state: "saved" }, { state: "unavailable" }]);
		expect((await job("pair"))?.save_outcome).toBe('{"reason":"disk"}');
		space.mockReturnValue(exact);
		deliveries.set("pair", deliveredLinks("0", "held"));
		expect(await saves.retryMissing("pair")).toBe(true);
		await awaitPending(2n * bytes);
		const gallery = createGallery(install);
		const signal = new AbortController().signal;
		space.mockReturnValueOnce({ ...exact, bavail: exact.bavail + bytes - 1n });
		await expect(gallery.exportOriginal("pair", signal, 1)).rejects.toThrow("scratch full");
		space.mockReturnValue({ ...exact, bavail: exact.bavail + bytes });
		expect(await gallery.exportOriginal("pair", signal, 1)).toHaveProperty("path");
		expect(entry.pendingDisk).toBe(2n * bytes);
	} finally {
		for (const body of held) {
			body.enqueue(pngs[0]);
			body.close();
		}
	}
	await saves.idle();
	expect(await members("pair")).toMatchObject([{ state: "saved" }, { state: "saved" }]);
	expect(await originals.list("one")).toMatchObject([{ classification: "verified" }]);
	expect(entry.pendingDisk).toBe(0n);
});

test.each([0, 2])(
	"set capture resumes after repeated clean shutdown with %i tries spent",
	async (tries) => {
		await series("resume", deliveredLinks("0", "1"));
		await install.use((db) =>
			db.run(sql`UPDATE image_job SET save_tries=${tries} WHERE id='resume'`),
		);
		for (let i = 0; i < 3; i++) {
			const started = Promise.withResolvers<void>();
			await capturing(undefined, async (url) => {
				if (url === link("0")) return new Response(pngs[0]);
				return new Response(new ReadableStream<Uint8Array>({ start: () => started.resolve() }));
			});
			saves.start();
			await Promise.race([started.promise, saves.idle()]);
			await saves.close();
			expect(await job("resume")).toMatchObject({ save_tries: tries, save_attempt: null });
		}
		await capturing();
		await run();
		expect(await members("resume")).toMatchObject([{ state: "saved" }, { state: "saved" }]);
		expect(transfers).toEqual([link("0"), link("1"), link("1"), link("1"), link("1")]);
	},
);

test("set capture keeps final outcomes through a sparse recovery read", async () => {
	await capturing();
	failing.add(link("1"));
	await series(
		"sparse",
		[{ url: link("0") }, { failed: true }, { url: null }, { url: link("1") }],
		null,
		4,
	);
	await run();
	await capturing();
	time += 30000;
	failing.clear();
	deliveries.set("sparse", [null, null, null, { url: link("1") }]);
	await run();
	expect(await members("sparse")).toMatchObject([
		{ state: "saved" },
		{ state: "failed", reason: "provider" },
		{ state: "unavailable", reason: "link" },
		{ state: "saved" },
	]);
	expect(transfers).toEqual([link("0"), link("1"), link("1")]);
});

test("a shared marker between set members stops transfer and local verification", async () => {
	const originals = await capturing();
	await series("marked", deliveredLinks("0", "1"));
	await install.use((db) =>
		db.run(sql`CREATE TRIGGER mark_pair AFTER INSERT ON gallery_original
		WHEN NEW.position=1 BEGIN
			UPDATE image_job SET contract=json_set(contract,'$.kind','video-and-last-frame') WHERE id=NEW.job_id;
		END`),
	);
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await originals.list("marked")).toMatchObject([
		{ position: 1, classification: "pending" },
	]);
	expect(await members("marked")).toBeUndefined();
});

test("set capture rechecks the key between member transfers", async () => {
	const originals = await capturing();
	await series("replaced", deliveredLinks("0", "1"));
	// Change the key alongside the first committed position, before the next request.
	await install.use((db) =>
		db.run(sql`CREATE TRIGGER replace_key AFTER INSERT ON gallery_original
		WHEN NEW.position=1 BEGIN UPDATE provider_credential SET revision=revision+1 WHERE provider='poyo'; END`),
	);
	await run();
	expect(transfers).toEqual([link("0")]);
	expect(await originals.list("replaced")).toMatchObject([
		{ position: 1, classification: "verified" },
	]);
	expect(await members("replaced")).toMatchObject([{ state: "saved" }, { state: "unavailable" }]);
});

test.each(["ENOSPC", "EDQUOT"])(
	"set capture reports preview quota %s and reuses verified originals",
	async (code) => {
		const originals = await capturing();
		const id = "preview";
		const missing = code === "EDQUOT";
		await series(id, missing ? [{ url: link("0") }, { url: null }] : deliveredLinks("0", "1"));
		if (missing) {
			await run();
			deliveries.set(id, deliveredLinks("0", "1"));
		}
		const before = await galleryStorage(install).setHeader(id);
		const linkFile = fs.link;
		let attempts = 0;
		{
			using _quota = spyOn(fs, "link").mockImplementation(async (source, path) => {
				if (String(path).includes("gallery-set-") && String(path).endsWith("-2")) {
					attempts++;
					throw Object.assign(new Error("quota"), { code });
				}
				await linkFile(source, path);
			});
			if (missing) expect(await saves.retryMissing(id)).toBe(true);
			await run();
			time += 120000;
			await run();
		}
		expect(attempts).toBe(1);
		expect(await galleryStorage(install).setHeader(id)).toEqual(before);
		const row = await job(id);
		if (!row) throw new Error("Missing quota job");
		expect(row).toMatchObject({
			save_tries: 0,
			save_due: null,
			save_hold: missing ? null : "failed",
		});
		const stored = before && (await galleryStorage(install).setMembers(id, before.setAttempt));
		const summary = before && stored ? { ...before, saved: 1, members: stored } : undefined;
		expect(summarizeJob(row, true, time, before ? "saved" : null, [], summary)).toMatchObject({
			diskFull: true,
			set: { requested: 2, delivered: 2, saved: missing ? 1 : 0 },
		});
		expect(
			(await readdir(directory)).filter((name) => name.startsWith("gallery-set-")),
		).toHaveLength(missing ? 1 : 0);
		expect(await originals.list(id)).toMatchObject([
			{ classification: "verified" },
			{ classification: "verified" },
		]);
		expect(await (missing ? saves.retryMissing(id) : saves.retry(id))).toBe(true);
		await saves.idle();
		expect(await members(id)).toMatchObject([{ state: "saved" }, { state: "saved" }]);
		expect(transfers).toEqual([link("0"), link("1")]);
		expect((await job(id))?.save_outcome).toBeNull();
	},
);

test.each(["none", "one"])(
	"set capture finalizes an omitted member with %s of the remaining transfers retried",
	async (mode) => {
		const newLink = mode === "one";
		await capturing();
		failing.add(link("1"));
		failing.add(link("2"));
		await series("omitted", deliveredLinks("0", "1", "2"), null, 3);
		await run();
		expect(await job("omitted")).toMatchObject({ save_tries: 1, save_due: time + 30000 });
		await capturing();
		time += 30000;
		failing.clear();
		deliveries.set(
			"omitted",
			newLink ? [{ url: link("0") }, null, { url: link("2") }] : deliveredLinks("0"),
		);
		await run();
		expect(await members("omitted")).toMatchObject([
			{ state: "saved" },
			{ state: "unavailable", reason: "transfer" },
			newLink ? { state: "saved" } : { state: "unavailable", reason: "transfer" },
		]);
		expect(transfers).toEqual(["0", "1", "2", ...(newLink ? ["2"] : [])].map(link));
		expect(await job("omitted")).toMatchObject({ save_due: null, save_outcome: null });
	},
);

test("set capture spends no extra try if recovery omits every failed transfer without a preview", async () => {
	await capturing();
	failing.add(link("1"));
	await series("empty", [{ failed: true }, { url: link("1") }]);
	await run();
	await capturing();
	time += 30000;
	deliveries.set("empty", []);
	await run();
	const row = await job("empty");
	expect(row).toMatchObject({ save_tries: 1, save_due: null, save_hold: "failed" });
	expect(JSON.parse(row?.save_outcome ?? "null")).toMatchObject({
		saved: 0,
		delivered: 1,
		members: [
			{ state: "failed", reason: "provider" },
			{ state: "unavailable", reason: "transfer" },
		],
	});
	expect(transfers).toEqual([link("1")]);
});

test("set capture charges no try if links expire while stopped before the first capture", async () => {
	const started = Promise.withResolvers<void>();
	await capturing(
		undefined,
		async () => new Response(new ReadableStream<Uint8Array>({ start: () => started.resolve() })),
	);
	await series("stopped", deliveredLinks("0", "1"), time + 1000);
	saves.start();
	await started.promise;
	await saves.close();
	time += 1000;
	await capturing();
	await run();
	const row = await job("stopped");
	expect(row).toMatchObject({ save_tries: 0, save_due: null, save_hold: "failed" });
	expect(JSON.parse(row?.save_outcome ?? "null")).toMatchObject({
		saved: 0,
		members: [{ reason: "expired" }, { reason: "expired" }],
	});
	expect(transfers).toEqual([link("0")]);
	expect(reads).toEqual(["stopped"]);
});

test.each(["initial link", "redirect"])(
	"set capture counts a policy failure during recovery only after a request (%s)",
	async (stage) => {
		await capturing();
		failing.add(link("0"));
		await series("policy", [{ url: link("0") }, null]);
		await run();
		const redirect = stage === "redirect";
		const blocked = "http://cdn.example.net/1.png";
		await capturing(undefined, async () => Response.redirect(blocked));
		deliveries.set("policy", [null, { url: redirect ? link("1") : blocked }]);
		time += 30000;
		await run();
		const row = await job("policy");
		expect(transfers).toEqual(redirect ? [link("0"), link("1")] : [link("0")]);
		if (redirect) {
			expect(row).toMatchObject({ save_tries: 2, save_due: time + 120000, save_hold: null });
		} else {
			expect(row).toMatchObject({ save_tries: 1, save_due: null, save_hold: "failed" });
			expect(JSON.parse(row?.save_outcome ?? "null")).toMatchObject({
				saved: 0,
				members: [{ reason: "transfer" }, { reason: "link" }],
			});
		}
	},
);

test.each(["missing", "automatic", "single", "busy"])(
	"shutdown settles an aborted capture after cleanup fails (%s)",
	async (mode) => {
		const id = "shutdown-quota";
		const held = link("held");
		await capturing(undefined, async (url) =>
			url === held
				? new Response(new ReadableStream<Uint8Array>(), { headers: { "content-length": "1777" } })
				: new Response(pngs[0]),
		);
		if (mode === "single" || mode === "busy") {
			await single(id);
			saves.deliver(id, { url: held, fallback: null });
		} else if (mode === "missing") {
			await series(id, [{ url: link("0") }, { url: null }]);
			await run();
			deliveries.set(id, deliveredLinks("0", "held"));
			expect(await saves.retryMissing(id)).toBe(true);
		} else await series(id, deliveredLinks("0", "held"));
		saves.start();
		const entry = runtimeEntry(install);
		for (let i = 0; i < 150 && entry.pendingDisk !== 1777n; i++) await Bun.sleep(10);
		expect(entry.pendingDisk).toBe(1777n);
		const unlink = fs.rm;
		let calls = 0;
		{
			using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				if (String(path).endsWith(".part")) {
					if (++calls === 1 || mode === "busy") throw new Error("busy");
					throw Object.assign(new Error("quota"), { code: "EDQUOT" });
				}
				return unlink(path, options);
			});
			await saves.close();
			expect(calls).toBe(2);
		}
		expect(await job(id)).toMatchObject({ save_attempt: null, save_tries: 0 });
		if (mode === "busy") {
			expect(await job(id)).toMatchObject({ save_outcome: null, save_hold: null, save_due: time });
			return;
		}
		await install.close();
		install = await openRuntimeInstallation(directory);
		await createGallery(install).recover();
		await saveIntentStore(install).recoverCrashed(time);
		saves = captureWorker();
		await run();
		expect(await job(id)).toMatchObject({
			save_attempt: null,
			save_due: null,
			save_tries: 0,
			save_outcome: '{"reason":"disk"}',
		});
		expect(transfers).toEqual(mode === "single" ? [held] : [link("0"), held]);
		expect(await galleryStagingStore(install).charged()).toEqual([]);
		expect((await readdir(directory)).filter((name) => name.endsWith(".part"))).toEqual([]);
	},
);

test.each(["full", "busy"])(
	"set capture retries a release failure locally without losing saved positions (%s)",
	async (failure) => {
		const originals = await capturing();
		const id = "release";
		const disk = failure === "full";
		if (disk) failing.add(link("1"));
		await series(id, [{ url: link("0") }, { url: disk ? link("1") : null }]);
		const db = await install.use(async (db) => db);
		const message = disk ? sql`'database or disk is full'` : sql`'database is locked'`;
		await db.run(sql`CREATE TRIGGER refuse_release BEFORE UPDATE OF save_attempt ON image_job
			WHEN OLD.id='release' AND OLD.save_attempt IS NOT NULL AND NEW.save_attempt IS NULL
				AND json_type(NEW.save_outcome,'$.captureSet')='text'
			BEGIN SELECT RAISE(ABORT, ${message}); END`);
		await run();
		expect(await job(id)).toMatchObject({
			save_tries: 0,
			save_hold: null,
			save_attempt: expect.any(String),
		});
		expect(await originals.pending()).toHaveLength(1);
		await db.run(sql`DROP TRIGGER refuse_release`);
		time += 30000;
		await run();
		expect(await originals.pending()).toEqual([]);
		expect(await members(id)).toMatchObject([
			{ state: "saved" },
			{ state: "unavailable", reason: disk ? "transfer" : "link" },
		]);
		expect(await job(id)).toMatchObject({
			save_attempt: null,
			save_due: null,
			save_tries: 0,
			save_outcome: disk ? '{"reason":"disk"}' : null,
		});
		time += 120000;
		await run();
		expect(transfers).toEqual(disk ? [link("0"), link("1")] : [link("0")]);
		expect(reads).toEqual([id]);
	},
);

test.each(["decode", "format"])(
	"set capture updates the original and the manifest after a failed recheck (%s)",
	async (reason) => {
		let checks = 0;
		const originals = await capturing(undefined, undefined, async (bytes, profile) => {
			if (bytes.equals(pngs[0]) && ++checks > 1)
				throw reason === "format" ? new UnsupportedGalleryFormat() : new DamagedGalleryImage();
			return verifyImage(bytes, profile);
		});
		failing.add(link("1"));
		await series("recheck", deliveredLinks("0", "1"));
		await run();
		const first = await originals.get("recheck", 1);
		expect(first?.classification).toBe("verified");
		time += 30000;
		failing.clear();
		await run();
		expect(await members("recheck")).toMatchObject([
			{ state: "refused", reason: reason === "format" ? "mime" : "decode" },
			{ state: "saved" },
		]);
		expect(await originals.get("recheck", 1)).toMatchObject({
			revision: first?.revision,
			classification: reason === "format" ? "unsupported" : "damaged",
			reason,
		});
		expect(transfers).toEqual([link("0"), link("1"), link("1")]);
	},
);

test.each(["EACCES", "ENOENT", "removed", "pending"])(
	"set capture retries locally after a failed recheck (%s)",
	async (mode) => {
		const originals = await capturing();
		failing.add(link("1"));
		await series("busy", deliveredLinks("0", "1"));
		await run();
		const first = await originals.get("busy", 1);
		if (!first) throw new Error("Missing first capture");
		time += 30000;
		failing.clear();
		{
			const { open } = fs;
			using stat = spyOn(fs, "lstat");
			let interrupted = false;
			using _open = spyOn(fs, "open").mockImplementation(async (...args) => {
				if (
					interrupted ||
					typeof args[0] !== "string" ||
					!basename(args[0]).startsWith("original-")
				)
					return open(...args);
				const path = mode === "pending" ? (await originals.pending())[0]?.path : first.path;
				if (path && sameFile(args[0], path)) {
					interrupted = true;
					if (mode === "removed") await rm(first.path);
					else {
						const error = Object.assign(new Error("Fixture read error"), {
							code: mode === "pending" ? "ENOENT" : mode,
						});
						// The path is absent only for this read and its immediate existence check.
						if (error.code === "ENOENT") stat.mockRejectedValueOnce(error);
						throw error;
					}
				}
				return open(...args);
			});
			await run();
			expect(interrupted).toBe(true);
		}
		expect((await originals.list("busy"))[0]).toMatchObject({
			revision: first.revision,
			classification: "verified",
		});
		if (mode === "pending") expect(await originals.pending()).toHaveLength(1);
		expect(await members("busy")).toBeUndefined();
		time += 30000;
		await run();
		if (mode === "removed") {
			expect((await originals.get("busy", 1))?.available).toBe(0);
			expect(await members("busy")).toMatchObject([{ state: "unavailable" }, { state: "saved" }]);
			expect(await saves.retryMissing("busy")).toBe(true);
			await run();
		}
		expect(await members("busy")).toMatchObject([{ state: "saved" }, { state: "saved" }]);
		expect(transfers).toEqual([
			link("0"),
			link("1"),
			link("1"),
			...(mode === "removed" ? [link("0")] : []),
		]);
	},
);

test("set capture settles locally before backoff ends when credentials no longer decrypt", async () => {
	const originals = await capturing();
	failing.add(link("1"));
	await series("unreadable", deliveredLinks("0", "1"));
	await run();
	expect(await job("unreadable")).toMatchObject({ save_due: time + 30000, expires_at: null });
	await saves.close();
	saves = createAutoSave(install, {
		now: () => time,
		readability: async () => () => false,
		readForSave: async (id) => {
			reads.push(id);
			return { kind: "failed" };
		},
		captureLimits: { bytes: 1024, headersMs: 1000, stallMs: 1000, totalMs: 1000 },
	});
	await run();
	expect(await members("unreadable")).toMatchObject([{ state: "saved" }, { state: "unavailable" }]);
	expect(await originals.list("unreadable")).toHaveLength(1);
	expect(await job("unreadable")).toMatchObject({ save_due: null, save_outcome: null });
	expect(reads).toEqual(["unreadable"]);
	expect(transfers).toEqual([link("0"), link("1")]);
});

test.each(["verified", "failed"])(
	"disk full before a set retry keeps the previous %s position and stops downloads",
	async (first) => {
		const originals = await capturing();
		const id = "retry-quota";
		const partial = first === "verified";
		failing.add(link("1"));
		await series(id, partial ? deliveredLinks("0", "1") : [{ failed: true }, { url: link("1") }]);
		await run();
		expect(await job(id)).toMatchObject({ save_tries: 1, save_due: time + 30000 });
		const original = await originals.get(id, 1);
		if (partial) expect(original?.classification).toBe("verified");

		const db = await install.use(async (db) => db);
		const dialect = new SQLiteDialect();
		const get = db.get.bind(db);
		let begins = 0;
		using _get = spyOn(db, "get").mockImplementation((async (query: Parameters<typeof get>[0]) => {
			if (
				typeof query !== "string" &&
				dialect.sqlToQuery(query.getSQL()).sql.startsWith("UPDATE image_job SET save_outcome=") &&
				++begins === 1
			)
				throw new Error("step failed: database or disk is full");
			return get(query);
		}) as typeof get);
		time += 30000;
		await run();
		time += 120000;
		await run();
		expect(begins).toBe(1);
		const outcomes = [
			partial
				? { position: 1, state: "saved" }
				: { position: 1, state: "failed", reason: "provider" },
			{ position: 2, state: "unavailable", reason: "transfer" },
		];
		const reader = createJobTracking(install, providerStore(install), { now: () => time });
		expect((await reader.detail(id))?.job).toMatchObject({
			library: partial ? "saved" : "failed",
			diskFull: true,
			set: { requested: 2, saved: partial ? 1 : 0, members: outcomes },
		});
		if (partial) {
			expect(await members(id)).toMatchObject(outcomes);
			expect((await originals.get(id, 1))?.revision).toBe(original?.revision);
		}
		expect(await job(id)).toMatchObject({
			save_attempt: null,
			save_due: null,
			save_tries: partial ? 0 : 1,
		});
		expect(transfers).toEqual(partial ? [link("0"), link("1")] : [link("1")]);
		expect(reads).toEqual([id]);
	},
);

test.each(["exact", "wait", "expire"])(
	"export preserves FIFO and the entire Retry missing positions allowance (%s)",
	async (mode) => {
		const expiry = start + 180_000;
		await single("source");
		saves.deliver("source", { url: link("0"), fallback: null });
		await run();
		await partial("missing", expiry);
		const entry = runtimeEntry(install);
		const gallery = createGallery(install);
		const size = BigInt(videoByteLimit + pngs[0].length);
		const full = 2n * BigInt(largeProfile.bytes);
		using _space = spyOn(disk, "statfsSync").mockReturnValue({
			...disk.statfsSync(directory, { bigint: true }),
			bsize: 1n,
			bavail: freeSpaceFloor + size + full - (mode === "exact" ? 0n : 1n),
		});
		let pending: bigint | undefined;
		await pausedExport(
			() => gallery.exportOriginal("source", new AbortController().signal),
			async () => {
				const realOpen = fs.open;
				using _open = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
					if (String(path).includes("/gallery-set-") && args[0] === "wx")
						pending = entry.pendingDisk;
					return realOpen(path, ...args);
				});
				expect(await saves.retryMissing("missing")).toBe(true);
				await saves.idle();
				if (mode === "exact") {
					expect(pending).toBe(size + full);
					expect(transfers).toEqual([link("1")]);
					expect(reads).toEqual(["missing"]);
				} else {
					await single("younger");
					await run();
					expect(await saves.missingRetries()).toEqual(new Set(["missing"]));
					expect(await job("younger")).toMatchObject({ save_attempt: null, save_tries: 0 });
					expect([reads, transfers]).toEqual([[], []]);
					if (mode === "expire") {
						time = expiry;
						await run();
						expect(await saves.missingRetries()).toEqual(new Set());
						expect(reads).toEqual(["younger"]);
					}
				}
				expect(entry.pendingDisk).toBe(size);
			},
		);
		await saves.idle();
		expect(entry.pendingDisk).toBe(0n);
		if (mode === "wait") expect(reads.sort()).toEqual(["missing", "younger"]);
		expect(transfers).toEqual(mode === "expire" ? [] : [link("1")]);
		expect(await members("missing")).toMatchObject([
			{ state: "saved" },
			{ state: mode === "expire" ? "unavailable" : "saved" },
		]);
	},
);
