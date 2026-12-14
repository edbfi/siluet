import { stat } from "node:fs/promises";
import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import type { Transport } from "../../../src/lib/server/services/gallery/download";
import { imageJobContract } from "../../../src/lib/server/services/queue/contract";
import { type Concurrency, counter, timed } from "./instrumentation";
import { claim, due, outcome, type ProfileJob, savingProfile } from "./jobs";
import type { Modules } from "./runtime";

/** A transport that serves a file for each request, as a CDN would, read from disk. */
function fileTransport(pathFor: (url: URL) => string): Transport {
	return {
		resolve: async () => "93.184.216.34",
		request: async (url) => {
			const path = pathFor(url);
			const { size } = await stat(path);
			return new Response(Bun.file(path).stream(), {
				headers: { "content-length": String(size) },
			});
		},
	};
}

/** Download, verify and publish one file. Resolves with the outcome Save would record. */
export async function save(
	modules: Modules,
	installation: RuntimeInstallation,
	path: string,
	stages: Record<string, number>,
	job: ProfileJob,
) {
	const id = crypto.randomUUID();
	const { downloadImage, verifyImage, UnsupportedGalleryImage, galleryStorage } = modules;
	const token = await claim(modules, installation, id, job);
	const profile = savingProfile(job);
	const bytes = await timed(stages, "download", () =>
		downloadImage(
			"https://images.example.org/result.png",
			fileTransport(() => path),
			undefined,
			profile,
		),
	);
	let info: Awaited<ReturnType<typeof verifyImage>>;
	try {
		info = await timed(stages, "verify", () => verifyImage(bytes, profile));
	} catch (error) {
		if (error instanceof UnsupportedGalleryImage) return "unsupported";
		throw error;
	}
	return timed(stages, "publish", () =>
		galleryStorage(installation).publish(id, token, bytes, info),
	);
}

/**
 * Save each file through the production Save worker, which runs two image transfers at once and
 * verifies one at a time, each with the profile its job takes. The hook runs inside the
 * verification slot, optionally for just one fixture. Timings follow verification order.
 */
export async function workerSaves(
	modules: Modules,
	installation: RuntimeInstallation,
	paths: readonly string[],
	concurrency: Concurrency,
	stages: Record<string, number>,
	job: ProfileJob,
	verifying?: {
		path?: string;
		synchronize?: boolean;
		start: (isActive: () => boolean, order: number) => void;
	},
	members = 0,
) {
	const ids = paths.map(() => crypto.randomUUID());
	// A set's members are `/<id>/<position>`, and each serves its set's file.
	const files = new Map<string, string>(ids.map((id, i) => [id, paths[i] ?? ""]));
	const setOf = (url: string | URL) => new URL(url).pathname.split("/")[1] ?? "";
	const contract = members
		? imageJobContract(
				{ ...job, route: "POST /api/generate/submit", operation: job.operation ?? "" },
				null,
				undefined,
				undefined,
				members,
			)
		: null;
	for (const id of ids) await due(modules, installation, id, job, contract);
	const transfers = counter(concurrency, "transfers");
	// The most members of one set in transfer at once: one, when they download serially.
	const perSet = members
		? new Map<string, ReturnType<typeof counter>>(
				ids.map((id) => [id, counter(concurrency, "memberTransfers")]),
			)
		: undefined;
	const verifications = counter(concurrency, "verifications");
	// Follow the selected transfer's buffer into verification without retaining it for sampling.
	const target = verifying?.path === undefined ? undefined : new WeakSet<Buffer>();
	// In the S2 fixture both transfer buffers must be resident before the Adam7 decode.
	// Publishing the other image first would hold a database write during HTTP authentication.
	const pair = verifying?.synchronize
		? { downloaded: Promise.withResolvers<void>(), verifying: Promise.withResolvers<void>() }
		: undefined;
	const deadlineSignal = pair && AbortSignal.timeout(15_000);
	const releasePair = () => {
		pair?.downloaded.resolve();
		pair?.verifying.resolve();
	};
	deadlineSignal?.addEventListener("abort", releasePair, { once: true });
	let verified = 0;
	const autoSave = modules.createAutoSave(installation, {
		readForSave: async () => {
			throw new Error("The harness delivers every link.");
		},
		readability: modules.providerStore(installation).jobReadability,
		transport: fileTransport((url) => files.get(setOf(url)) ?? ""),
		transferImage: (...args) => {
			const transfer = () => transfers.around(() => modules.downloadImage(...args));
			const downloaded = perSet?.get(setOf(args[0]))?.around(transfer) ?? transfer();
			if (!target) return downloaded;
			const selected = files.get(setOf(args[0])) === verifying?.path;
			return downloaded.then(async (bytes) => {
				if (selected) target.add(bytes);
				if (pair) {
					if (selected) await pair.downloaded.promise;
					else {
						pair.downloaded.resolve();
						await pair.verifying.promise;
					}
					deadlineSignal?.throwIfAborted();
				}
				return bytes;
			});
		},
		verify: (...args) =>
			verifications.around(() => {
				const number = ++verified;
				pair?.verifying.resolve();
				if (!target || target.has(args[0]))
					verifying?.start(() => verifications.running === 1 && verified === number, number);
				return timed(stages, `verify${number}`, () => modules.verifyImage(...args));
			}),
	});
	for (const id of ids)
		autoSave.deliver(
			id,
			members
				? {
						set: Array.from({ length: members }, (_, position) => ({
							url: `https://images.example.org/${id}/${position + 1}`,
						})),
					}
				: { url: `https://images.example.org/${id}`, fallback: null },
		);
	autoSave.start();
	// Under budget.qualification.test.ts's 60 s a test, so a slow run fails with this message (G13b).
	const deadline = performance.now() + 55_000;
	let outcomes: (string | null)[] = [];
	try {
		for (;;) {
			await Bun.sleep(10);
			await autoSave.idle();
			outcomes = await Promise.all(ids.map((id) => outcome(modules, installation, id)));
			if (outcomes.every(Boolean)) return outcomes;
			if (performance.now() > deadline) throw new Error("The saves did not finish in time.");
		}
	} finally {
		await autoSave.close();
		deadlineSignal?.removeEventListener("abort", releasePair);
	}
}
