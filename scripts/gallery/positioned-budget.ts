import type { calibrateGalleryRss } from "./measure-save";

const MiB = 1024 ** 2;
// POSITIONED-SAVE, Bun 1.4.5 on 24dbc01a190fc35ae3759cb1fde8483d707532f4.
// https://github.com/edbfi/siluet/actions/runs/49123617746
export const positionedBudgetBytes = 1152 * MiB;
const fixtureDigest = "c40fd20184d3298045ef73ce59cf58063f77e44b931d982bdc4f74b6b9a53924";

export function checkPositionedMeasurement(result: {
	members: number;
	maximumFileBytes: number;
	digest: string;
	calibration: ReturnType<typeof calibrateGalleryRss>;
	peakRssBytes: number;
	peakLayerFilesBytes: number;
	peakReservationBytes: number;
	repeatedFetches: number;
}) {
	if (
		result.members !== 15 ||
		result.maximumFileBytes !== 80 * MiB ||
		result.digest !== fixtureDigest
	)
		throw new Error("Positioned Save requires the calibrated 15-member 80 MiB PNG fixture.");
	if (
		result.repeatedFetches !== 45 ||
		result.peakReservationBytes !== 2 * (15 * 80 * MiB + 256 * 1024) ||
		!Number.isSafeInteger(result.peakLayerFilesBytes) ||
		result.peakLayerFilesBytes <= 0 ||
		result.peakLayerFilesBytes > result.peakReservationBytes
	)
		throw new Error("Positioned Save missed its retry or disk bounds.");

	const { before, after, unit, touched } = result.calibration;
	if (
		(unit !== 1 && unit !== 1024) ||
		touched !== 64 * MiB ||
		!Number.isSafeInteger(before) ||
		before <= 0 ||
		!Number.isSafeInteger(after) ||
		after - before < 32 * MiB ||
		after - before >= 128 * MiB ||
		!Number.isSafeInteger(result.peakRssBytes) ||
		result.peakRssBytes < after
	)
		throw new Error("Invalid positioned Save RSS calibration or peak.");
	if (result.peakRssBytes > positionedBudgetBytes)
		throw new Error(`Positioned Save exceeded the ${positionedBudgetBytes}-byte RSS ceiling.`);
}
