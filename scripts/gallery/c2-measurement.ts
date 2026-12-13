import type { writeC2Measurement } from "../../tests/fixtures/video/c2-measurement";
import { c2QualificationFixture } from "../../tests/fixtures/video/c2-qualification";
import { report } from "./measure-video-save";
import { runner, type Scenario } from "./text-frame-measurement";

const verifierLimit = 128 * 1024 * 1024;

export async function reportC2(
	scenario: Scenario,
	fixture: Awaited<ReturnType<typeof writeC2Measurement>>,
	peakBytes: number,
	record: object,
) {
	if (!Number.isSafeInteger(peakBytes) || peakBytes <= 0) throw new Error("Missing C2 maxRSS.");
	const seconds = fixture.kind === "playable" ? 30 : 31;
	const frameLength = fixture.kind === "playable" ? 1024 : 960;
	if (
		fixture.bytes !== 64 * 1024 * 1024 ||
		fixture.moovBytes !== 4 * 1024 * 1024 ||
		fixture.seconds !== seconds ||
		fixture.fps !== 60 ||
		fixture.videoSamples !== seconds * 60 ||
		fixture.audioSamples !== Math.ceil((seconds * 48_000) / frameLength) + 17
	)
		throw new Error("C2 measurement fixture missed its required bounds.");
	const budgetBytes = scenario === "verifier" ? verifierLimit : null;
	const { held, qualified } = c2QualificationFixture();
	await report(
		`GALLERY-C2 ${JSON.stringify({
			runner: runner(),
			commit: process.env.GITHUB_SHA ?? null,
			model: held.key.model,
			heldDigest: held.contract,
			fixtureDigest: qualified.contract,
			scenario,
			control: fixture.kind === "control",
			fixture,
			peakBytes,
			budgetBytes,
			calibrated: false,
			...record,
		})}`,
	);
	if (budgetBytes !== null && peakBytes > budgetBytes)
		throw new Error(`C2 ${scenario} exceeded the ${budgetBytes}-byte ceiling.`);
}
