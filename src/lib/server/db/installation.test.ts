import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmod,
	lstat,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { unsupportedPlatformMessage } from "../platform";
import { openInstallation } from "./installation";

let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

test("an empty directory initializes once and reopens the same installation", async () => {
	const initial = await openInstallation(directory);
	expect(await initial.hasOwner()).toBe(false);
	const id = initial.id;
	await initial.close();
	const reopened = await openInstallation(directory);
	expect(reopened.id).toBe(id);
	expect(await reopened.hasOwner()).toBe(false);
	await reopened.close();
});

test.each(["studio.db", "installation.id"])(
	"an installation missing %s stays closed",
	async (file) => {
		const initial = await openInstallation(directory);
		await initial.close();
		await unlink(join(directory, file));
		await expect(openInstallation(directory)).rejects.toThrow("storage");
		await expect(readFile(join(directory, file))).rejects.toThrow();
	},
);

test("startup and recovery reject a database and marker from different installations", async () => {
	const initial = await openInstallation(directory);
	try {
		await initial.use(async (db) => {
			await db.run(sql`INSERT INTO owner VALUES(1,'creator','fixture',0)`);
			await db.run(sql`UPDATE installation SET claimed=1`);
		});
	} finally {
		await initial.close();
	}
	await writeFile(join(directory, "installation.id"), `v11\n${crypto.randomUUID()}`);
	for (const mode of ["startup", "recovery"] as const)
		await expect(openInstallation(directory, mode)).rejects.toThrow("storage");
});

test("a missing session table keeps setup closed", async () => {
	const initial = await openInstallation(directory);
	await initial.use((db) => db.run(sql`DROP TABLE session`));
	await initial.close();
	await expect(openInstallation(directory)).rejects.toThrow("storage");
});
test("a missing schema version prevents startup", async () => {
	const initial = await openInstallation(directory);
	await initial.use((db) => db.run(sql`DELETE FROM installation_schema`));
	await initial.close();
	await expect(openInstallation(directory)).rejects.toThrow("storage");
});

test("a private directory inside the studio checkout is rejected before credentials are written", async () => {
	const served = await mkdtemp(join(process.cwd(), "owner-directory-test-"));
	try {
		const alias = join(directory, "alias");
		await symlink(served, alias);
		const outward = join(served, "external");
		await symlink(directory, outward);
		for (const root of [served, alias, outward]) {
			const data = join(root, "settings");
			await expect(openInstallation(data)).rejects.toThrow("outside the studio files");
			await expect(lstat(data)).rejects.toMatchObject({ code: "ENOENT" });
			expect(await Bun.file(join(data, "installation.id")).exists()).toBe(false);
		}
	} finally {
		await rm(served, { recursive: true, force: true });
	}
});

test("a new nested installation is created 0700", async () => {
	const nested = join(directory, "siluet");
	const installation = await openInstallation(nested);
	try {
		expect((await lstat(nested)).mode & 0o777).toBe(0o700);
		expect(await installation.hasOwner()).toBe(false);
	} finally {
		await installation.close();
	}
});

test("studio storage files are private, including ones an older version left group-readable", async () => {
	const modes = async () => {
		const result: Record<string, number> = {};
		for (const name of await readdir(directory))
			result[name] = (await lstat(join(directory, name))).mode & 0o777;
		return result;
	};
	const previous = process.umask(0o002);
	try {
		const installation = await openInstallation(directory);
		await installation.close();
		const fresh = await modes();
		expect(Object.keys(fresh)).toContain("studio.db");
		expect(Object.keys(fresh)).toContain("studio.db-wal");
		for (const [name, mode] of Object.entries(fresh)) expect([name, mode]).toEqual([name, 0o600]);
		for (const name of ["studio.db", "studio.db-wal"]) await chmod(join(directory, name), 0o664);
		const reopened = await openInstallation(directory);
		await reopened.close();
		for (const [name, mode] of Object.entries(await modes()))
			expect([name, mode]).toEqual([name, 0o600]);
	} finally {
		process.umask(previous);
	}
});

test("a foreign platform is refused rather than reported as damaged storage", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	if (!platform) throw new Error("Expected process.platform.");
	Object.defineProperty(process, "platform", { ...platform, value: "freebsd" });
	try {
		await expect(openInstallation(join(directory, "siluet"))).rejects.toThrow(
			unsupportedPlatformMessage,
		);
	} finally {
		Object.defineProperty(process, "platform", platform);
	}
	await expect(lstat(join(directory, "siluet"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a claimed marker in the database requires its owner row", async () => {
	const initial = await openInstallation(directory);
	await initial.use((db) => db.run(sql`UPDATE installation SET claimed=1`));
	await initial.close();
	await expect(openInstallation(directory)).rejects.toThrow("storage");
});
test("an interrupted first initialization gives recovery guidance and stays closed", async () => {
	const marker = `v11\n${crypto.randomUUID()}`;
	await writeFile(join(directory, "installation.id"), marker, { mode: 0o600 });
	await writeFile(join(directory, "studio.db"), "");
	await expect(openInstallation(directory)).rejects.toThrow("restore the installation backup");
	expect(await readFile(join(directory, "installation.id"), "utf8")).toBe(marker);
	await expect(openInstallation(directory)).rejects.toThrow("restore the installation backup");
});

test("a damaged database stops startup with a redacted error", async () => {
	const initial = await openInstallation(directory);
	await initial.close();
	await writeFile(join(directory, "studio.db"), "unreadable database fixture");
	await expect(openInstallation(directory)).rejects.toThrow(
		"Studio storage could not be verified. Check the installation directory.",
	);
});
test("an unrelated file prevents first initialization", async () => {
	await writeFile(join(directory, "existing"), "preserve");
	await expect(openInstallation(directory)).rejects.toThrow("storage");
	expect(await Bun.file(join(directory, "installation.id")).exists()).toBe(false);
});
test("group readable storage is rejected before initialization", async () => {
	await chmod(directory, 0o750);
	await expect(openInstallation(directory)).rejects.toThrow("must be private");
	expect(await Bun.file(join(directory, "installation.id")).exists()).toBe(false);
});

test("an unrelated working directory does not become the installation's checkout", async () => {
	const entry = new URL("./installation.ts", import.meta.url).href;
	const child = Bun.spawn(
		[
			process.execPath,
			"-e",
			`const {openInstallation} = await import(${JSON.stringify(entry)}); const install = await openInstallation(process.cwd()); await install.close();`,
		],
		{ cwd: directory, stdout: "ignore", stderr: "ignore" },
	);
	expect(await child.exited).toBe(0);
});

test("directory policy errors identify a relative path without echoing it", async () => {
	await expect(openInstallation("relative/private")).rejects.toThrow(
		"An absolute data directory is required.",
	);
});
