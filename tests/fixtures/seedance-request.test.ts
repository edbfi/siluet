import { expect, test } from "bun:test";

test("the Pro fixture counts one synchronous handoff and preserves ordinary requests", async () => {
	// Binding the preload installs a permanent global property.
	const child = Bun.spawn([process.execPath, `${import.meta.dir}/seedance-handoff.ts`], {
		stderr: "pipe",
		timeout: 4000,
	});
	const [code, message] = await Promise.all([child.exited, new Response(child.stderr).text()]);
	expect(code, message).toBe(0);
});
