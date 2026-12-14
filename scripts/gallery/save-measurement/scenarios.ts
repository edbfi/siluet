import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import type { WavPreparationMeasurement } from "../../media-cleanup/wav-preparation";
import type { trackDecodeOverlap } from "../decode-overlap";
import { backoffSaves } from "./backoff";
import { combinedGallery } from "./contention";
import { type Concurrency, counter, timed } from "./instrumentation";
import type { ProfileJob } from "./jobs";
import { prepare, type StagedPreparation } from "./preparation";
import { drain, openRead, seedSaved } from "./reads";
import type { Modules } from "./runtime";
import { save, workerSaves } from "./saves";

export const scenarios = [
	"save",
	"saves",
	"reads",
	"combined",
	"combined-wav",
	"prepare",
	"sets",
	"backoff",
] as const;
export type Scenario = (typeof scenarios)[number];
/** Members per set in the `sets` scenario. */
export const setMembers = 3;

type Run = {
	outcomes: (string | null)[];
	concurrency?: Concurrency;
	decodeOverlap?: ReturnType<ReturnType<typeof trackDecodeOverlap>["evidence"]>;
	disk?: Awaited<ReturnType<typeof backoffSaves>>["disk"];
	wav?: WavPreparationMeasurement;
};

export async function run(
	scenario: Scenario,
	job: ProfileJob,
	modules: Modules,
	installation: RuntimeInstallation,
	paths: readonly string[],
	stages: Record<string, number>,
	setup: () => Promise<void>,
	directory: string,
	staged?: StagedPreparation,
): Promise<Run> {
	const concurrency: Concurrency = {};
	if (scenario === "backoff") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The backoff scenario takes one file.");
		await setup();
		const { outcomes, disk } = await backoffSaves(
			modules,
			installation,
			directory,
			path,
			concurrency,
			stages,
		);
		return { outcomes, concurrency, disk };
	}
	if (scenario === "prepare") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("Preparation takes one file.");
		await setup();
		return {
			outcomes: [
				await timed(stages, "cleanup", () =>
					staged ? staged.prepare(path) : prepare(modules, installation, path),
				),
			],
		};
	}
	if (scenario === "save") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The save scenario takes one file.");
		await setup();
		return { outcomes: [await save(modules, installation, path, stages, job)] };
	}
	if (scenario === "sets") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The sets scenario takes one file.");
		await setup();
		const outcomes = await timed(stages, "sets", () =>
			workerSaves(
				modules,
				installation,
				[path, path],
				concurrency,
				stages,
				job,
				undefined,
				setMembers,
			),
		);
		return { outcomes, concurrency };
	}
	if (scenario === "saves") {
		if (paths.length !== 2) throw new Error("The saves scenario takes two files.");
		await setup();
		const outcomes = await timed(stages, "saves", () =>
			workerSaves(modules, installation, paths, concurrency, stages, job),
		);
		return { outcomes, concurrency };
	}
	const gallery = modules.createGallery(installation);
	if (scenario === "reads") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The reads scenario takes one file.");
		const saved = await seedSaved(modules, installation, path);
		await setup();
		const reads = counter(concurrency, "reads");
		const outcomes = await timed(stages, "reads", async () => {
			// All four ask at once; the permits admit them in arrival order, two at a time. Each pair
			// is drained only once both its buffers are read, so the route holds two at its peak.
			const opened = Array.from({ length: 4 }, () => openRead(modules, gallery, saved.id, reads));
			const digests: string[] = [];
			for (let pair = 0; pair < opened.length; pair += 2)
				digests.push(
					...(await Promise.all((await Promise.all(opened.slice(pair, pair + 2))).map(drain))),
				);
			return digests.map((digest) => (digest === saved.digest ? "read" : "mismatch"));
		});
		return { outcomes, concurrency };
	}
	const [first, second, readPath, cleanupPath] = paths;
	if (!first || !second || !readPath || !cleanupPath || paths.length !== 4)
		throw new Error("The combined scenario takes two saves, a saved file and a file to prepare.");
	const wavPreparation =
		scenario === "combined-wav" ? await import("../../media-cleanup/wav-preparation") : undefined;
	let wav: WavPreparationMeasurement | undefined;
	let wavDuringVerify: boolean | undefined;
	const result = await combinedGallery(
		modules,
		installation,
		gallery,
		[first, second, readPath],
		job,
		stages,
		setup,
		async (isOverlapping) => {
			if (!wavPreparation)
				return staged ? staged.prepare(cleanupPath) : prepare(modules, installation, cleanupPath);
			using slot = modules.acquirePreparation(installation);
			wav = await slot.track(wavPreparation.measureWavPreparation(cleanupPath, 32_000_000, true));
			wavDuringVerify = isOverlapping();
			return wav.outcome;
		},
		{ checkDecodeOverlap: !!staged },
	);
	if (wavDuringVerify !== undefined) result.concurrency.wavDuringVerify = wavDuringVerify;
	return { ...result, wav };
}
