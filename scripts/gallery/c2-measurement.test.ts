import { beforeAll, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { c2AutoBudgets } from "../../src/lib/server/providers/poyo/c2-calibration";
import { c2Admission, c2AutoAdmission } from "../../src/lib/server/providers/poyo/c2-qualification";
import { createOwnerDirectory } from "../../tests/fixtures/owner-directory";
import { writeC2Measurement } from "../../tests/fixtures/video/c2-measurement";
import { c2QualificationFixture } from "../../tests/fixtures/video/c2-qualification";
import { c2Budgets, c2Calibration } from "./c2-calibration";
import { checkC2Measurements, reportC2 } from "./c2-measurement";

const MiB = 1024 * 1024;

test("C2 uses the larger Linux verifier and ordinary AVC control peaks from #259", () => {
	expect(c2Budgets(c2Calibration)).toEqual({
		verifier: 128 * MiB,
		automaticSave: 288 * MiB,
		videoDelivery: 288 * MiB,
		mixedDelivery: 1376 * MiB,
	});
});

test("C2 rejects calibration for another row or the literal-only candidate", () => {
	const { literal } = c2QualificationFixture();
	for (const change of [{ heldDigest: "a".repeat(64) }, { fixtureDigest: literal.contract }])
		expect(() => c2Budgets({ ...c2Calibration, ...change })).toThrow(/candidate/);
});

test("every C2 workload needs both Linux measurements and the verifier must fit D6", () => {
	for (const scenario of ["verifier", "automaticSave", "videoDelivery", "mixedDelivery"] as const)
		for (const runner of ["linuxArm64", "linuxX64"] as const)
			expect(() =>
				c2Budgets({
					...c2Calibration,
					[scenario]: { ...c2Calibration[scenario], [runner]: undefined },
				}),
			).toThrow(/peaks/);
	expect(() =>
		c2Budgets({
			...c2Calibration,
			verifier: { ...c2Calibration.verifier, linuxX64: 86 * MiB },
		}),
	).toThrow(/128 MiB/);
});

let maxima: Awaited<ReturnType<typeof writeC2Measurement>>;
beforeAll(async () => {
	const directory = await createOwnerDirectory("siluet-c2-budget-");
	try {
		maxima = await writeC2Measurement(join(directory, "maxima.mp4"), "maxima");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("C2 rejects a changed workload even when it still meets the byte and timing bounds", async () => {
	await expect(
		reportC2("automaticSave", { ...maxima, sha256: "a".repeat(64) }, 1, {}),
	).rejects.toThrow(/fixture/);
});

test("C2 refuses an absent or invalid observed peak", async () => {
	for (const peak of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
		await expect(reportC2("verifier", maxima, peak, {})).rejects.toThrow(/maxRSS/);
});

test.each(["fixed", "auto"])(
	"C2 %s reports and enforces each calibrated ceiling down to the byte",
	async (row) => {
		const build = process.env.SILUET_C2_FIXED_BUILD;
		if (row === "fixed") process.env.SILUET_C2_FIXED_BUILD = "fixture";
		else delete process.env.SILUET_C2_FIXED_BUILD;
		const summary = process.env.GITHUB_STEP_SUMMARY;
		delete process.env.GITHUB_STEP_SUMMARY;
		const log = spyOn(console, "log").mockImplementation(() => {});
		try {
			const budgets = row === "fixed" ? c2Budgets(c2Calibration) : c2AutoBudgets();
			for (const scenario of [
				"verifier",
				"automaticSave",
				"videoDelivery",
				"mixedDelivery",
			] as const) {
				const budgetBytes = budgets[scenario];
				await reportC2(scenario, maxima, budgetBytes, {});
				const line = log.mock.calls.at(-1)?.[0];
				expect(JSON.parse(line.slice("GALLERY-C2 ".length))).toMatchObject({
					scenario,
					calibrated: true,
					admissionDigest: row === "fixed" ? c2Admission.digest : c2AutoAdmission.digest,
					budgetBytes,
					peakBytes: budgetBytes,
				});
				await expect(reportC2(scenario, maxima, budgetBytes + 1, {})).rejects.toThrow(/exceeded/);
			}
		} finally {
			log.mockRestore();
			if (build !== undefined) process.env.SILUET_C2_FIXED_BUILD = build;
			else delete process.env.SILUET_C2_FIXED_BUILD;
			if (summary !== undefined) process.env.GITHUB_STEP_SUMMARY = summary;
		}
	},
);

test("every runner must finish every C2 measurement, including all controls", () => {
	const complete = [
		"verifier/playable",
		"verifier/maxima",
		"verifier/slices",
		"automaticSave/control",
		"automaticSave/maxima",
		"automaticSave/slices",
		"videoDelivery/control",
		"videoDelivery/maxima",
		"mixedDelivery/control",
		"mixedDelivery/maxima",
	];
	expect(() => checkC2Measurements(complete)).not.toThrow();
	for (const missing of complete) {
		const incomplete = complete.filter((entry) => entry !== missing);
		expect(() => checkC2Measurements([...incomplete, incomplete[0]])).toThrow(/Missing C2/);
	}
});
