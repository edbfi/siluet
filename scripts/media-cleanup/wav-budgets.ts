import { rssCeilingsMiB } from "../../src/lib/server/services/gallery/budgets";
import { maxWavAttachedBytes } from "../../src/lib/server/services/media-cleanup/wav";

export const MiB = 1024 * 1024;
export const wavPreparationMs = 30_000;
export const wavSizes = [8_000_000, 16_000_000, maxWavAttachedBytes] as const;
export type WavSize = (typeof wavSizes)[number];
export const wavRunners = ["linux-x64", "linux-arm64", "darwin-arm64"] as const;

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
	const { id, head, bun } = figures.run;
	if (!Number.isSafeInteger(id) || id < 1 || !/^[a-f0-9]{7,40}$/.test(head) || !bun)
		throw new Error("WAV budget figures must identify the hosted run, head and Bun version.");
	return Object.fromEntries(
		wavCases.map((name) => {
			const peaks = wavRunners.map((runner) => {
				const peak = figures.runners[runner]?.[name];
				if (peak === undefined || !Number.isSafeInteger(peak) || peak <= 0)
					throw new Error(`Missing WAV peak bytes for ${runner} / ${name}.`);
				return peak;
			});
			const ceiling = candidateCeilingMiB(Math.max(...peaks));
			if (name === "combined" && ceiling > rssCeilingsMiB.combined)
				throw new Error("The W1 combined ceiling must stay within 2,464 MiB.");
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

export function checkWavBudget(
	name: WavCase,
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
		throw new Error(`Invalid W1 measurement for ${name}.`);
	if (elapsedMs > wavPreparationMs) throw new Error(`W1 ${name} exceeded 30 s.`);
	if (name === "combined" && peakBytes > rssCeilingsMiB.combined * MiB)
		throw new Error("The W1 combined peak RSS must stay within 2,464 MiB.");
	if (name === "combined" && ceilings === null) {
		const candidate = candidateCeilingMiB(peakBytes);
		if (candidate > rssCeilingsMiB.combined)
			throw new Error(`The W1 combined peak derives a ${candidate} MiB ceiling, above 2,464 MiB.`);
	}
	const ceiling = ceilings?.[name];
	if (ceiling !== undefined && peakBytes > ceiling * MiB)
		throw new Error(`W1 ${name} exceeded ${ceiling} MiB RSS.`);
}
