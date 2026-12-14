import { rssCeilingsMiB } from "../../src/lib/server/services/gallery/budgets";
import { maxWavAttachedBytes } from "../../src/lib/server/services/media-cleanup/wav";

export const MiB = 1024 * 1024;
export const wavPreparationMs = 30_000;
export const wavSizes = [8_000_000, 16_000_000, maxWavAttachedBytes] as const;
export type WavSize = (typeof wavSizes)[number];
export const wavRunners = ["linux-x64", "linux-arm64"] as const;

export const wavCase = (clean: boolean, bytes: WavSize) =>
	`${clean ? "clean" : "original"}-${bytes}` as const;
export type WavCase = ReturnType<typeof wavCase> | "combined";
export const wavCases: readonly WavCase[] = [
	...wavSizes.flatMap((bytes) => [wavCase(true, bytes), wavCase(false, bytes)]),
	"combined",
];

export type WavBudgetFigures = {
	run: { id: number; head: string; bun: string };
	runners: Record<string, Record<string, number>>;
};

export const candidateCeilingMiB = (peakBytes: number) =>
	32 * Math.ceil((1.5 * peakBytes) / (32 * MiB));

export function deriveWavCeilings(figures: WavBudgetFigures | null) {
	if (figures === null) return null;
	return deriveCeilings(figures, wavCases);
}

type StreamedCase = WavCase | "image-preparation-with-dispatch";

function deriveCeilings(figures: WavBudgetFigures, cases: readonly string[]) {
	const { id, head, bun } = figures.run;
	if (!Number.isSafeInteger(id) || id < 1 || !/^[a-f0-9]{7,40}$/.test(head) || !bun)
		throw new Error("Budget figures must identify the hosted run, head and Bun version.");
	return Object.fromEntries(
		cases.map((name) => {
			const peaks = wavRunners.map((runner) => {
				const peak = figures.runners[runner]?.[name];
				if (peak === undefined || !Number.isSafeInteger(peak) || peak <= 0)
					throw new Error(`Missing peak bytes for ${runner} / ${name}.`);
				return peak;
			});
			const ceiling = candidateCeilingMiB(Math.max(...peaks));
			if (name === "combined" && ceiling > rssCeilingsMiB.combined)
				throw new Error("The combined ceiling must stay within 2,464 MiB.");
			return [name, ceiling];
		}),
	);
}

export const wavRouteScope = "built-http-route";

export function deriveWavRouteCeilings(figures: (WavBudgetFigures & { scope?: string }) | null) {
	if (figures !== null && figures.scope !== wavRouteScope)
		throw new Error("W1 route figures must come from the built HTTP listener.");
	return deriveWavCeilings(figures);
}

export const streamedWavScope = "s2-built-http-route";

export function deriveStreamedWavCeilings(figures: (WavBudgetFigures & { scope?: string }) | null) {
	if (figures?.scope !== streamedWavScope)
		throw new Error("S2 figures must come from the streamed HTTP listener.");
	const ceilings = deriveCeilings(figures, [...wavCases, "image-preparation-with-dispatch"]);
	for (const runner of wavRunners) checkWavSpread(figures.runners[runner]);
	return ceilings;
}

export const combinedMp4Scope = "s2-mp4-combined";

export function deriveMp4CombinedCeiling(figures: (WavBudgetFigures & { scope?: string }) | null) {
	if (figures?.scope !== combinedMp4Scope)
		throw new Error("Local MP4 requires calibrated S2 combined MP4 peaks.");
	return deriveCeilings(figures, ["combined"]);
}

export function deriveMp4AudioCeilings(figures: (WavBudgetFigures & { scope?: string }) | null) {
	if (figures?.scope !== "m2-mp4-preparation")
		throw new Error("Local AAC requires calibrated M2 MP4 preparation peaks.");
	return deriveCeilings(figures, ["15MB", "30MB", "60MB", "maximum"]);
}

export function checkWavSpread(peaks: Record<string, number>) {
	function spread(clean: boolean) {
		const mode = clean ? "clean" : "original";
		const samples = wavSizes.map((bytes) => peaks[wavCase(clean, bytes)]);
		const bytes = Math.max(...samples) - Math.min(...samples);
		// Use the MP4 fresh-process allowance. Buffering the 24 MB payload increase exceeds it.
		if (!Number.isFinite(bytes) || bytes > 16 * MiB)
			throw new Error(`S2 ${mode} WAV peak RSS spread was ${bytes} bytes.`);
		return bytes;
	}
	return { clean: spread(true), original: spread(false) };
}

export function checkWavBudget(
	name: StreamedCase,
	peakBytes: number,
	elapsedMs: number,
	ceilings: ReturnType<typeof deriveWavCeilings>,
) {
	if (
		!Number.isSafeInteger(peakBytes) ||
		peakBytes <= 0 ||
		!Number.isFinite(elapsedMs) ||
		elapsedMs < 0
	)
		throw new Error(`Invalid WAV workload measurement for ${name}.`);
	if (elapsedMs > wavPreparationMs) throw new Error(`${name} exceeded 30 s.`);
	if (name === "combined" && peakBytes > rssCeilingsMiB.combined * MiB)
		throw new Error("The combined peak RSS must stay within 2,464 MiB.");
	if (name === "combined" && ceilings === null) {
		const candidate = candidateCeilingMiB(peakBytes);
		if (candidate > rssCeilingsMiB.combined)
			throw new Error(`The combined peak derives a ${candidate} MiB ceiling, above 2,464 MiB.`);
	}
	const ceiling = ceilings?.[name];
	if (ceiling !== undefined && peakBytes > ceiling * MiB)
		throw new Error(`${name} exceeded ${ceiling} MiB RSS.`);
}
