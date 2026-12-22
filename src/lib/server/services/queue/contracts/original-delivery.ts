import { isDeepStrictEqual } from "node:util";
import type { CaptureBudget } from "../../gallery/capture";
import { freeSpaceFloor } from "../../media-staging/disk-space";

// Only the qualified revision can issue new claims. Earlier revisions are for reads.
export const qualifiedRevision = "51e1b3557cb54ff486c8781af96f687e151aa3b3";
export const earlierRevisions = Object.freeze([
	"ecfa1803c30eb12678cc86fac18a51e5ce5fd697",
	"0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e",
	"695a32515d1b52cfe63fbdee6c81f557e9e06205",
] as const);

// Match the offline Gallery trial exactly. Changing a measurement budget does not qualify it.
export const MiB = 1024 * 1024;
export const capture = Object.freeze({
	bytes: 512 * MiB,
	headersMs: 60_000,
	stallMs: 30_000,
	totalMs: 600_000,
});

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
	count: number | { maximum: number } = 1,
) {
	const outputs = typeof count === "number" ? count : count.maximum;
	const file = capture.bytes / MiB;
	const notice = [
		`Expect ${typeof count === "object" ? "up to " : ""}${outputs === 1 ? "one" : outputs} ${expected}. Poyo.ai may charge even if Save fails.`,
		`Allow up to ${file} MiB ${outputs === 1 ? "for the original" : `per file (${outputs * file} MiB for all originals)`} and another ${file} MiB for each local export. Keep an additional ${freeBytes / MiB} MiB free.`,
		`Preview requires a verified ${requirement}. You can export the saved original from Jobs even if the preview is unavailable.`,
	].join(" ");
	return {
		revision,
		settings,
		outputs,
		...(outputs > 1 && { totalBytes: outputs * capture.bytes }),
		capture,
		exportBytes: capture.bytes,
		freeBytes,
		preview,
		notice,
	};
}
