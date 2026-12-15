import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerKeyFilename } from "../src/lib/server/db/provider-key";
import {
	checkPublicAssets,
	guardPublicAssets,
	ownerStorageDeny,
	refuseStorageAliases,
} from "./public-assets";

test("public assets admit regular media and exclude linked directories and owner state", async () => {
	const temp = await mkdtemp(join(tmpdir(), "siluet-assets-"));
	try {
		const assets = join(temp, "static");
		expect(() => checkPublicAssets(assets)).not.toThrow();
		await mkdir(assets);
		await writeFile(join(assets, "cover.png"), "fixture");
		expect(() => checkPublicAssets(assets)).not.toThrow();
		await symlink(temp, join(assets, "linked"));
		expect(() => checkPublicAssets(assets)).toThrow("Public assets");
		await rm(join(assets, "linked"));
		for (const name of [
			"studio.db",
			"studio.db-journal",
			"studio.db-wal",
			"owner-recovery.sqlite",
			"owner-recovery.sqlite-journal",
			"owner-recovery.sqlite.bak",
			"studio.db.bak",
			"Studio.DB-shm",
			"diagnostics.db",
			"Diagnostics.DB-wal",
			"diagnostics.db-shm",
			"diagnostics.db.bak",
			// A regex `.` stops at a line break, which file names may hold.
			"studio.db\n.bak",
			"owner-recovery.sqlite\n-journal",
			"factor\n1.key",
			providerKeyFilename,
			"factor-1.key",
			"prompts",
			"Prompts",
		]) {
			await writeFile(join(assets, name), "fixture");
			expect(() => checkPublicAssets(assets), name).toThrow("Public assets");
			await rm(join(assets, name));
		}
		await mkdir(join(assets, "diagnostics"));
		expect(() => checkPublicAssets(assets)).toThrow("Public assets");
		await rm(join(assets, "diagnostics"), { recursive: true });
		expect(() => checkPublicAssets(assets)).not.toThrow();
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

test("the dev server rechecks public files added after startup", async () => {
	const { createServer } = await import("vite");
	const root = await mkdtemp(join(tmpdir(), "siluet-dev-assets-"));
	const assets = join(root, "static");
	await mkdir(assets);
	await writeFile(join(assets, "cover.txt"), "fixture");
	const server = await createServer({
		root,
		configFile: false,
		appType: "custom",
		optimizeDeps: { noDiscovery: true },
		publicDir: assets,
		plugins: [guardPublicAssets(assets)],
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	try {
		await server.listen();
		const origin = server.resolvedUrls?.local[0];
		if (!origin) throw new Error("Missing dev server address.");
		expect(await (await fetch(new URL("cover.txt", origin))).text()).toBe("fixture");
		await writeFile(join(assets, "installation.id"), "fixture");
		expect((await fetch(new URL("installation.id", origin))).status).toBe(403);
		await rm(join(assets, "installation.id"));
		expect(await (await fetch(new URL("cover.txt", origin))).text()).toBe("fixture");
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("the dev server refuses the prompt store and still serves modules in folders named prompts", async () => {
	const { createServer } = await import("vite");
	const root = await mkdtemp(join(tmpdir(), "siluet-dev-prompts-"));
	await mkdir(join(root, "data", "prompts"), { recursive: true });
	await writeFile(join(root, "data", "prompts", "3.db"), "sentinel prompt bytes");
	await writeFile(join(root, "data", "prompts", "3.db-wal"), "sentinel prompt bytes");
	await mkdir(join(root, "src", "prompts"), { recursive: true });
	await writeFile(join(root, "src", "prompts", "notices.ts"), "export const notice = 1;\n");
	const server = await createServer({
		root,
		configFile: false,
		appType: "custom",
		optimizeDeps: { noDiscovery: true },
		server: {
			host: "127.0.0.1",
			port: 0,
			watch: null,
			hmr: false,
			fs: { deny: ownerStorageDeny },
		},
	});
	try {
		await server.listen();
		const origin = server.resolvedUrls?.local[0];
		if (!origin) throw new Error("Missing dev server address.");
		for (const path of [
			"data/prompts/3.db",
			"data/prompts/3.db-wal",
			`@fs${root}/data/prompts/3.db`,
		]) {
			const response = await fetch(new URL(path, origin));
			expect({ path, status: response.status }).toEqual({ path, status: 403 });
			expect(await response.text()).not.toContain("sentinel");
		}
		const module = await fetch(new URL("src/prompts/notices.ts", origin));
		expect(module.status).toBe(200);
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("the dev server refuses a link that reaches the prompt store under another name", async () => {
	const { createServer } = await import("vite");
	const root = await mkdtemp(join(tmpdir(), "siluet-dev-aliases-"));
	await mkdir(join(root, "data", "prompts"), { recursive: true });
	await writeFile(join(root, "data", "prompts", "3.db"), "sentinel prompt bytes");
	await writeFile(join(root, "data", "prompts", "3.db-wal"), "sentinel prompt bytes");
	await symlink(join(root, "data", "prompts"), join(root, "alias"));
	await symlink(join(root, "data", "prompts", "3.db"), join(root, "alias-file.txt"));
	await mkdir(join(root, "src", "prompts"), { recursive: true });
	await writeFile(join(root, "src", "prompts", "notices.ts"), "export const notice = 1;\n");
	await symlink(join(root, "src", "prompts"), join(root, "linked-src"));
	const server = await createServer({
		root,
		configFile: false,
		appType: "custom",
		optimizeDeps: { noDiscovery: true },
		plugins: [refuseStorageAliases()],
		server: {
			host: "127.0.0.1",
			port: 0,
			watch: null,
			hmr: false,
			fs: { deny: ownerStorageDeny },
		},
	});
	try {
		await server.listen();
		const origin = server.resolvedUrls?.local[0];
		if (!origin) throw new Error("Missing dev server address.");
		for (const path of [
			"alias/3.db",
			"alias/3.db-wal",
			"alias-file.txt",
			"alias-file.txt?raw",
			"alias/3.db?import",
			`@fs${root}/alias/3.db`,
			`@fs${root}/alias-file.txt`,
		]) {
			const response = await fetch(new URL(path, origin));
			expect({ path, status: response.status }).toEqual({ path, status: 403 });
			expect(await response.text()).not.toContain("sentinel");
		}
		// A link to a folder of modules still serves them.
		expect((await fetch(new URL("linked-src/notices.ts", origin))).status).toBe(200);
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("the dev server refuses a directory whose index file links to the prompt store", async () => {
	const { createServer } = await import("vite");
	const root = await mkdtemp(join(tmpdir(), "siluet-dev-index-"));
	const store = join(root, "data", "prompts", "3.db");
	await mkdir(join(root, "data", "prompts"), { recursive: true });
	await writeFile(store, "sentinel prompt bytes");
	await mkdir(join(root, "pub"));
	for (const name of ["index", "index.html", "index.js", "index.ts", "index.json"])
		await symlink(store, join(root, "pub", name));
	await symlink(store, join(root, "page.html"));
	await symlink(store, join(root, "module.ts"));
	await symlink(join(root, "pub"), join(root, "linked-pub"));
	const server = await createServer({
		root,
		configFile: false,
		appType: "custom",
		optimizeDeps: { noDiscovery: true },
		plugins: [refuseStorageAliases()],
		server: {
			host: "127.0.0.1",
			port: 0,
			watch: null,
			hmr: false,
			fs: { deny: ownerStorageDeny },
		},
	});
	try {
		await server.listen();
		const origin = server.resolvedUrls?.local[0];
		if (!origin) throw new Error("Missing dev server address.");
		const leaks: string[] = [];
		for (const path of [
			"pub",
			"pub/",
			"pub?import",
			"pub?raw",
			"linked-pub",
			"page",
			"module",
			"module?import",
			`@fs${root}/pub`,
			`@fs${root}/linked-pub`,
		]) {
			const response = await fetch(new URL(path, origin));
			if ((await response.text()).includes("sentinel")) leaks.push(path);
		}
		expect(leaks).toEqual([]);
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("the dev server refuses a directory it cannot list, whose index could link to the prompt store", async () => {
	const { createServer } = await import("vite");
	const root = await mkdtemp(join(tmpdir(), "siluet-dev-unlisted-"));
	const store = join(root, "data", "prompts", "3.db");
	await mkdir(join(root, "data", "prompts"), { recursive: true });
	await writeFile(store, "sentinel prompt bytes");
	await mkdir(join(root, "hidden"));
	for (const name of ["index.html", "index.js"]) await symlink(store, join(root, "hidden", name));
	// Search but not list: a named index can still be opened.
	await chmod(join(root, "hidden"), 0o311);
	const server = await createServer({
		root,
		configFile: false,
		appType: "custom",
		optimizeDeps: { noDiscovery: true },
		plugins: [refuseStorageAliases()],
		server: {
			host: "127.0.0.1",
			port: 0,
			watch: null,
			hmr: false,
			fs: { deny: ownerStorageDeny },
		},
	});
	try {
		await server.listen();
		const origin = server.resolvedUrls?.local[0];
		if (!origin) throw new Error("Missing dev server address.");
		const leaks: string[] = [];
		for (const path of ["hidden", "hidden/", "hidden?import", `@fs${root}/hidden`]) {
			const response = await fetch(new URL(path, origin));
			if ((await response.text()).includes("sentinel")) leaks.push(path);
		}
		expect(leaks).toEqual([]);
	} finally {
		await server.close();
		await chmod(join(root, "hidden"), 0o700);
		await rm(root, { recursive: true, force: true });
	}
});
