import { fork } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect } from "@playwright/test";

/** Start the built app as `bun run start` does, and stop it cleanly afterwards. */
export async function startStudio(
	directory: string,
	{
		build = process.cwd(),
		port = "0",
		env = {},
	}: { build?: string; port?: string; env?: Record<string, string> } = {},
) {
	const launcher = fork(resolve(build, "scripts/start.ts"), [], {
		execPath: process.execPath,
		execArgv: ["--preload", resolve("tests/browser/launcher-control.ts")],
		env: {
			...process.env,
			...env,
			// The launcher starts the server as a process of its own, which only this reaches.
			BUN_OPTIONS: `--preload=${resolve("tests/browser/outside-preload.ts")}`,
			SILUET_DATA_DIR: directory,
			SILUET_SERVER_PORT: port,
		},
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	const { stdout, stderr } = launcher;
	if (!stdout || !stderr) throw new Error("The launcher has no output.");
	let output = "";
	let token = "";
	let starts = 0;
	const listening = Promise.withResolvers<URL>();
	stderr.on("data", (chunk) => {
		output += chunk;
	});
	const lines = createInterface({ input: stdout });
	lines.on("line", (line) => {
		output += `${line}\n`;
		const address = /^Listening on (http:\/\/\S+?)\/?$/.exec(line)?.[1];
		if (address) {
			starts++;
			listening.resolve(new URL(address));
		}
		if (line.startsWith("Claim token: ")) token = line.slice("Claim token: ".length);
	});
	const closed = once(launcher, "close").then(([code]) => code as number);
	void closed.then(() => listening.reject(new Error(`The studio did not start:\n${output}`)));
	const timer = setTimeout(() => listening.reject(new Error("The studio did not start.")), 15_000);
	try {
		const { origin } = await listening.promise;
		return {
			origin,
			async claimToken() {
				await expect.poll(() => token).not.toBe("");
				return token;
			},
			/** Wait until it has locked, so that another process has taken its place. */
			async locked() {
				const before = starts;
				await expect.poll(() => starts, { timeout: 15_000 }).toBeGreaterThan(before);
			},
			async stop() {
				if (launcher.connected) launcher.send("stop", () => {});
				expect(await closed).toBe(0);
				// Nothing private or unexpected ends up in the terminal.
				expect(output).not.toContain("failed with");
			},
		};
	} finally {
		clearTimeout(timer);
	}
}
export type BuiltStudio = Awaited<ReturnType<typeof startStudio>>;
