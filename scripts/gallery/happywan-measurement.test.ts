import { expect, spyOn, test } from "bun:test";
import { happyWanClips } from "../../tests/fixtures/video/happywan";
import { checkHappyWanMeasurements, reportHappyWan } from "./happywan-measurement";

test("HappyWan requires all four verifier fixtures and three separate control measurements per runner", () => {
	const complete = [
		"verifier/16:9",
		"verifier/1:1",
		"verifier/9:16",
		"verifier/control",
		"automaticSave/control",
		"videoDelivery/control",
		"mixedDelivery/control",
	];
	expect(() => checkHappyWanMeasurements(complete)).not.toThrow();
	for (const missing of complete) {
		const rest = complete.filter((entry) => entry !== missing);
		expect(() => checkHappyWanMeasurements([...rest, rest[0]])).toThrow(missing);
	}
	for (const extra of [complete[0], "unexpected/control", ""]) {
		expect(() => checkHappyWanMeasurements([...complete, extra])).toThrow(/exactly 7/);
	}
});

test("HappyWan binds each ceiling to the measured clip and enforces the raw byte boundary", async () => {
	const summary = process.env.GITHUB_STEP_SUMMARY;
	delete process.env.GITHUB_STEP_SUMMARY;
	using log = spyOn(console, "log").mockImplementation(() => {});
	try {
		const clip = {
			...happyWanClips.control,
			bytes: 64 * 1024 * 1024,
			sha256: "a7dbfea71d66ad08f73a0211cdd34287bf940f0a6e291eb07b4e9cfeeadcb00a",
			moovBytes: 4 * 1024 * 1024,
			videoSamples: 2760,
			audioSamples: 2317,
		};
		await expect(reportHappyWan("verifier", "16:9", clip, 1, {})).rejects.toThrow(/fixture/);
		await expect(
			reportHappyWan("automaticSave", "control", { ...clip, sha256: "a".repeat(64) }, 1, {}),
		).rejects.toThrow(/fixture/);
		for (const [scenario, mib] of [
			["verifier", 128],
			["automaticSave", 288],
			["videoDelivery", 224],
			["mixedDelivery", 1344],
		] as const) {
			const bytes = mib * 1024 * 1024;
			await reportHappyWan(scenario, "control", clip, bytes, {});
			const line = log.mock.calls.at(-1)?.[0];
			expect(JSON.parse(line.slice("GALLERY-HAPPYWAN ".length))).toMatchObject({
				scenario,
				calibrated: true,
				calibrationDigest: "4c103db123e7b8eacb3930b1979c4cb2d9850d7c26a9fb4a2d354c339e2b93fe",
				provider: process.env.SILUET_HAPPYWAN_PROVIDER ?? "toapis",
				digest:
					process.env.SILUET_HAPPYWAN_PROVIDER === "poyo"
						? "d9ce6117c9b0630b798270dc88149ea7a0d9e2298c069f1550b266b0aa1c7613"
						: "480052c037709447560088a4f6ba9ba2b2d993748009a61ad9f201b5a27d7fe1",
				budgetBytes: bytes,
				peakBytes: bytes,
			});
			await expect(reportHappyWan(scenario, "control", clip, bytes + 1, {})).rejects.toThrow(
				/exceeded/,
			);
		}
	} finally {
		if (summary !== undefined) process.env.GITHUB_STEP_SUMMARY = summary;
	}
});
