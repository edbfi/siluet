import { resolve } from "node:path";
import {
	textFrameBudgets,
	textFrameCalibrations,
} from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import type { TextFrameModel } from "../../src/lib/server/providers/poyo/text-frame-qualification";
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

export async function rssUnit() {
	const answer = await isolated(
		resolve("scripts/gallery/text-frame-measurement.ts"),
		"--calibrate",
	);
	const unit = Number(answer);
	if (unit !== 1 && unit !== 1024)
		throw new Error(`Invalid maxRSS unit: ${JSON.stringify(answer)}.`);
	return unit;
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
	const matching = textFrameCalibrations.find(
		(entry) => entry.model === model && entry.digest === digest,
	);
	const budgetBytes = matching ? textFrameBudgets(matching)[scenario] : null;
	await report(
		`GALLERY-G14C ${JSON.stringify({
			runner: runner(),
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
		throw new Error(`${model} ${scenario} exceeded the calibrated ${budgetBytes}-byte ceiling.`);
	// D6's upper bound still applies while gathering the candidate's verifier figures.
	if (scenario === "verifier" && peakBytes > 128 * 1024 * 1024)
		throw new Error(`${model} ${scenario} exceeded the 128 MiB verifier ceiling.`);
}
