import { fork } from "node:child_process";
import { type EventEmitter, once } from "node:events";

import { fileURLToPath } from "node:url";

type Settings = Record<string, string | undefined>;
type Listener = Settings & {
	SILUET_SERVER_PORT: string;
	SILUET_SERVER_ORIGIN: string;
};

const bindCollision = 75;

async function availablePort(hostname: string) {
	const listener = Bun.serve({
		hostname,
		port: 0,
		fetch: () => new Response(null, { status: 503 }),
	});
	const port = listener.port;
	await listener.stop(true);
	if (!port) throw new Error("Could not select a loopback port.");
	return port;
}

async function startProcess(env: Listener) {
	// Isolate console signals. Forward each stop over IPC so the server runs the
	// Bun adapter's graceful shutdown once, whichever signal reached the launcher.
	const child = fork(import.meta.path, ["--serve"], {
		execPath: process.execPath,
		execArgv: [],
		detached: true,
		env,
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	child.stdout?.pipe(process.stdout, { end: false });
	child.stderr?.pipe(process.stderr, { end: false });
	const stop = () => {
		if (child.connected) child.send("stop", () => {});
	};
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
	for (const signal of signals) process.on(signal, stop);
	try {
		const [code] = await once(child, "close");
		return typeof code === "number" ? code : 1;
	} finally {
		for (const signal of signals) process.off(signal, stop);
	}
}

export async function launchStudio(
	settings: Settings,
	start: (env: Listener) => Promise<number> = startProcess,
	selectPort: (host: string) => number | Promise<number> = availablePort,
) {
	const host = settings.SILUET_SERVER_HOST ?? "127.0.0.1";
	if (host !== "127.0.0.1" && host !== "::1") throw new Error("Use a numeric loopback host.");
	const value = settings.SILUET_SERVER_PORT ?? "3000";
	if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) throw new Error("Invalid listener port.");
	const requested = Number(value);
	for (let attempt = 0; attempt < 5; attempt++) {
		const port = requested || (await selectPort(host));
		const origin = new URL(`http://${host === "::1" ? "[::1]" : host}:${port}`).origin;
		if (settings.SILUET_SERVER_ORIGIN !== undefined && settings.SILUET_SERVER_ORIGIN !== origin) {
			throw new Error("The configured origin must match the loopback listener.");
		}
		const code = await start({
			...settings,
			// MP4 sources need 60 MB. Image and WAV staging enforce 32 MB per route.
			// The server hook keeps ordinary requests at 512 KiB.
			SILUET_SERVER_BODY_SIZE_LIMIT: "60000000",
			SILUET_SERVER_HOST: host,
			SILUET_SERVER_PORT: String(port),
			SILUET_SERVER_ORIGIN: origin,
		});
		if (code !== bindCollision || requested) return code;
	}
	throw new Error("Could not bind a free loopback port.");
}

if (import.meta.main) {
	// Keep this check inline: tests copy start.ts alone into a temporary checkout.
	// The message matches unsupportedPlatformMessage in src/lib/server/platform.ts.
	if (process.platform !== "linux" && process.platform !== "darwin") {
		console.error("Siluet runs on Linux and macOS only.");
		process.exit(1);
	}
	// Studio files are the owner's alone. The server inherits this before storage opens.
	process.umask(0o077);
	if (process.argv[2] === "--serve") {
		try {
			process.chdir(fileURLToPath(new URL("../", import.meta.url)));
			const lifecycle: EventEmitter = process;
			let announce: (() => void) | undefined;
			let close: (() => Promise<void>) | undefined;
			lifecycle.once("siluet:ready", (callback: () => void, drain: () => Promise<void>) => {
				announce = callback;
				close = drain;
			});
			// The adapter emits sveltekit:shutdown only after awaiting active requests.
			// Register first so a pending preparation is cancelled before that drain.
			let serving = false;
			const stopping = () => {
				// Only an explicit second stop may interrupt request or storage cleanup.
				process.off("disconnect", stop);
				lifecycle.emit("siluet:stopping");
				if (!serving) process.exit(0);
			};
			process.on("SIGTERM", stopping);
			process.on("SIGINT", stopping);
			const stop = () => {
				lifecycle.emit("SIGTERM", "SIGTERM");
			};
			process.on("message", (message) => {
				if (message === "stop") stop();
			});
			process.once("disconnect", stop);
			lifecycle.once("sveltekit:shutdown", async () => {
				try {
					await close?.();
				} catch {
					console.error("Unable to close studio storage.");
				} finally {
					if (process.connected) process.disconnect?.();
				}
			});
			await import(new URL("../build/index.js", import.meta.url).href);
			serving = true;
			announce?.();
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "EADDRINUSE")
				throw error;
			console.error("The selected studio port is already in use.");
			process.exit(bindCollision);
		}
	} else {
		process.exitCode = await launchStudio(process.env);
	}
}
