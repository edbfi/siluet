import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { maxWavSentBytes } from "../../src/lib/shared/media-staging/limits";
import type { BudgetEvent, GalleryPaths } from "./wav-budget-server";
import { type WavSize, wavSizes } from "./wav-budgets";
import { connectWavOwner, readStage, verifyStage, withWavListener } from "./wav-listener";

async function measureStage(
	origin: string,
	token: string,
	directory: string,
	path: string,
	attachedBytes: WavSize,
	clean: boolean,
	startWorkload: () => Promise<void>,
	committed: () => void,
) {
	const client = await connectWavOwner(origin, token, clean);
	const file = Bun.file(path);
	if ((await stat(path)).size !== attachedBytes) throw new Error("Unexpected W1 attachment size.");
	const draft = client.draft();
	const scratch = join(directory, "scratch", "image");
	await startWorkload();
	const start = performance.now();
	const response = await draft.post(file);
	const elapsedMs = performance.now() - start;
	// A 200 only follows the awaited scratch commit. Tell the Gallery process immediately.
	if (response.ok) committed();
	const result = await readStage(response);
	const { descriptor } = result;
	const preparedBytes = clean ? 68 + 15 * 48_000 * 2 * 3 : attachedBytes;
	if (
		descriptor.draft !== draft.id ||
		descriptor.size !== preparedBytes ||
		descriptor.transform !== (clean ? "none" : "original") ||
		result.enabled !== clean ||
		result.revision !== (clean ? 0 : 1) ||
		result.wav?.duration !== 15 ||
		result.wav.sampleRate !== 48_000 ||
		result.wav.bitsPerSample !== 24 ||
		result.wav.channels !== 2 ||
		(await readdir(scratch)).join() !== descriptor.handle
	)
		throw new Error("Unexpected W1 prepared fixture.");
	await verifyStage(join(scratch, descriptor.handle), preparedBytes, descriptor.digest);
	await draft.discard();
	if ((await readdir(scratch)).length) throw new Error("The W1 route left a scratch file.");
	return {
		attachedBytes,
		preparedBytes,
		withinSendLimit: preparedBytes <= maxWavSentBytes,
		elapsedMs,
	};
}

async function measureWavRoute(
	build: string,
	directory: string,
	path: string,
	attachedBytes: WavSize,
	clean: boolean,
	unit: number,
	gallery?: GalleryPaths,
) {
	return withWavListener(build, directory, async (listener) => {
		let sample: Promise<Extract<BudgetEvent, { type: "measured" }>> | undefined;
		const route = await measureStage(
			listener.origin,
			listener.token,
			directory,
			path,
			attachedBytes,
			clean,
			async () => {
				if (!gallery) return;
				const verifying = listener.next("verifying");
				listener.send({ paths: gallery });
				await verifying;
			},
			() => {
				sample = listener.next("measured");
				listener.send("committed");
			},
		);
		const measured = await sample;
		if (measured?.pid !== listener.pid || Boolean(measured.gallery) !== Boolean(gallery))
			throw new Error("The W1 measurement did not come from the expected listener.");
		return {
			...route,
			peakBytes: measured.maxRSS * unit,
			serverPid: listener.pid,
			gallery: measured.gallery,
		};
	});
}

export type WavRouteMeasurement = Awaited<ReturnType<typeof measureWavRoute>>;

if (import.meta.main) {
	const [build, directory, path, sizeArg, cleaning, unitArg, ...gallery] = Bun.argv.slice(2);
	const size = wavSizes.find((bytes) => String(bytes) === sizeArg);
	const unit = Number(unitArg);
	const [first, second, saved] = gallery;
	if (
		!build ||
		!directory ||
		!path ||
		!size ||
		(cleaning !== "clean" && cleaning !== "original") ||
		(unit !== 1 && unit !== 1024) ||
		(gallery.length !== 0 && gallery.length !== 3)
	)
		throw new Error("Invalid W1 route measurement arguments.");
	console.log(
		JSON.stringify(
			await measureWavRoute(
				build,
				directory,
				path,
				size,
				cleaning === "clean",
				unit,
				first && second && saved ? [first, second, saved] : undefined,
			),
		),
	);
}
