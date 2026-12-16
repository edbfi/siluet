import { expect, test } from "bun:test";
import { join } from "node:path";
import { wideClips } from "../../tests/fixtures/video/wide-preview";

test.if(process.env.SILUET_WIDE_PREVIEW === "1")(
	"wide preview reports identify each pinned fixture and isolated verifier process",
	async () => {
		const script = join(import.meta.dir, "measure-wide.ts");
		const output = await Bun.$`${process.execPath} ${script}`
			.env({ ...process.env, GITHUB_STEP_SUMMARY: "" })
			.text();
		const lines = output.trim().split("\n");
		expect(lines).toHaveLength(8);
		const pids = new Set<number>();
		for (const [index, line] of lines.entries()) {
			expect(line.startsWith("GALLERY-WIDE ")).toBe(true);
			const row = JSON.parse(line.slice("GALLERY-WIDE ".length));
			const { fixture, stagesMs } = row;
			const clip = wideClips[index];
			expect(row.scenario).toBe("verifier");
			expect(row.profile).toBe("wide-avc-trial");
			expect(row.pid).toBeGreaterThan(0);
			pids.add(row.pid);
			expect(fixture).toMatchObject(clip);
			expect(stagesMs.download).toBeGreaterThan(0);
			expect(stagesMs.verify).toBeGreaterThan(0);
		}
		expect(pids.size).toBe(8);
	},
	60_000,
);
