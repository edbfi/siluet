import { expect, test } from "bun:test";
import { c2AutoDigests } from "../../tests/fixtures/video/c2-qualification";
import { c2MeasurementLimits } from "./c2-measurement";

test("C2 Auto retains the verifier cap without borrowing the original row’s ceilings", () => {
	for (const workload of ["automaticSave", "videoDelivery", "mixedDelivery"] as const) {
		expect(c2MeasurementLimits(workload, true)).toEqual({
			...c2AutoDigests,
			calibrated: false,
			budgetBytes: null,
		});
		expect(c2MeasurementLimits(workload, false).calibrated).toBeTrue();
	}
	expect(c2MeasurementLimits("verifier", true)).toEqual({
		...c2AutoDigests,
		calibrated: false,
		budgetBytes: 128 * 1024 * 1024,
	});
});
