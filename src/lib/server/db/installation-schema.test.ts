import { expect, spyOn, test } from "bun:test";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import {
	chmod,
	link,
	lstat,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import * as turso from "@tursodatabase/database";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { createDevelopmentInstallation } from "../../../../tests/fixtures/db/development-installation";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";
import { initializeSchema } from "./installation-schema";
import * as recoveryLock from "./recovery-lock";
import { currentSchema, schemaFingerprint } from "./recovery-schema";

const guidance =
	"This installation uses the old development schema. Keep its directory as a backup and choose a new empty directory to recreate the studio.";

for (const [mode, version] of [
	["startup", undefined],
	["recovery", undefined],
	["startup", "v3"],
	["recovery", "v3"],
	["startup", "v4"],
	["recovery", "v4"],
	["startup", "v5"],
	["recovery", "v5"],
] as const) {
	test(`${mode} refuses a ${version ?? "bare-UUID"} development installation before changing any file`, async () => {
		const directory = await createOwnerDirectory();
		const lock = spyOn(recoveryLock, "acquireRecoveryLock");
		const open = spyOn(turso, "connect");
		try {
			await createDevelopmentInstallation(directory, version);
			await chmod(join(directory, "studio.db"), 0o640);
			const names = (await readdir(directory)).sort();
			const paths = [directory, ...names.map((name) => join(directory, name))];
			const hashes = () =>
				Promise.all(
					names.map(async (name) =>
						new Bun.CryptoHasher("sha256")
							.update(await readFile(join(directory, name)))
							.digest("hex"),
					),
				);
			const metadata = () =>
				Promise.all(
					paths.map(async (path) => {
						const { mode, atimeNs, mtimeNs, ctimeNs } = await lstat(path, { bigint: true });
						return {
							mode,
							atimeNs: path.endsWith("installation.id") && !constants.O_NOATIME ? 0n : atimeNs,
							mtimeNs,
							ctimeNs,
						};
					}),
				);
			const beforeHashes = await hashes();
			// A read during refusal must be observable even on relatime filesystems.
			for (const path of paths) await utimes(path, 1, 2);
			const before = await metadata();
			await expect(openInstallation(directory, mode)).rejects.toThrow(new Error(guidance));
			expect(await metadata()).toEqual(before);
			expect((await readdir(directory)).sort()).toEqual(names);
			expect(await hashes()).toEqual(beforeHashes);
			expect(lock).toHaveBeenCalledTimes(0);
			expect(open).toHaveBeenCalledTimes(0);
		} finally {
			lock.mockRestore();
			open.mockRestore();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("fresh storage has a single schema, without the development history and superseded fields", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		try {
			await installation.use(async (db) => {
				expect(await db.all(sql`SELECT singleton, version FROM installation_schema`)).toEqual([
					{ singleton: 1, version: 7 },
				]);
				await expect(
					db.run(sql`UPDATE installation_schema SET version=8`).execute(),
				).rejects.toThrow();
				expect(
					await db.all(
						sql`SELECT name FROM sqlite_schema WHERE name IN ('model_access','__drizzle_migrations')`,
					),
				).toEqual([]);
				expect(
					await db.all(
						sql`SELECT name FROM pragma_table_info('image_job') WHERE name='gallery_reason'`,
					),
				).toEqual([]);
			});
		} finally {
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("prompt storage is seeded on, at revision 0, and refuses any other shape", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		try {
			await installation.use(async (db) => {
				expect(await db.all(sql`SELECT singleton, enabled, revision FROM prompt_storage`)).toEqual([
					{ singleton: 1, enabled: 1, revision: 0 },
				]);
				for (const statement of [
					"INSERT INTO prompt_storage VALUES (2,1,0)",
					"UPDATE prompt_storage SET enabled=2",
					"UPDATE prompt_storage SET revision=-1",
					"UPDATE prompt_storage SET enabled=NULL",
				])
					await expect((async () => db.run(sql.raw(statement)))()).rejects.toThrow();
			});
		} finally {
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("an initialization failure rolls back every new table and leaves existing data intact", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await db.run(sql`CREATE TABLE session (value TEXT)`);
		await db.run(sql`INSERT INTO session VALUES ('existing')`);
		await expect(initializeSchema(db, crypto.randomUUID())).rejects.toThrow();
		expect(
			await db.all(sql`SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'`),
		).toEqual([{ name: "session" }]);
		expect(await db.all(sql`SELECT value FROM session`)).toEqual([{ value: "existing" }]);
	} finally {
		await client.close();
	}
});

const corruptions = [
	["wrong schema version", "UPDATE installation_schema SET version=8"],
	["missing schema version", "DELETE FROM installation_schema"],
	["missing signing key", "DELETE FROM image_review_key"],
	["short secret", "UPDATE image_review_key SET secret=hex(zeroblob(31))"],
	["long secret", "UPDATE image_review_key SET secret=hex(zeroblob(33))"],
	["uppercase secret", "UPDATE image_review_key SET secret=replace(hex(zeroblob(32)), '0', 'A')"],
	["non-hex secret", "UPDATE image_review_key SET secret=hex(zeroblob(31)) || 'gz'"],
	["missing credential", "DELETE FROM provider_credential WHERE provider='poyo'"],
	["single credential", "DELETE FROM provider_credential WHERE provider='toapis'"],
	[
		"concatenated credential",
		"DELETE FROM provider_credential",
		"INSERT INTO provider_credential(provider) VALUES ('poyo,toapis')",
	],
	["additional credential", "INSERT INTO provider_credential(provider) VALUES ('unknown')"],
	["empty gates", "DELETE FROM provider_gate"],
	["single gate", "DELETE FROM provider_gate WHERE provider='toapis'"],
	["additional provider", "INSERT INTO provider_gate(provider) VALUES ('unknown')"],
	[
		"concatenated provider",
		"DELETE FROM provider_gate",
		"INSERT INTO provider_gate(provider) VALUES ('poyo,toapis')",
	],
	["missing owner security", "DELETE FROM owner_security"],
	["missing factor budget", "DELETE FROM factor_budget"],
	["missing media settings", "DELETE FROM media_cleaning"],
	["missing prompt setting", "DELETE FROM prompt_storage"],
	["different DDL", "DROP INDEX video_business_id"],
];

for (const [label, ...damage] of corruptions) {
	test(`startup and recovery refuse ${label} before tightening storage`, async () => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			try {
				await installation.use(async (db) => {
					await db.run(sql`INSERT INTO owner VALUES(1,'creator','fixture',0)`);
					await db.run(sql`UPDATE installation SET claimed=1`);
					await db.run(sql`PRAGMA ignore_check_constraints=ON`);
					for (const statement of damage) await db.run(sql.raw(statement));
				});
			} finally {
				await installation.close();
			}
			const path = join(directory, "studio.db");
			await chmod(path, 0o640);
			for (const mode of ["startup", "recovery"] as const) {
				await expect(openInstallation(directory, mode)).rejects.toThrow("storage");
				expect((await lstat(path)).mode & 0o777).toBe(0o640);
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const [label, marker] of [
	["wrong version", `v8\n${crypto.randomUUID()}`],
	["trailing newline", `v7\n${crypto.randomUUID()}\n`],
	["non-v4 UUID", "v7\n00000000-0000-0000-0000-000000000000"],
] as const) {
	test(`startup refuses a marker with ${label}`, async () => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			await installation.close();
			await Bun.write(join(directory, "installation.id"), marker);
			await expect(openInstallation(directory)).rejects.toThrow("storage");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("loose marker permissions give a chmod hint without modifying storage", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		await installation.close();
		const marker = join(await realpath(directory), "installation.id");
		await chmod(marker, 0o644);
		using open = spyOn(fs, "open");
		using lock = spyOn(recoveryLock, "acquireRecoveryLock");
		for (const mode of ["startup", "recovery"] as const)
			await expect(openInstallation(directory, mode)).rejects.toThrow(
				"In the data directory, run chmod 600 installation.id, then try again.",
			);
		expect(open.mock.calls.map(([path]) => path)).not.toContain(marker);
		expect(lock).toHaveBeenCalledTimes(0);
		expect((await lstat(marker)).mode & 0o777).toBe(0o644);
		await chmod(marker, 0o600);
		const reopened = await openInstallation(directory);
		try {
			expect(reopened.id).toBe(installation.id);
		} finally {
			await reopened.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a truncated marker with loose permissions gets the generic storage refusal", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		await installation.close();
		const marker = join(directory, "installation.id");
		await writeFile(marker, "v7\n");
		await chmod(marker, 0o644);
		await expect(openInstallation(directory)).rejects.toThrow(
			"Studio storage could not be verified.",
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test.each(["hard link", "symbolic link", "foreign owner"] as const)(
	"startup and recovery reject a marker with %s before opening it or locking storage",
	async (violation) => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			await installation.close();
			const marker = join(await realpath(directory), "installation.id");
			// Use the marker's length so the symlink is rejected for its type.
			const targetName = "marker-target".padEnd(39, "-");
			const target = join(directory, targetName);
			const stat = fs.lstat;
			using statSpy = spyOn(fs, "lstat");
			if (violation === "hard link") {
				await link(marker, target);
				await chmod(marker, 0o644);
			}
			if (violation === "symbolic link") {
				await rename(marker, target);
				await symlink(targetName, marker);
			}
			if (violation === "foreign owner") {
				await chmod(marker, 0o644);
				statSpy.mockImplementation(
					new Proxy<typeof stat>(stat, {
						async apply(actual, _receiver, args: Parameters<typeof stat>) {
							const info = await actual(...args);
							if (args[0] === marker) {
								const uid = typeof info.uid === "bigint" ? info.uid + 1n : info.uid + 1;
								Object.defineProperty(info, "uid", { value: uid });
							}
							return info;
						},
					}),
				);
			}
			using open = spyOn(fs, "open");
			using lock = spyOn(recoveryLock, "acquireRecoveryLock");
			for (const mode of ["startup", "recovery"] as const)
				await expect(openInstallation(directory, mode)).rejects.toThrow(
					"Studio storage could not be verified.",
				);
			expect(open.mock.calls.map(([path]) => path)).not.toContain(marker);
			expect(lock).toHaveBeenCalledTimes(0);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);

for (const [label, statement] of [
	["extra table", "CREATE TABLE schema_extra (id INTEGER PRIMARY KEY)"],
	["dropped index", "DROP INDEX video_business_id"],
	["altered table", "ALTER TABLE provider_gate RENAME TO provider_gate_changed"],
] as const) {
	test(`startup and recovery refuse an ${label}`, async () => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			await installation.use((db) => db.run(sql.raw(statement)));
			await installation.close();
			for (const mode of ["startup", "recovery"] as const)
				await expect(openInstallation(directory, mode)).rejects.toThrow("storage");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("job rows enforce operation identifiers, failure reasons, file ownership and video save limits", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		await installation.use(async (db) => {
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
				VALUES ('image','binding','toapis',1,'{}','failed','image',1),
				('clip','clip-binding','poyo',1,'{}','completed','video',1)`);
			await db.run(sql`UPDATE image_job SET video_terms='[]' WHERE id='clip'`);
			expect(await db.get(sql`SELECT contract FROM image_job WHERE id='image'`)).toEqual({
				contract: null,
			});
			for (const op of ["text-to-image", "image-layer-decomposition", "v2-edit", "a".repeat(64)])
				await db.run(sql`UPDATE image_job SET operation=${op} WHERE id='image'`);
			for (const op of [
				"",
				"a".repeat(65),
				"Text-to-image",
				"a_b",
				"a/b",
				"-edit",
				"edit-",
				"a--b",
				"a\0b",
				"é",
			])
				await expect(
					db.run(sql`UPDATE image_job SET operation=${op} WHERE id='image'`).execute(),
				).rejects.toThrow();
			await db.run(
				sql`UPDATE image_job SET failure_reason='reference_media_unreadable' WHERE id='image'`,
			);
			for (const update of [
				sql`UPDATE image_job SET failure_reason='raw-detail' WHERE id='image'`,
				sql`UPDATE image_job SET failure_reason='reference_media_unreadable' WHERE id='clip'`,
				sql`UPDATE image_job SET file_phase='claimed' WHERE id='image'`,
				sql`UPDATE image_job SET save_seconds=30 WHERE id='image'`,
			])
				await expect(db.run(update).execute()).rejects.toThrow();
			for (const limit of [0, -1, 1.5, "30s"])
				await expect(
					db.run(sql`UPDATE image_job SET save_seconds=${limit} WHERE id='clip'`).execute(),
				).rejects.toThrow();
			await db.run(sql`UPDATE image_job SET save_seconds='30' WHERE id='clip'`);
			expect(await db.get(sql`SELECT save_seconds FROM image_job WHERE id='clip'`)).toEqual({
				save_seconds: 30,
			});
		});
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("a fresh installation has the private v7 marker and fresh schema fingerprint", async () => {
	const directory = await createOwnerDirectory();
	try {
		await expect(openInstallation(directory, "recovery")).rejects.toThrow();
		expect(await readdir(directory)).toEqual([]);
		const first = await openInstallation(directory);
		try {
			expect(await readFile(join(directory, "installation.id"), "utf8")).toBe(`v7\n${first.id}`);
			expect(await first.use(schemaFingerprint)).toBe(currentSchema);
			await first.use(async (db) => {
				await db.run(sql`INSERT INTO owner VALUES(1,'creator','fixture',0)`);
				await db.run(sql`UPDATE installation SET claimed=1`);
			});
		} finally {
			await first.close();
		}
		const recovery = await openInstallation(directory, "recovery");
		try {
			expect(recovery.id).toBe(first.id);
			expect(await recovery.use(schemaFingerprint)).toBe(currentSchema);
		} finally {
			await recovery.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test.each([
	["original", "8cdf10b44997816919666e88202c03df5f35f129ad70ddbbae935cb2ea15a26c"],
	["with staging", "a7e6502e7a0243e8905c06a33d8296b5e164edc4299c18a47906c706019bc0e3"],
	["with queued retries", "4e700f58d375ac82842ee52f17805a17f1d847abffa14edaf72d1a36fc648cd6"],
] as const)(
	"stopped-service recovery accepts the %s v7 schema and startup upgrades it in place",
	async (layout, predecessor) => {
		const directory = await createOwnerDirectory();
		const expected =
			layout === "original"
				? [
						{ position: 1, job_id: "first", attempt: null, bytes: 0 },
						{ position: 2, job_id: "second", attempt: null, bytes: 0 },
						{ position: 3, job_id: "legacy-a", attempt: null, bytes: 0 },
						{ position: 4, job_id: "legacy-b", attempt: null, bytes: 0 },
						{ position: 5, job_id: "unavailable-set", attempt: null, bytes: 0 },
					]
				: [
						{ position: 5, job_id: "second", attempt: "staged-attempt", bytes: 17 },
						{ position: 9, job_id: "first", attempt: null, bytes: 0 },
					];
		if (layout === "with queued retries")
			expected.push({ position: 12, job_id: "partial-set", attempt: null, bytes: 23 });
		try {
			const first = await openInstallation(directory);
			try {
				await first.use(async (db) => {
					await db.run(sql`INSERT INTO owner VALUES(1,'creator','fixture',0)`);
					await db.run(sql`UPDATE installation SET claimed=1`);
					await db.run(sql`INSERT INTO image_job
						(id,binding,provider,revision,quote,state,model,created_at,phase_changed_at,save_due,save_tries)
						VALUES ('second','b','poyo',1,'{}','completed','seedream-5.5',1,20,20,0),
						('first','a','poyo',1,'{}','completed','seedream-5.5',2,10,40,1),
						('legacy-b','c','poyo',1,'{}','completed','seedream-5.5',25,NULL,26,0),
						('legacy-a','d','poyo',1,'{}','completed','seedream-5.5',25,NULL,27,0),
						('saved','e','poyo',1,'{}','completed','seedream-5.5',26,27,40,0),
						('unavailable-single','f','poyo',1,'{}','completed','seedream-5.5',26,27,40,0),
						('unavailable-set','g','poyo',1,'{}','completed','kling-4.0-image',26,27,40,0),
						('video-terms','h','poyo',1,'{}','completed','h3-max',26,27,40,0),
						('video-business','i','poyo',1,'{}','completed','h3-max',26,27,40,0),
						('held','j','poyo',1,'{}','completed','seedream-5.5',26,27,40,0),
						('unarmed','k','poyo',1,'{}','completed','seedream-5.5',26,27,NULL,0),
						('running','l','poyo',1,'{}','running','seedream-5.5',26,27,40,0)`);
					await db.run(sql`UPDATE image_job SET video_terms='{}' WHERE id='video-terms'`);
					await db.run(
						sql`UPDATE image_job SET business_id='fixture-video' WHERE id='video-business'`,
					);
					await db.run(sql`UPDATE image_job SET save_hold='failed' WHERE id='held'`);
					await db.run(sql`INSERT INTO gallery_image
						(job_id,state,mime,width,height,size,digest,saved_at,set_attempt,requested,delivered,profile)
						VALUES ('saved','saved','image/png',32,24,128,'fixture',27,NULL,NULL,NULL,NULL),
						('unavailable-single','unavailable','image/png',32,24,128,'fixture',27,NULL,NULL,NULL,NULL),
						('unavailable-set','unavailable','image/png',32,24,128,'fixture',27,'fixture-set',2,2,'standard')`);
					await db.run(sql`DROP TABLE gallery_layer_member`);
					await db.run(sql`DROP TABLE gallery_positioned`);
					if (layout !== "with queued retries") await db.run(sql`DROP TABLE gallery_missing_retry`);
					if (layout === "original") await db.run(sql`DROP TABLE gallery_staging`);
					else
						await db.run(sql`INSERT INTO gallery_staging (position,job_id,attempt,bytes)
						VALUES (5,'second','staged-attempt',17),(9,'first',NULL,0)`);
					if (layout === "with queued retries") {
						await db.run(sql`INSERT INTO image_job
							(id,binding,provider,revision,quote,state,model,created_at)
							VALUES ('partial-set','m','poyo',1,'{}','completed','kling-4.0-image',28)`);
						await db.run(sql`INSERT INTO gallery_image
							(job_id,state,mime,width,height,size,digest,saved_at,set_attempt,requested,delivered,profile)
							VALUES ('partial-set','saved','image/png',32,24,128,'fixture',29,'partial-attempt',2,2,'standard')`);
						await db.run(sql`INSERT INTO gallery_member (job_id,set_attempt,position,state,reason)
							VALUES ('partial-set','partial-attempt',2,'unavailable','transfer')`);
						await db.run(sql`INSERT INTO gallery_staging (position,job_id,bytes)
							VALUES (12,'partial-set',23)`);
						await db.run(sql`INSERT INTO gallery_missing_retry (job_id,revision,due)
							VALUES ('partial-set','partial-attempt',50)`);
					}
					expect(await schemaFingerprint(db)).toBe(predecessor);
				});
			} finally {
				await first.close();
			}
			const recovery = await openInstallation(directory, "recovery");
			try {
				expect(await recovery.use(schemaFingerprint)).toBe(predecessor);
			} finally {
				await recovery.close();
			}
			for (let opening = 0; opening < 2; opening++) {
				const startup = await openInstallation(directory);
				try {
					expect(startup.id).toBe(first.id);
					expect(await startup.use(schemaFingerprint)).toBe(currentSchema);
					expect(await readFile(join(directory, "installation.id"), "utf8")).toBe(`v7
${first.id}`);
					await startup.use(async (db) => {
						expect(
							await db.all(
								sql`SELECT position,job_id,attempt,bytes FROM gallery_staging ORDER BY position`,
							),
						).toEqual(expected);
						expect(
							await db.get(sql`SELECT binding,save_tries,save_due FROM image_job WHERE id='first'`),
						).toEqual({ binding: "a", save_tries: 1, save_due: 40 });
						expect(
							await db.get(sql`SELECT state,digest FROM gallery_image WHERE job_id='saved'`),
						).toEqual({ state: "saved", digest: "fixture" });
						expect(await db.all(sql`SELECT * FROM gallery_missing_retry`)).toEqual(
							layout === "with queued retries"
								? [{ job_id: "partial-set", revision: "partial-attempt", due: 50 }]
								: [],
						);
					});
				} finally {
					await startup.close();
				}
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test("a concurrent startup sees a busy initializer before the complete v7 marker becomes visible", async () => {
	const directory = await createOwnerDirectory();
	const ready = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const write = fs.writeFile;
	const pause = spyOn(fs, "writeFile").mockImplementation(async (path, data, options) => {
		if (typeof data !== "string" || !data.startsWith("v7\n")) return write(path, data, options);
		const file = await fs.open(path as string, "wx", 0o600);
		try {
			ready.resolve();
			await finish.promise;
			await file.writeFile(data);
		} finally {
			await file.close();
		}
	});
	const startup = openInstallation(directory);
	try {
		await Promise.race([
			ready.promise,
			startup.then(() => {
				throw new Error("Startup skipped the marker write.");
			}),
		]);
		await expect(openInstallation(directory)).rejects.toThrow("Studio installation is in use.");
		expect(await Bun.file(join(directory, "installation.id")).exists()).toBe(false);
	} finally {
		finish.resolve();
		await startup.then(
			(installation) => installation.close(),
			() => {},
		);
		pause.mockRestore();
		await rm(directory, { recursive: true, force: true });
	}
});

test("startup recognizes a held initialization lock after the v7 marker is published", async () => {
	const directory = await createOwnerDirectory();
	try {
		const first = await openInstallation(directory);
		await first.close();
		const stillPublishing = await recoveryLock.acquireRecoveryLock(directory, false, true);
		try {
			await expect(openInstallation(directory)).rejects.toThrow("Studio installation is in use.");
		} finally {
			stillPublishing.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("failure to publish the complete marker removes the temporary file and keeps setup closed", async () => {
	const directory = await createOwnerDirectory();
	try {
		const marker = join(await realpath(directory), "installation.id");
		let staged = "";
		using publish = spyOn(fs, "rename").mockImplementationOnce(async (source) => {
			staged = await readFile(source, "utf8");
			throw new Error("Marker rename failed");
		});
		await expect(openInstallation(directory)).rejects.toThrow("restore the installation backup");
		expect(staged).toStartWith("v7\n");
		const temporary = `${marker}.${staged.slice(3)}.tmp`;
		expect(publish.mock.calls).toEqual([[temporary, marker]]);
		await expect(lstat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
		expect((await lstat(join(directory, "studio.db"))).size).toBeGreaterThan(0);
		await expect(openInstallation(directory)).rejects.toThrow("restore the installation backup");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a marker changed after the first layout check keeps the database closed", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		await installation.close();
		const marker = join(directory, "installation.id");
		const changed = `v7\n${crypto.randomUUID()}`;
		const acquire = recoveryLock.acquireRecoveryLock;
		using lock = spyOn(recoveryLock, "acquireRecoveryLock").mockImplementationOnce(
			async (...args) => {
				const acquired = await acquire(...args);
				try {
					await writeFile(marker, changed);
					return acquired;
				} catch (error) {
					acquired.close();
					throw error;
				}
			},
		);
		using open = spyOn(turso, "connect");
		await expect(openInstallation(directory)).rejects.toThrow("Studio installation is in use.");
		expect(lock).toHaveBeenCalledTimes(1);
		expect(open).toHaveBeenCalledTimes(0);
		expect(await readFile(marker, "utf8")).toBe(changed);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("startup and recovery refuse the v5, v4, v3, v2, v1 and bare-UUID predecessors before taking the recovery lock or opening Turso", async () => {
	const current = await createOwnerDirectory();
	const predecessor = await createOwnerDirectory();
	try {
		const source = await openInstallation(current);
		const ddl = await source.use((db) =>
			db.all<{ name: string; sql: string }>(sql`SELECT name,sql FROM sqlite_schema
			WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name`),
		);
		await source.close();
		const client = await connect(join(predecessor, "studio.db"));
		try {
			const db = drizzle({ client });
			// v3 had no phase_changed_at or save_claimed_at column and no activity or tracking indexes.
			for (const entry of ddl)
				if (!entry.name.startsWith("image_job_") && !entry.name.startsWith("image_batch_"))
					await db.run(
						sql.raw(
							entry.sql
								.replace(/version=[67]/, "version=3")
								.replace(/\n\tphase_changed_at INTEGER,\n\tsave_claimed_at INTEGER,/, ""),
						),
					);
			expect(await schemaFingerprint(db)).not.toBe(currentSchema);
			await db.run(sql`INSERT INTO installation_schema VALUES (1,3)`);
		} finally {
			await client.close();
		}
		const id = crypto.randomUUID();
		const marker = join(predecessor, "installation.id");
		const database = await readFile(join(predecessor, "studio.db"));
		const lock = spyOn(recoveryLock, "acquireRecoveryLock");
		const open = spyOn(turso, "connect");
		try {
			for (const text of [`v5\n${id}`, `v4\n${id}`, `v3\n${id}`, `v2\n${id}`, `v1\n${id}`, id]) {
				await writeFile(marker, text, { mode: 0o600 });
				for (const mode of ["startup", "recovery"] as const)
					await expect(openInstallation(predecessor, mode)).rejects.toThrow(guidance);
				expect(await readFile(marker, "utf8")).toBe(text);
			}
			for (const text of [`v8\n${id}`, `v7\n${id}\n`, "x".repeat(36)]) {
				await writeFile(marker, text);
				for (const mode of ["startup", "recovery"] as const)
					await expect(openInstallation(predecessor, mode)).rejects.toThrow("storage");
			}
			expect(lock).toHaveBeenCalledTimes(0);
			expect(open).toHaveBeenCalledTimes(0);
			expect(await readFile(join(predecessor, "studio.db"))).toEqual(database);
		} finally {
			lock.mockRestore();
			open.mockRestore();
		}
	} finally {
		await rm(current, { recursive: true, force: true });
		await rm(predecessor, { recursive: true, force: true });
	}
});

test.each([
	[
		"stored prompts",
		["image_batch_activity", "image_batch_recent"],
		"7fb3c55fc83e772871ee425892dbe9efe03f219592d1573706c09dae6bd7e62b",
	],
	[
		"Activity",
		["prompt_storage"],
		"a613ebb06c60a336f36d965f97fc0a1736a08e4f8d00d4669f9a6ae66dc3b5da",
	],
] as const)(
	"startup and recovery refuse the v6 %s layout before the lock or database open",
	async (_label, omitted, fingerprint) => {
		const directory = await createOwnerDirectory();
		const source = await connect(":memory:");
		try {
			const db = drizzle({ client: source });
			const id = crypto.randomUUID();
			await initializeSchema(db, id);
			const ddl = await db.all<{ name: string; sql: string }>(sql`SELECT name,sql FROM sqlite_schema
			WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name`);
			const database = join(directory, "studio.db");
			const client = await connect(database);
			try {
				const predecessor = drizzle({ client });
				for (const entry of ddl)
					if (
						entry.name !== "gallery_staging" &&
						entry.name !== "gallery_missing_retry" &&
						entry.name !== "gallery_positioned" &&
						entry.name !== "gallery_layer_member" &&
						!omitted.some((name) => name === entry.name)
					)
						await predecessor.run(sql.raw(entry.sql.replace("version=7", "version=6")));
				expect(await schemaFingerprint(predecessor)).toBe(fingerprint);
				await predecessor.run(sql`INSERT INTO installation_schema VALUES (1,6)`);
			} finally {
				await client.close();
			}
			const marker = join(directory, "installation.id");
			const text = `v6
${id}`;
			await writeFile(marker, text, { mode: 0o600 });
			const bytes = await readFile(database);
			using lock = spyOn(recoveryLock, "acquireRecoveryLock");
			using open = spyOn(turso, "connect");
			for (const mode of ["startup", "recovery"] as const)
				await expect(openInstallation(directory, mode)).rejects.toThrow(guidance);
			expect(lock).toHaveBeenCalledTimes(0);
			expect(open).toHaveBeenCalledTimes(0);
			expect(await readFile(marker, "utf8")).toBe(text);
			expect(await readFile(database)).toEqual(bytes);
		} finally {
			await source.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
