import { expect, test } from "bun:test";
import { join } from "node:path";

test("wide qualification refuses missing source evidence before measuring any clip", async () => {
	const script = join(import.meta.dir, "measure-wide.ts");
	const result = await Bun.$`${process.execPath} ${script} --qualification`
		.env({ ...process.env, SILUET_WIDE_TREE: "", GITHUB_STEP_SUMMARY: "" })
		.quiet()
		.nothrow();
	expect(result.exitCode).not.toBe(0);
	expect(result.stderr.toString()).toContain("Missing wide measurement commit or source tree");
	expect(result.stdout.toString()).toBe("");
});
