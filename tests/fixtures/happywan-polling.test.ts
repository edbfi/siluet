import { expect, test } from "bun:test";

test("polling requests stop on a changed preload, a non-loopback host or shutdown", async () => {
	const child = Bun.spawn([process.execPath, `${import.meta.dir}/happywan-polling-handoff.ts`], {
		stdout: "ignore",
		stderr: "pipe",
	});
	const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
	expect(error).toBe("");
	expect(code).toBe(0);
});
