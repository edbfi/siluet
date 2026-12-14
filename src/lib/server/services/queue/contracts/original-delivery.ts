import { isDeepStrictEqual } from "node:util";
import type { CaptureBudget } from "../../gallery/capture";
import { freeSpaceFloor } from "../../media-staging/disk-space";

// Match the offline Gallery trial exactly. Changing a measurement budget does not qualify it.
export const qualifiedRevision = "ecfa1803c30eb12678cc86fac18a51e5ce5fd697";
export const MiB = 1024 * 1024;
const capture = { bytes: 512 * MiB, headersMs: 60_000, stallMs: 30_000, totalMs: 600_000 };

const freeBytes = 512 * MiB;

export function qualifiedBudget(limits?: CaptureBudget) {
	return freeSpaceFloor === BigInt(freeBytes) && isDeepStrictEqual(limits, capture);
}

export function originalDelivery(
	revision: string,
	settings: object,
	preview: object,
	expected: string,
	requirement: string,
) {
	const file = capture.bytes / MiB;
	const notice = [
		`Expect one ${expected}. Poyo.ai may charge even if Save fails.`,
		`Allow up to ${file} MiB for the original and another ${file} MiB for each local export. Keep an additional ${freeBytes / MiB} MiB free.`,
		`Preview requires a verified ${requirement}. You can export the saved original from Jobs even if the preview is unavailable.`,
	].join(" ");
	return {
		revision,
		settings,
		outputs: 1,
		capture,
		exportBytes: capture.bytes,
		freeBytes,
		preview,
		notice,
	};
}
