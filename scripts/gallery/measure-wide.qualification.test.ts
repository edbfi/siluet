import { expect, test } from "bun:test";
import { join } from "node:path";
import {
	happyWanPreviewTrial,
	seedanceProPreviewTrial,
} from "../../src/lib/server/services/video-media/limits";
import { verifierProfile } from "./measure-wide";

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

test("the isolated verifier distinguishes both frozen profiles and ordinary 10 s Save", () => {
	expect(verifierProfile("wide-avc-trial")).toBe(happyWanPreviewTrial);
	expect(verifierProfile("seedance-pro-avc-trial")).toBe(seedanceProPreviewTrial);
	const control = verifierProfile("save-10");
	if (control.kind !== "save") throw new Error("Expected an ordinary Save control.");
	expect(control.bounds.presented).toBe(11);
	expect(control.bounds.video).toBe(660);
	expect(control.bounds.audio(960)).toBe(567);
	expect(control.frameAllowance).toBeUndefined();
	expect(control.c2Colour).toBeUndefined();
	expect(() => verifierProfile("unknown")).toThrow();
});
