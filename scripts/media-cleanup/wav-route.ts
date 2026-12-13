import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { maxWavSentBytes } from "../../src/lib/shared/media-staging/limits";
import type { BudgetEvent, GalleryPaths } from "./wav-budget-server";
import { type WavSize, wavSizes } from "./wav-budgets";
import { connectWavOwner, readStage, verifyStage, withWavListener } from "./wav-listener";

function requireDispatchOverlap({ dispatchOverlapBytes }: { dispatchOverlapBytes?: number }) {
	if (
		dispatchOverlapBytes === undefined ||
		!Number.isSafeInteger(dispatchOverlapBytes) ||
		dispatchOverlapBytes <= 0 ||
		dispatchOverlapBytes >= maxWavSentBytes
	)
		throw new Error("Preparation did not overlap a partially streamed upload.");
	return dispatchOverlapBytes;
}

async function measureStage(
	origin: string,
	token: string,
	directory: string,
	path: string,
	attachedBytes: WavSize,
	clean: boolean,
	startWorkload: (client: Awaited<ReturnType<typeof connectWavOwner>>) => Promise<void>,
	committed: () => void,
) {
	const client = await connectWavOwner(origin, token, clean);
	const file = Bun.file(path);
	if ((await stat(path)).size !== attachedBytes) throw new Error("Unexpected S2 attachment size.");
	const draft = client.draft();
	const scratch = join(directory, "scratch", "av");
	await startWorkload(client);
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
		!(await readdir(scratch)).includes(descriptor.handle)
	)
		throw new Error("Unexpected S2 prepared fixture.");
	await verifyStage(join(scratch, descriptor.handle), preparedBytes, descriptor.digest);
	await draft.discard();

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
		let concurrent:
			| {
					request: ReturnType<
						ReturnType<Awaited<ReturnType<typeof connectWavOwner>>["draft"]>["start"]
					>;
					discard: () => Promise<void>;
			  }
			| undefined;
		let second: Promise<void> | undefined;
		try {
			const route = await measureStage(
				listener.origin,
				listener.token,
				directory,
				path,
				attachedBytes,
				clean,
				async (client) => {
					if (!gallery) return;
					const verifying = listener.next("verifying");
					const preparing = listener.next("preparing");
					const bytes = await Bun.file(path).bytes();
					listener.send({ paths: gallery });
					await verifying;
					second = preparing.then(() => {
						const draft = client.draft();
						const request = draft.start(bytes, Math.floor(bytes.length / 2));
						void request.reply.catch(() => {});
						concurrent = { request, discard: draft.discard };
						listener.send("prepare-with-receive");
					});
				},
				() => {
					sample = listener.next("measured");
					listener.send("committed");
				},
			);
			await second;
			const measured = await sample;
			if (concurrent) {
				concurrent.request.finish();
				await readStage(await concurrent.request.reply);
				await concurrent.discard();
			}
			for (const kind of ["av", "source"])
				if ((await readdir(join(directory, "scratch", kind))).length)
					throw new Error("The S2 route left a scratch file.");
			if (measured?.pid !== listener.pid || Boolean(measured.gallery) !== Boolean(gallery))
				throw new Error("The S2 measurement did not come from the expected listener.");
			return {
				...route,
				peakBytes: measured.maxRSS * unit,
				serverPid: listener.pid,
				gallery: measured.gallery,
				...(gallery && { dispatchOverlapBytes: requireDispatchOverlap(measured) }),
			};
		} finally {
			concurrent?.request.close();
		}
	});
}

export type WavRouteMeasurement = Awaited<ReturnType<typeof measureWavRoute>>;

async function measureImageContention(
	build: string,
	directory: string,
	path: string,
	unit: number,
) {
	return withWavListener(build, directory, async (listener) => {
		const sample = listener.next("measured");
		listener.send({ image: path });
		const measured = await sample;
		if (measured.pid !== listener.pid || measured.imageElapsedMs === undefined)
			throw new Error("Missing listener measurement for image preparation with dispatch.");
		return {
			peakBytes: measured.maxRSS * unit,
			elapsedMs: measured.imageElapsedMs,
			dispatchOverlapBytes: requireDispatchOverlap(measured),
		};
	});
}

if (import.meta.main) {
	const [build, directory, path, sizeArg, cleaning, unitArg, ...gallery] = Bun.argv.slice(2);
	if (sizeArg === "--image") {
		const unit = Number(cleaning);
		if (!build || !directory || !path || (unit !== 1 && unit !== 1024) || unitArg !== undefined)
			throw new Error("Invalid S2 image preparation measurement arguments.");
		console.log(JSON.stringify(await measureImageContention(build, directory, path, unit)));
	} else {
		const size = wavSizes.find((bytes) => String(bytes) === sizeArg);
		const unit = Number(unitArg);
		const [png, adam7, saved] = gallery;
		if (
			!build ||
			!directory ||
			!path ||
			!size ||
			(cleaning !== "clean" && cleaning !== "original") ||
			(unit !== 1 && unit !== 1024) ||
			(gallery.length !== 0 && gallery.length !== 3)
		)
			throw new Error("Invalid S2 route measurement arguments.");
		console.log(
			JSON.stringify(
				await measureWavRoute(
					build,
					directory,
					path,
					size,
					cleaning === "clean",
					unit,
					png && adam7 && saved ? [png, adam7, saved] : undefined,
				),
			),
		);
	}
}
