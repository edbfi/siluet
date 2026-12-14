import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import { trackDecodeOverlap } from "../decode-overlap";
import { type Concurrency, counter, timed } from "./instrumentation";
import { type ProfileJob, profileJobs } from "./jobs";
import { drain, openRead, seedSaved } from "./reads";
import { load, type Modules } from "./runtime";
import { workerSaves } from "./saves";

/** Run D5 in the listening fixture process, against its open installation and Gallery. */
export async function measureGalleryContention(
	installation: RuntimeInstallation,
	gallery: ReturnType<Modules["createGallery"]>,
	[png, adam7, saved]: [png: string, adam7: string, saved: string],
	prepareCleanup: () => Promise<string>,
	{ synchronize = false } = {},
) {
	let preparationVerification = 0;
	let preparedDuringVerify = false;
	const result = await combinedGallery(
		await load(),
		installation,
		gallery,
		[png, adam7, saved],
		profileJobs["8k"],
		{},
		async () => {
			Bun.gc(true);
		},
		async (isOverlapping, verification) => {
			preparationVerification = verification;
			const outcome = await prepareCleanup();
			preparedDuringVerify = isOverlapping();
			return outcome;
		},
		// The upload and commit need the longer Adam7 verification even if PNG verifies first.
		{ prepareDuring: { path: adam7, synchronize } },
	);
	const concurrency: Concurrency = {
		...result.concurrency,
		preparationVerification,
		preparedDuringVerify,
	};
	return { ...result, concurrency };
}

export async function combinedGallery(
	modules: Modules,
	installation: RuntimeInstallation,
	gallery: ReturnType<Modules["createGallery"]>,
	paths: [string, string, string],
	job: ProfileJob,
	stages: Record<string, number>,
	setup: () => Promise<void>,
	prepareCleanup: (isOverlapping: () => boolean, verification: number) => Promise<string>,
	{
		checkDecodeOverlap = false,
		prepareDuring,
	}: { checkDecodeOverlap?: boolean; prepareDuring?: { path: string; synchronize: boolean } } = {},
) {
	const readPath = paths[2];
	const concurrency: Concurrency = {};
	const saved = await seedSaved(modules, installation, readPath);
	await setup();
	const reads = counter(concurrency, "reads");
	// The permits bound reads in flight, not the buffers they leave: as with the four-read
	// pattern, one pair finishes first and its buffers stay resident until a collection.
	const finished = await Promise.all(
		(await Promise.all([0, 1].map(() => openRead(modules, gallery, saved.id, reads)))).map(drain),
	);
	// The next pair holds its buffers until the saves and the cleanup finish.
	const held = await Promise.all([0, 1].map(() => openRead(modules, gallery, saved.id, reads)));
	using trace = checkDecodeOverlap
		? trackDecodeOverlap(modules.sharp, () => reads.running)
		: undefined;
	const saveModules = trace
		? {
				...modules,
				verifyImage: (...args: Parameters<Modules["verifyImage"]>) =>
					trace.during("gallery", () => modules.verifyImage(...args)),
			}
		: modules;
	let cleaning: Promise<string> | undefined;
	concurrency.overlapped = false;
	try {
		const outcomes = await timed(stages, "combined", async () => {
			const saveOutcomes = await workerSaves(
				saveModules,
				installation,
				paths.slice(0, 2),
				concurrency,
				stages,
				job,
				{
					...prepareDuring,
					start: (isVerifying, verification) => {
						if (cleaning) return;
						const isOverlapping = () => isVerifying() && reads.running === 2;
						if (!trace) concurrency.overlapped = isOverlapping();
						const work = () => prepareCleanup(isOverlapping, verification);
						cleaning = timed(stages, "cleanup", () =>
							trace ? trace.during("preparation", work) : work(),
						);
						void cleaning.catch(() => {}); // The saves settle before preparation is checked.
					},
				},
			);
			if (!cleaning) throw new Error("No Save verification started the preparation.");
			const prepared = await cleaning;
			const digests = [...finished, ...(await Promise.all(held.map(drain)))];
			return [
				...saveOutcomes,
				...digests.map((digest) => (digest === saved.digest ? "read" : "mismatch")),
				prepared,
			];
		});
		const decodeOverlap = trace?.evidence();
		if (decodeOverlap) {
			concurrency.overlapped = decodeOverlap.sample !== null;
			if (!concurrency.overlapped)
				throw new Error(
					`No paired native pixel pipelines were observed in flight while both Gallery read buffers were held. ${JSON.stringify(decodeOverlap)}`,
				);
		}
		return { outcomes, concurrency, decodeOverlap, stagesMs: stages };
	} finally {
		await Promise.allSettled(held.map((response) => response.body?.cancel()));
		await cleaning?.catch(() => {});
	}
}
