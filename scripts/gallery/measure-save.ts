// Measures one Gallery scenario's peak memory in this fresh Bun process (D5, catalog engine spec
// "Gallery size limits"). Usage: bun scripts/gallery/measure-save.ts <scenario> <profile> <paths…>
// The profile is `standard` or `8k` (G13b): its saves run as a job that takes that profile, a
// Seedream job or Poyo.ai kling-4.0-image. It takes file paths only: each file streams from
// disk through an injected transport into the production download, verification and
// publication, in a temporary data directory. It prints
// one line, `GALLERY-BUDGET ` and its JSON figures, also appended to $GITHUB_STEP_SUMMARY when
// set. The combined Qwen measurement also requires two native pixel pipelines to be in
// flight while both Gallery read buffers are held.
//
// - save <file>: one download, verification and publication.
// - saves <file> <file>: two saves through the Save worker, with its two transfers and one
//   verification slot. Each verification's time is recorded as verify1, verify2… in order.
// - reads <file>: four concurrent Gallery reads of one saved file through the route's two read
//   permits and its streamed response.
// - prepare <file>: one local preparation, in isolation.
// - sets <file>: two ordered sets of three members each, all served from the one file, through
//   the Save worker: each set holds one transfer slot and downloads its members one at a time, so
//   the peak should stay that of two single saves (multi-output image sets spec, S3).
// - backoff <file>: D9's combined scenario (multi-output image sets spec, "Concurrency and
//   bounds"), at full size. Three Kling series of three members each fail their last member once
//   and wait in backoff, keeping verified members within the 1,200 MiB retention cap; then two
//   series of ten 257 MiB 8K members run at once while the waiting set that kept the most
//   finalizes on expiry. Staged disk (every `.part` member file) is sampled throughout against
//   the 6,340 MiB Save disk budget.
// - combined <file> <file> <saved file> <cleanup image>: two reads finish and leave their buffers
//   to the collector, then the two saves run while two more reads hold their buffers and the D7
//   cleanup slot prepares the image during a verification. Nothing forces a collection between.
// - combined-wav <file> <file> <saved file> <WAV>: W1 uses that same preparation slot.
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { calibrateGalleryRss, MiB, peak } from "./save-measurement/instrumentation";
import { type ProfileName, profileJobs } from "./save-measurement/jobs";
import {
	createStagedPreparation,
	type StagedInput,
	type StagedPreparation,
} from "./save-measurement/preparation";
import { load } from "./save-measurement/runtime";
import { run, type Scenario, scenarios } from "./save-measurement/scenarios";

export { backoffSets, saveDiskMiB } from "./save-measurement/backoff";
export { measureGalleryContention } from "./save-measurement/contention";
export { calibrateGalleryRss, calibrationBytes } from "./save-measurement/instrumentation";
export { type ProfileName, profileJobs } from "./save-measurement/jobs";
export { type Scenario, scenarios, setMembers } from "./save-measurement/scenarios";

export async function measure(
	scenario: Scenario,
	profile: ProfileName,
	paths: readonly string[],
	input?: StagedInput,
) {
	const calibration = calibrateGalleryRss();
	// Release the calibration buffer before the scenario, so it reuses those pages.
	Bun.gc(true);
	const modules = await load();
	const directory = await mkdtemp(join(tmpdir(), "siluet-measure-"));
	const installation = await modules.openRuntimeInstallation(directory);
	let staged: StagedPreparation | undefined;
	try {
		if (input) staged = await createStagedPreparation(modules, installation, input);
		await modules.providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
		const stages: Record<string, number> = {};
		let before = 0;
		let start = 0;
		// Seeding a saved file happens before `before`; the peak still includes it, as it is
		// below a scenario's own.
		const setup = async () => {
			Bun.gc(true);
			before = peak() * calibration.unit;
			start = performance.now();
		};
		const { outcomes, concurrency, decodeOverlap, disk, wav } = await run(
			scenario,
			profileJobs[profile],
			modules,
			installation,
			paths,
			stages,
			setup,
			directory,
			staged,
		);
		stages.total = Math.round(performance.now() - start);
		const after = peak() * calibration.unit;
		return {
			scenario,
			profile,
			// Each file by name, so a job summary says which fixture a figure measured.
			files: paths.map((path) => basename(path)),
			outcomes,
			...(concurrency && { concurrency }),
			...(decodeOverlap && { decodeOverlap }),
			...(disk && { disk }),
			...(wav && { wav }),
			runner: { platform: process.platform, arch: process.arch, bun: Bun.version },
			calibration,
			maxRSS: { before, after },
			peakMiB: Math.ceil(after / MiB),
			stagesMs: stages,
		};
	} finally {
		try {
			await staged?.close();
		} finally {
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	}
}

if (import.meta.main) {
	const [scenario, profile, ...paths] = Bun.argv.slice(2);
	const mode = paths.at(-1);
	const input: StagedInput | undefined =
		mode === "--qwen-cleaned" || mode === "--qwen-original"
			? { enabled: paths.pop() === "--qwen-cleaned" }
			: paths[0] === "--gif-cleaned" || paths[0] === "--gif-original"
				? { enabled: paths.shift() === "--gif-cleaned", gif: true }
				: undefined;
	if (!scenarios.includes(scenario as Scenario))
		throw new Error(`Unknown scenario: ${scenario ?? "none"}.`);
	if (!profile || !Object.hasOwn(profileJobs, profile))
		throw new Error(`Unknown profile: ${profile ?? "none"}.`);
	const line = `GALLERY-BUDGET ${JSON.stringify(await measure(scenario as Scenario, profile as ProfileName, paths, input))}`;
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
}
