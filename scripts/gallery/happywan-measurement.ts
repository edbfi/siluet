import { textFrameBudget } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { happyWanCandidateFor } from "../../src/lib/server/providers/toapis/happywan";
import type { writeTextFrameClip } from "../../tests/fixtures/video/text-frame-mp4";
import { report } from "./measure-video-save";
import { runner, type Scenario } from "./text-frame-measurement";

const candidate = happyWanCandidateFor({
	provider: "toapis",
	model: "happywan",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
});
if (!candidate) throw new Error("Missing HappyWan Standard qualification candidate.");
export const happyWanControl = candidate;

export async function reportHappyWan(
	scenario: Scenario,
	kind: string,
	fixture: Awaited<ReturnType<typeof writeTextFrameClip>>,
	peakBytes: number,
	record: object,
) {
	if (!Number.isSafeInteger(peakBytes) || peakBytes <= 0)
		throw new Error("Missing HappyWan maxRSS.");
	const control = kind === "control";
	const mib = 1024 * 1024;
	if (
		fixture.bytes !== 64 * mib ||
		(control &&
			(fixture.width !== 1920 ||
				fixture.height !== 1080 ||
				fixture.seconds !== 46 ||
				fixture.fps !== 60 ||
				fixture.moovBytes !== 4 * mib ||
				fixture.videoSamples !== 2760 ||
				fixture.audioSamples !== 2317))
	)
		throw new Error("HappyWan measurement fixture missed its required bounds.");

	// Collect each workload independently until both Linux architectures have measured this candidate.
	const ceiling = 128 * mib;
	const peaks = scenario === "verifier" ? process.env.SILUET_HAPPYWAN_VERIFIER_PEAKS : undefined;
	const budgetBytes =
		scenario !== "verifier"
			? null
			: peaks === undefined
				? ceiling
				: textFrameBudget(JSON.parse(peaks));
	if (budgetBytes !== null && budgetBytes > ceiling)
		throw new Error("HappyWan calibration exceeds 128 MiB.");
	await report(
		`GALLERY-HAPPYWAN ${JSON.stringify({
			runner: runner(),
			commit: process.env.GITHUB_SHA ?? null,
			model: happyWanControl.key.model,
			digest: happyWanControl.contract,
			scenario,
			kind,
			control,
			fixture,
			peakBytes,
			budgetBytes,
			calibrated: peaks !== undefined,
			...record,
		})}`,
	);
	if (budgetBytes !== null && peakBytes > budgetBytes)
		throw new Error(`HappyWan ${kind} exceeded the ${budgetBytes}-byte verifier ceiling.`);
}
