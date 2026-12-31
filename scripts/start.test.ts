import { expect, test } from "bun:test";
import { once } from "node:events";
import { watch } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageEnv, launchStudio } from "./start";

type Env = Parameters<NonNullable<Parameters<typeof launchStudio>[1]>["start"]>[0];
/** A launcher whose processes end with these codes. */
function scripted(
	codes: number[],
	{ stopsAfter = Number.POSITIVE_INFINITY, catalogCheckedAt = 0 } = {},
) {
	const envs: Env[] = [];
	return {
		envs,
		origins: () => envs.map((env) => env.SILUET_SERVER_ORIGIN),
		launcher: {
			start: async (env: Env) => {
				envs.push(env);
				expect(env).toMatchObject(imageEnv);
				expect(env.SILUET_SERVER_PORT).toBe(new URL(env.SILUET_SERVER_ORIGIN).port || "80");
				return codes.shift() ?? 0;
			},
			get stopped() {
				return envs.length >= stopsAfter;
			},
			catalogCheckedAt,
		},
	};
}

test("retries a dynamic port collision with a new matching origin", async () => {
	const { launcher, origins } = scripted([75, 0]);
	const ports = [41234, 42020];
	expect(await launchStudio({ SILUET_SERVER_PORT: "0" }, launcher, () => ports.shift() ?? 0)).toBe(
		0,
	);
	expect(origins()).toEqual(["http://127.0.0.1:41234", "http://127.0.0.1:42020"]);
});

test("after a lock the next process gets the same address, however often it locks", async () => {
	const { launcher, origins, envs } = scripted([76, 76, 76, 76, 76, 76, 0], {
		catalogCheckedAt: 5,
	});
	let picked = 41234;
	expect(await launchStudio({ SILUET_SERVER_PORT: "0" }, launcher, () => picked++)).toBe(0);
	expect(new Set(origins())).toEqual(new Set(["http://127.0.0.1:41234"]));
	expect(envs).toHaveLength(7);
	expect(envs[1]?.SILUET_CATALOG_CHECKED_AT).toBe("5");
	// Another program took the port meanwhile. Pages at this address must not move to another one.
	const taken = scripted([76, 75]);
	expect(await launchStudio({ SILUET_SERVER_PORT: "0" }, taken.launcher, () => 41234)).toBe(75);
});

test("a stop during a lock, a collision or the choice of a port starts nothing more", async () => {
	const locked = scripted([76, 0], { stopsAfter: 1 });
	expect(await launchStudio({}, locked.launcher)).toBe(0);
	expect(locked.envs).toHaveLength(1);
	const collided = scripted([75, 0], { stopsAfter: 1 });
	expect(await launchStudio({ SILUET_SERVER_PORT: "0" }, collided.launcher, () => 41234)).toBe(0);
	expect(collided.envs).toHaveLength(1);
	// While the first port is chosen.
	const early = scripted([0], { stopsAfter: 0 });
	expect(await launchStudio({ SILUET_SERVER_PORT: "0" }, early.launcher, () => 41234)).toBe(0);
	expect(early.envs).toHaveLength(0);
});

test("fixed listeners keep their port and reject a mismatched origin before launch", async () => {
	const { launcher, origins } = scripted([75]);
	expect(await launchStudio({ SILUET_SERVER_HOST: "::1" }, launcher)).toBe(75);
	await expect(
		launchStudio({ SILUET_SERVER_ORIGIN: "http://127.0.0.1:3100" }, launcher),
	).rejects.toThrow("origin");
	expect(origins()).toEqual(["http://[::1]:3000"]);
});

const terminalSignals = [
	"SIGINT",
	"SIGHUP",
	"SIGKILL",
	"launcher loss during request drain",
	"second interrupt",
	"interrupt during storage close",
] as const;
test.each(terminalSignals)("server shutdown on %s", async (scenario) => {
	const root = await mkdtemp(join(tmpdir(), "siluet-interrupt-"));
	try {
		await mkdir(join(root, "scripts"));
		await mkdir(join(root, "build"));
		await copyFile(new URL("./start.ts", import.meta.url), join(root, "scripts/start.ts"));
		// Mirror the adapter's second-signal exit while the first signal drains requests.
		await writeFile(
			join(root, "build/index.js"),
			`
			const closing = ${scenario === "interrupt during storage close"};
			if (closing) process.emit("siluet:ready", () => {}, async () => {
				console.log("draining");
				await Bun.sleep(2000);
			});
			let draining = false;
			function shutdown() {
				if (draining) process.exit(1);
				draining = true;
				if (closing) return process.emit("sveltekit:shutdown");
				console.log("draining");
				const finish = async () => { await Bun.write("drained","yes"); process.exit(0); };
				if (${scenario === "launcher loss during request drain"}) process.once("disconnect", finish);
				else setTimeout(finish,200);
			}
			process.on("SIGINT",shutdown);
			process.on("SIGTERM",shutdown);
			setTimeout(()=>process.exit(2),3000);
			console.log("ready");`,
		);
		const child = Bun.spawn([process.execPath, join(root, "scripts/start.ts")], {
			cwd: root,
			detached: true,
			stdout: "pipe",
			stderr: "ignore",
		});
		const reader = child.stdout.getReader();
		const { value } = await reader.read();
		expect(new TextDecoder().decode(value).trim()).toBe("ready");
		if (scenario === "SIGKILL" || scenario === "launcher loss during request drain") {
			if (scenario !== "SIGKILL") {
				process.kill(-child.pid, "SIGINT");
				expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("draining");
			}
			const watcher = watch(root);
			try {
				const finished = once(watcher, "change", { signal: AbortSignal.timeout(2500) });
				process.kill(-child.pid, "SIGKILL");
				await child.exited;
				expect((await finished)[1]).toBe("drained");
			} finally {
				watcher.close();
			}
			return;
		}
		const force = scenario === "second interrupt" || scenario === "interrupt during storage close";
		process.kill(-child.pid, force ? "SIGINT" : scenario);
		const drained = new TextDecoder().decode((await reader.read()).value).trim();
		expect(drained).toBe("draining");
		if (force) process.kill(-child.pid, "SIGINT");
		const code = await child.exited;
		expect(code).toBe(force ? 1 : 0);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a stop reaches the studio before the adapter waits for open requests", async () => {
	const root = await mkdtemp(join(tmpdir(), "siluet-active-drain-"));
	try {
		await mkdir(join(root, "build"));
		await mkdir(join(root, "scripts"));
		await copyFile(`${import.meta.dir}/start.ts`, join(root, "scripts/start.ts"));
		// The fake adapter exits cleanly only if the studio was told first.
		await writeFile(
			join(root, "build/index.js"),
			`
			let cancelled = false;
			process.on("siluet:stopping", () => { cancelled = true; });
			process.on("SIGTERM", () => { process.exit(cancelled ? 0 : 2); });
			process.send("ready");
		`,
		);
		const ready = Promise.withResolvers<void>();
		const server = Bun.spawn([process.execPath, join(root, "scripts/start.ts"), "--serve"], {
			ipc(message) {
				if (message === "ready") ready.resolve();
			},
		});
		try {
			await ready.promise;
			server.send("stop");
			expect(await server.exited).toBe(0);
		} finally {
			server.kill();
			await server.exited;
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a lock ends the server and starts another one, and a stop during it does not", async () => {
	const root = await mkdtemp(join(tmpdir(), "siluet-lock-"));
	try {
		await mkdir(join(root, "build"));
		await mkdir(join(root, "scripts"));
		await copyFile(`${import.meta.dir}/start.ts`, join(root, "scripts/start.ts"));
		// The first server locks at once. The second does so too, and is stopped while it closes.
		await writeFile(
			join(root, "build/index.js"),
			`
			const again = await Bun.file("started").exists();
			await Bun.write("started", "yes");
			const closing = Bun.sleep(again ? 300 : 0);
			process.emit("siluet:ready", () => {}, () => closing);
			process.on("SIGTERM", () => process.emit("sveltekit:shutdown"));
			process.emit("siluet:catalog-checked", 5);
			setTimeout(async () => {
				console.log("locking " + process.env.SILUET_CATALOG_CHECKED_AT);
				await closing;
				console.log("locked");
				process.emit("siluet:locked");
			}, 50);`,
		);
		const child = Bun.spawn([process.execPath, join(root, "scripts/start.ts")], {
			detached: true,
			stdout: "pipe",
		});
		let output = "";
		for await (const part of child.stdout) {
			output += Buffer.from(part).toString();
			if (output.endsWith("locking 5\n")) process.kill(-child.pid, "SIGINT");
		}
		expect(output).toBe("locking 0\nlocked\nlocking 5\nlocked\n");
		expect(await child.exited).toBe(0);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a data directory problem is printed on its own, without a stack", async () => {
	const root = await mkdtemp(join(tmpdir(), "siluet-refusal-"));
	try {
		await mkdir(join(root, "build"));
		await mkdir(join(root, "scripts"));
		await copyFile(`${import.meta.dir}/start.ts`, join(root, "scripts/start.ts"));
		await writeFile(
			join(root, "build/index.js"),
			`throw Object.assign(new Error("Choose another directory."), { name: "DirectoryError" });`,
		);
		const child = Bun.spawnSync([process.execPath, join(root, "scripts/start.ts")], {
			// CI asks for colors, which would add codes to the text.
			env: { ...process.env, FORCE_COLOR: undefined },
		});
		expect(child.stderr.toString()).toBe("Choose another directory.\n");
		expect(child.exitCode).toBe(1);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
