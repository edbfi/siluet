import { type ChildProcess, fork } from "node:child_process";
import { type EventEmitter, once } from "node:events";

import { fileURLToPath } from "node:url";

type Settings = Record<string, string | undefined>;
type Listener = Settings & {
	SILUET_SERVER_PORT: string;
	SILUET_SERVER_ORIGIN: string;
};
/** Runs one server process after another. */
type Launcher = {
	/** Resolves to the exit code. */
	start(env: Listener): Promise<number>;
	/** The owner wants Siluet to stop, so no other process follows. */
	readonly stopped: boolean;
	/** When a process last asked for a newer model list. */
	readonly catalogCheckedAt: number;
};

const bindCollision = 75;
/** The server locked the studio and ended, which is the only sure way to forget its key. */
const lockedCode = 76;
/**
 * Without this, libvips writes decoded pictures of more than 100 MB to $TMPDIR. It reads the value from
 * the environment that the process starts with, so setting it later has no effect.
 */
export const imageEnv = { VIPS_DISC_THRESHOLD: "1000g" };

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

function createLauncher(): Launcher {
	let child: ChildProcess | undefined;
	let stopped = false;
	let catalogCheckedAt = 0;
	// Isolate console signals. Forward each stop over IPC so the server finishes its work once,
	// whichever signal reached the launcher. The handlers stay between two processes.
	const stop = () => {
		stopped = true;
		if (child?.connected) child.send("stop", () => {});
	};
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
	return {
		async start(env) {
			child = fork(import.meta.path, ["--serve"], {
				execPath: process.execPath,
				execArgv: [],
				detached: true,
				env,
				stdio: ["ignore", "pipe", "pipe", "ipc"],
			});
			child.stdout?.pipe(process.stdout, { end: false });
			child.stderr?.pipe(process.stderr, { end: false });
			child.on("message", (message: { catalogCheckedAt?: unknown } | null) => {
				if (typeof message?.catalogCheckedAt === "number")
					catalogCheckedAt = message.catalogCheckedAt;
			});
			const [code] = await once(child, "close");
			return typeof code === "number" ? code : 1;
		},
		get stopped() {
			return stopped;
		},
		get catalogCheckedAt() {
			return catalogCheckedAt;
		},
	};
}

export async function launchStudio(
	settings: Settings,
	launcher = createLauncher(),
	selectPort: (host: string) => number | Promise<number> = availablePort,
) {
	const host = settings.SILUET_SERVER_HOST ?? "127.0.0.1";
	if (host !== "127.0.0.1" && host !== "::1") throw new Error("Use a numeric loopback host.");
	const value = settings.SILUET_SERVER_PORT ?? "3000";
	if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) throw new Error("Invalid listener port.");
	/** 0 while any free port will do. */
	let fixed = Number(value);
	for (let attempt = 0; attempt < 5; ) {
		const port = fixed || (await selectPort(host));
		const origin = new URL(`http://${host === "::1" ? "[::1]" : host}:${port}`).origin;
		if (settings.SILUET_SERVER_ORIGIN !== undefined && settings.SILUET_SERVER_ORIGIN !== origin) {
			throw new Error("The configured origin must match the loopback listener.");
		}
		// The stop may have come while the port was chosen, or between two processes.
		if (launcher.stopped) return 0;
		const code = await launcher.start({
			...settings,
			...imageEnv,
			SILUET_SERVER_HOST: host,
			SILUET_SERVER_PORT: String(port),
			SILUET_SERVER_ORIGIN: origin,
			SILUET_CATALOG_CHECKED_AT: String(launcher.catalogCheckedAt),
		});
		if (code === lockedCode) {
			// Open pages and browser keys belong to this address.
			fixed = port;
		} else if (code !== bindCollision || fixed) return code;
		else attempt++;
	}
	throw new Error("Could not bind a free loopback port.");
}

/** The server's own process, from its start until its studio is closed. */
async function serve() {
	const lifecycle: EventEmitter = process;
	let announce: (() => void) | undefined;
	let close: (() => Promise<void>) | undefined;
	lifecycle.once("siluet:ready", (callback: () => void, drain: () => Promise<void>) => {
		announce = callback;
		close = drain;
	});
	lifecycle.on("siluet:catalog-checked", (catalogCheckedAt: number) => {
		if (process.connected) process.send?.({ catalogCheckedAt });
	});
	const closeStudio = async () => {
		try {
			await close?.();
		} catch {
			console.error("Unable to close studio storage.");
		}
	};
	let serving = false;
	let stops = 0;
	let isLocked = false;
	let adapterStops = false;
	// The adapter closes the port as soon as it hears a signal. Register first, so work in progress
	// stops before it waits for open requests.
	const stopping = () => {
		adapterStops = true;
		process.off("disconnect", stop);
		lifecycle.emit("siluet:stopping");
		if (!serving) process.exit(0);
		void closeStudio();
	};
	process.on("SIGTERM", stopping);
	process.on("SIGINT", stopping);
	const stopAdapter = () => {
		if (!adapterStops) lifecycle.emit("SIGTERM", "SIGTERM");
	};
	/** Close the studio while pages can still ask how far it is, and the port only then. */
	const stop = async () => {
		process.off("disconnect", stop);
		// Only an explicit second stop may interrupt request or storage cleanup.
		if (stops++) process.exit(1);
		await closeStudio();
		stopAdapter();
	};
	process.on("message", (message) => {
		if (message === "stop") void stop();
	});
	process.once("disconnect", stop);
	lifecycle.once("siluet:locked", () => {
		isLocked = true;
		stopAdapter();
	});
	lifecycle.once("sveltekit:shutdown", async () => {
		await closeStudio();
		if (isLocked) process.exit(lockedCode);
		if (process.connected) process.disconnect?.();
	});
	await import(new URL("../build/index.js", import.meta.url).href);
	serving = true;
	announce?.();
}

if (import.meta.main) {
	// Everything the studio writes is the owner's alone. The server process inherits this.
	process.umask(0o077);
	if (process.argv[2] === "--serve") {
		try {
			process.chdir(fileURLToPath(new URL("../", import.meta.url)));
			await serve();
		} catch (error) {
			if (error instanceof Error && error.name === "DirectoryError") {
				console.error(error.message);
				process.exit(1);
			}
			if (!(error instanceof Error) || !("code" in error) || error.code !== "EADDRINUSE")
				throw error;
			console.error("The selected studio port is already in use.");
			process.exit(bindCollision);
		}
	} else {
		process.exitCode = await launchStudio(process.env);
	}
}
