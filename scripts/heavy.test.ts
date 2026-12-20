import { expect, test } from "bun:test";

const script = `${import.meta.dir}/heavy.ts`;
let next = 41_000 + Math.floor(Math.random() * 20_000);

function gate(command: string, extra: Record<string, string> = {}) {
	const port = next;
	next += 20;
	const { CI: _ci, SILUET_HEAVY: _off, SILUET_HEAVY_HELD: _held, ...env } = process.env;
	const run = (more: Record<string, string> = {}) =>
		Bun.spawn(["bun", script, "sh", "-c", command], {
			env: { ...env, SILUET_HEAVY_PORT: String(port), ...extra, ...more },
			stdout: "pipe",
			stderr: "pipe",
		});
	const hold = (slot = 0) =>
		Bun.listen({ hostname: "127.0.0.1", port: port + slot, socket: { data() {} } });
	return { run, hold };
}

test("passes the command's output and exit code through", async () => {
	const child = gate("echo $SILUET_HEAVY_HELD; exit 3").run();
	expect(await child.exited).toBe(3);
	expect(await new Response(child.stdout).text()).toBe("1\n");
});

test("waits while every slot is held and runs once one frees", async () => {
	const { run, hold } = gate("echo ran");
	const holder = hold();
	const child = run();
	await Bun.sleep(1500);
	expect(child.exitCode).toBeNull();
	holder.stop(true);
	expect(await child.exited).toBe(0);
	expect(await new Response(child.stdout).text()).toBe("ran\n");
	expect(await new Response(child.stderr).text()).toContain("Waiting for a heavy-check slot");
});

test("uses a free slot when more than one is allowed", async () => {
	const { run, hold } = gate("echo ran", { SILUET_HEAVY_SLOTS: "2" });
	const holder = hold();
	expect(await run().exited).toBe(0);
	holder.stop(true);
});

test("a nested, CI or disabled run skips the gate", async () => {
	const { run, hold } = gate("echo ran");
	const holder = hold();
	const skips: Record<string, string>[] = [
		{ SILUET_HEAVY_HELD: "1" },
		{ CI: "true" },
		{ SILUET_HEAVY: "off" },
	];
	for (const env of skips) expect(await run(env).exited).toBe(0);
	holder.stop(true);
});

test("a terminated gate stops its command and frees the slot", async () => {
	const { run, hold } = gate("sleep 30");
	const child = run();
	const taken = async () => {
		try {
			hold().stop(true);
			return false;
		} catch {
			return true;
		}
	};
	while (!(await taken())) await Bun.sleep(50);
	child.kill("SIGTERM");
	expect(await child.exited).toBe(143);
	expect(await taken()).toBe(false);
});

test("refuses an invalid slot count", async () => {
	expect(await gate("true", { SILUET_HEAVY_SLOTS: "0" }).run().exited).not.toBe(0);
});
