import { expect, test } from "bun:test";
import { checkPositionedMeasurement, positionedBudgetBytes } from "./positioned-budget";

const MiB = 1024 ** 2;
// POSITIONED-SAVE, Linux x64 and arm64, Qualification 49123617746 (attempt 1).
const x64 = {
	members: 15,
	maximumFileBytes: 83_886_080,
	digest: "c40fd20184d3298045ef73ce59cf58063f77e44b931d982bdc4f74b6b9a53924",
	calibration: { before: 79_953_920, after: 145_612_800, touched: 64 * MiB, unit: 1024 },
	peakRssBytes: 741_142_528,
	peakLayerFilesBytes: 2_516_584_490,
	peakReservationBytes: 2_517_106_688,
	repeatedFetches: 45,
};
const arm64 = {
	...x64,
	calibration: { ...x64.calibration, before: 81_461_248, after: 148_570_112 },
	peakRssBytes: 784_044_032,
};

test("positioned Save enforces D5 at the rounded higher Linux peak", () => {
	const worst = Math.max(x64.peakRssBytes, arm64.peakRssBytes);
	expect(positionedBudgetBytes).toBe(Math.ceil((1.5 * worst) / (32 * MiB)) * 32 * MiB);
	checkPositionedMeasurement(x64);
	checkPositionedMeasurement(arm64);
	checkPositionedMeasurement({ ...x64, peakRssBytes: positionedBudgetBytes });
	expect(() =>
		checkPositionedMeasurement({ ...x64, peakRssBytes: positionedBudgetBytes + 1 }),
	).toThrow("RSS");
});

test("a smaller or different fixture, missed retries or invalid measurements cannot qualify", () => {
	for (const change of [
		{ members: 14 },
		{ maximumFileBytes: x64.maximumFileBytes - 1 },
		{ digest: "0".repeat(64) },
		{ repeatedFetches: 44 },
		{ peakReservationBytes: x64.peakReservationBytes - 1 },
		{ peakLayerFilesBytes: x64.peakReservationBytes + 1 },
		{ peakLayerFilesBytes: 0 },
		{ peakRssBytes: Number.NaN },
		{ peakRssBytes: x64.calibration.after - 1 },
		{ calibration: { ...x64.calibration, unit: 1000 } },
		{ calibration: { ...x64.calibration, after: x64.calibration.before } },
	])
		expect(() => checkPositionedMeasurement({ ...x64, ...change })).toThrow();
});
