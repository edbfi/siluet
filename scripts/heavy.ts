// Runs heavy checks once a machine-wide slot is free, so parallel worktrees queue instead of
// exhausting memory. Each slot is a localhost port: the kernel refuses a second holder and frees
// the port when its holder exits, so no stale lock remains.
//
// Slots are shared within one network namespace, so a sandbox with its own network has its own.
//
// After `--steps`, commands separated by a literal `&&` run one at a time. Each command runs as a
// direct child in the caller's process group: Ctrl-C and a group kill reach it, and a signal sent
// to this process is forwarded to it. If this process alone is killed with SIGKILL, the running
// command keeps going.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";

const env = process.env;
const argv = Bun.argv.slice(2);
if (!argv.length)
	throw new Error("Usage: bun scripts/heavy.ts [--steps] <command> [args...] [&& <command> ...]");
const steps: string[][] = [[]];
if (argv[0] !== "--steps") steps[0] = argv;
else
	for (const arg of argv.slice(1)) {
		if (arg === "&&") steps.push([]);
		else steps[steps.length - 1].push(arg);
	}
if (steps.some((step) => !step.length)) throw new Error("Each step needs a command.");

function count(name: string, fallback: number, min: number, max: number) {
	const value = Number(env[name] || fallback);
	if (!Number.isInteger(value) || value < min || value > max)
		throw new Error(`${name} must be an integer from ${min} to ${max}.`);
	return value;
}

const gated = env.SILUET_HEAVY_HELD !== "1" && env.SILUET_HEAVY !== "off";
// Below the Linux (32768–60999) and macOS (49152–65535) ranges for outgoing connections.
const base = gated ? count("SILUET_HEAVY_PORT", 29_710, 1024, 32_767 - 16) : 0;
const slots = gated ? count("SILUET_HEAVY_SLOTS", 1, 1, 16) : 0;

function claim() {
	for (let slot = 0; slot < slots; slot++) {
		try {
			return Bun.listen({ hostname: "127.0.0.1", port: base + slot, socket: { data() {} } });
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (code !== "EADDRINUSE")
				throw new Error(
					`Can't listen on 127.0.0.1:${base + slot} (${code}). Set SILUET_HEAVY=off to skip the gate.`,
					{ cause: error },
				);
		}
	}
}

// Waiters poll without a queue order, which is fair enough for one or two slots.
let held = gated ? claim() : undefined;
if (gated && !held) {
	const ports = slots === 1 ? `port ${base}` : `ports ${base}–${base + slots - 1}`;
	console.error(
		`Waiting for a heavy-check slot (${ports} in use; \`lsof -iTCP:${base}-${base + slots - 1} -sTCP:LISTEN\` shows the holders). Set SILUET_HEAVY_SLOTS to allow more, or SILUET_HEAVY=off to skip the gate.`,
	);
	while (!held) {
		await Bun.sleep(1000);
		held = claim();
	}
}

let running: ReturnType<typeof spawn> | undefined;
let stopped: NodeJS.Signals | undefined;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
	process.on(signal, () => {
		stopped = signal;
		running?.kill(signal);
	});

let status = 0;
for (const [command, ...args] of steps) {
	if (stopped) break;
	running = spawn(command, args, { stdio: "inherit", env: { ...env, SILUET_HEAVY_HELD: "1" } });
	const [code, signal] = (await once(running, "exit")) as [number | null, NodeJS.Signals | null];
	status = signal ? 128 + (constants.signals[signal] ?? 0) : (code ?? 1);
	if (status) break;
}
held?.stop(true);
process.exit(stopped && !status ? 128 + constants.signals[stopped] : status);
