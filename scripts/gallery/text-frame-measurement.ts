import {
	textFrameBudgets,
	textFrameCalibrations,
} from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import type { TextFrameModel } from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { flux3AutoDigest } from "../../tests/fixtures/video/flux3-auto";
import { calibrate, isolated, report } from "./measure-video-save";

export type Scenario = keyof ReturnType<typeof textFrameBudgets>;

export const runner = () => ({
	platform: process.platform,
	arch: process.arch,
	bun: Bun.version,
	image: process.env.ImageOS ?? null,
	imageVersion: process.env.ImageVersion ?? null,
	run: process.env.GITHUB_RUN_ID ?? null,
	attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
});

if (import.meta.main) {
	if (Bun.argv[2] !== "--calibrate") throw new Error("Expected --calibrate.");
	process.stdout.write(String(calibrate()));
}

// The server writes String(process.resourceUsage().maxRSS) with no whitespace.
export function serverPeakBytes(raw: string, unit: number) {
	if (!/^[1-9][0-9]*$/u.test(raw)) throw new Error("Invalid server maxRSS reading.");
	const bytes = Number(raw) * unit;
	if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error("Invalid server maxRSS bytes.");
	return bytes;
}

export async function rssUnit() {
	const answer = await isolated(import.meta.path, "--calibrate");
	const unit = Number(answer);
	if (unit !== 1 && unit !== 1024)
		throw new Error(`Invalid maxRSS unit: ${JSON.stringify(answer)}.`);
	return unit;
}

export function textFrameMeasurementLimits(
	model: TextFrameModel,
	digest: string,
	scenario: Scenario,
) {
	const matching = textFrameCalibrations.find(
		(entry) => entry.model === model && entry.digest === digest,
	);
	// Only the held FLUX 3 row lacks a calibration. D6 caps the raw verifier peak
	// here. Admission must also fit 1.5 times the larger Linux peak within 128 MiB.
	if (!matching && model === "flux-3/text-to-video" && digest === flux3AutoDigest)
		return { calibrated: false, budgetBytes: scenario === "verifier" ? 128 * 1024 * 1024 : null };
	if (!matching) throw new Error(`Missing G14c calibration for ${model} ${digest}.`);
	return { calibrated: true, budgetBytes: textFrameBudgets(matching)[scenario] };
}

export async function reportTextFrame(
	model: TextFrameModel,
	digest: string,
	scenario: Scenario,
	control: boolean,
	peakBytes: number,
	record: object,
) {
	if (!Number.isSafeInteger(peakBytes) || peakBytes <= 0) throw new Error("Missing maxRSS.");
	const { calibrated, budgetBytes } = textFrameMeasurementLimits(model, digest, scenario);
	await report(
		`GALLERY-G14C ${JSON.stringify({
			runner: runner(),
			commit: process.env.GITHUB_SHA ?? null,
			calibrated,
			model,
			digest,
			scenario,
			control,
			peakBytes,
			budgetBytes,
			...record,
		})}`,
	);
	if (budgetBytes !== null && peakBytes > budgetBytes)
		throw new Error(`${model} ${scenario} exceeded the ${budgetBytes}-byte ceiling.`);
}
