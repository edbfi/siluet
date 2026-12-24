import { afterAll, expect, test } from "bun:test";

const script = `${import.meta.dir}/heavy.ts`;
const listen = (port: number) => Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });

// Every suite scans the same groups below the default slot and the outgoing
// port ranges. Reserve each group before probing its two slots so they stay
// private even while a child releases and reclaims one.
function reservePorts() {
	for (let port = 20_000; port < 28_000; port += 3) {
		let guard: ReturnType<typeof listen> | undefined;
		try {
			guard = listen(port);
			using _first = listen(port + 1);
			using _second = listen(port + 2);
			return guard;
		} catch (error) {
			guard?.stop(true);
			if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
		}
	}
	throw new Error("No local ports available for the heavy-check tests");
}
const reservations: ReturnType<typeof listen>[] = [];
afterAll(() => {
	for (const reservation of reservations) reservation.stop(true);
});

function gate(extra: Record<string, string> = {}) {
	const reservation = reservePorts();
	reservations.push(reservation);
	const port = reservation.port + 1;
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !name.startsWith("SILUET_HEAVY")),
	);
	const run = (argv: string[], more: Record<string, string> = {}) =>
		Bun.spawn(["bun", script, ...argv], {
			env: { ...env, SILUET_HEAVY_PORT: String(port), SILUET_HEAVY_SLOTS: "1", ...extra, ...more },
			stdout: "pipe",
			stderr: "pipe",
		});
	const hold = (slot = 0) => listen(port + slot);
	return { run, hold };
}
const sh = (command: string) => ["sh", "-c", command];
const text = (stream: ReadableStream<Uint8Array>) => new Response(stream).text();

test("passes the command's output and exit code through", async () => {
	const child = gate().run(sh("echo $SILUET_HEAVY_HELD; exit 3"));
	expect(await child.exited).toBe(3);
	expect(await text(child.stdout)).toBe("1\n");
});

test("runs && steps in order and stops at the first failure", async () => {
	const child = gate().run([
		"--steps",
		...sh("echo one"),
		"&&",
		...sh("exit 4"),
		"&&",
		...sh("echo three"),
	]);
	expect(await child.exited).toBe(4);
	expect(await text(child.stdout)).toBe("one\n");
});

test("waits while every slot is held and runs once one frees", async () => {
	const { run, hold } = gate();
	const holder = hold();
	try {
		const child = run(sh("echo ran"));
		await Bun.sleep(1500);
		expect(child.exitCode).toBeNull();
		holder.stop(true);
		expect(await child.exited).toBe(0);
		expect(await text(child.stdout)).toBe("ran\n");
		expect(await text(child.stderr)).toContain("Waiting for a heavy-check slot");
	} finally {
		holder.stop(true);
	}
});

test("uses a free slot when more than one is allowed", async () => {
	const { run, hold } = gate({ SILUET_HEAVY_SLOTS: "2" });
	const holder = hold();
	try {
		expect(await run(sh("true")).exited).toBe(0);
	} finally {
		holder.stop(true);
	}
});

test("a nested or disabled run skips the gate", async () => {
	const { run, hold } = gate();
	const holder = hold();
	try {
		const skips: Record<string, string>[] = [
			{ SILUET_HEAVY_HELD: "1" },
			{ SILUET_HEAVY: "off", SILUET_HEAVY_PORT: "bad" },
		];
		for (const env of skips) expect(await run(sh("true"), env).exited).toBe(0);
	} finally {
		holder.stop(true);
	}
});

test("a terminated gate stops the running step before freeing its slot", async () => {
	const { run, hold } = gate();
	const child = run(sh("echo $$; exec sleep 30"));
	const reader = child.stdout.getReader();
	const pid = Number(new TextDecoder().decode((await reader.read()).value).trim());
	child.kill("SIGTERM");
	expect(await child.exited).toBe(143);
	expect(() => process.kill(pid, 0)).toThrow();
	hold().stop(true);
});

test("passes && through untouched without --steps", async () => {
	const child = gate().run(["echo", "a", "&&", "b"]);
	expect(await child.exited).toBe(0);
	expect(await text(child.stdout)).toBe("a && b\n");
});

test("refuses an invalid slot count", async () => {
	expect(await gate({ SILUET_HEAVY_SLOTS: "0" }).run(sh("true")).exited).not.toBe(0);
});
