// Runs a heavy check once a machine-wide slot is free, so parallel worktrees queue instead of
// exhausting memory. Each slot is a localhost port: the kernel refuses a second holder and frees
// the port when its holder exits, even after SIGKILL, so no stale lock can remain.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";

const env = process.env;
const [command, ...args] = Bun.argv.slice(2);
if (!command) throw new Error("Usage: bun scripts/heavy.ts <command> [args...]");

function count(name: string, fallback: number, max: number) {
	const value = Number(env[name] ?? fallback);
	if (!Number.isInteger(value) || value < 1 || value > max)
		throw new Error(`${name} must be an integer from 1 to ${max}.`);
	return value;
}

const bypass =
	env.SILUET_HEAVY_HELD === "1" || env.SILUET_HEAVY === "off" || /^(1|true)$/i.test(env.CI ?? "");
const slots = bypass ? 0 : count("SILUET_HEAVY_SLOTS", 1, 16);
const base = count("SILUET_HEAVY_PORT", 47_310, 65_535 - 16);

function claim() {
	for (let slot = 0; slot < slots; slot++) {
		try {
			return Bun.listen({ hostname: "127.0.0.1", port: base + slot, socket: { data() {} } });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
		}
	}
}

let held = slots ? claim() : undefined;
if (slots && !held) {
	const ports = slots === 1 ? `port ${base}` : `ports ${base}–${base + slots - 1}`;
	console.error(
		`Waiting for a heavy-check slot (${ports} in use). Set SILUET_HEAVY_SLOTS to allow more, or SILUET_HEAVY=off to skip the gate.`,
	);
	while (!held) {
		await Bun.sleep(1000);
		held = claim();
	}
}

// Its own process group, so a forwarded signal also reaches the commands a shell chain starts.
const child = spawn(command, args, {
	stdio: "inherit",
	detached: true,
	env: { ...env, SILUET_HEAVY_HELD: "1" },
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
	process.on(signal, () => {
		try {
			process.kill(-(child.pid as number), signal);
		} catch {}
	});
const [code, signal] = await once(child, "exit");
held?.stop(true);
process.exit(signal ? 128 + constants.signals[signal as keyof typeof constants.signals] : code);
