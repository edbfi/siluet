import { expect, spyOn, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp, { type Metadata } from "sharp";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { createGallery } from "../../src/lib/server/services/gallery/gallery";
import { gifForReview } from "../../tests/fixtures/bria-gif";
import { localWebp } from "../../tests/fixtures/local-webp";
import { trackDecodeOverlap } from "./decode-overlap";
import { measure, measureGalleryContention } from "./measure-save";

const refusal =
	"No paired native pixel pipelines were observed in flight while both Gallery read buffers were held. ";

async function fixtures(directory: string, gif = false) {
	const png = join(directory, "gallery.png");
	const input = join(directory, gif ? "input.gif" : "input.webp");
	await sharp({ create: { width: 384, height: 384, channels: 3, background: "#345" } })
		.png()
		.toFile(png);
	await Bun.write(
		input,
		gif ? gifForReview().original : (await localWebp(false, 1024, 1024)).buffer,
	);
	return [png, png, png, input];
}

async function refused(result: ReturnType<typeof measure>) {
	const error: unknown = await result.catch((failure: unknown) => failure);
	expect(error).toBeInstanceOf(Error);
	if (!(error instanceof Error)) throw new Error("The measurement succeeded.");
	expect(error.message.startsWith(refusal)).toBe(true);
	return JSON.parse(error.message.slice(refusal.length)) as NonNullable<
		Awaited<ReturnType<typeof measure>>["decodeOverlap"]
	>;
}

test.serial.each(
	(["Qwen WebP", "Bria GIF"] as const).flatMap((profile) =>
		(["cleaned", "original"] as const).map((mode) => [profile, mode] as const),
	),
)(
	"%s %s measurement rejects serial native pixel pipelines with pending promises",
	async (profile, mode) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-measure-serial-"));
		const gif = profile === "Bria GIF" ? true : undefined;
		const { toBuffer } = sharp.prototype;
		try {
			const paths = await fixtures(directory, gif);
			let next = Promise.resolve();
			let queued = 0;
			let peakPending = 0;
			const processingAtStart: number[] = [];
			sharp.prototype.toBuffer = new Proxy(toBuffer, {
				apply(target, receiver, args) {
					peakPending = Math.max(peakPending, ++queued);
					const running = next.then(() => {
						processingAtStart.push(sharp.counters().process);
						return Reflect.apply(target, receiver, args);
					});
					next = running.then(
						() => {},
						() => {},
					);
					return running.finally(() => queued--);
				},
			});
			const evidence = await refused(
				measure("combined", "8k", paths, { enabled: mode === "cleaned", gif }),
			);
			expect(evidence.paired).toBe(true);
			expect(evidence.dispatched).toHaveLength(1);
			expect(evidence.sample).toBeNull();
			expect(peakPending).toBeGreaterThanOrEqual(2);
			expect(processingAtStart).toEqual(mode === "cleaned" ? [0, 0, 0, 0] : [0, 0, 0]);
		} finally {
			sharp.prototype.toBuffer = toBuffer;
			await rm(directory, { recursive: true, force: true });
		}
	},
	60_000,
);

test.serial("a second Gallery pipeline stays out of the measured pair", async () => {
	const pixels = () =>
		sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#345" } }).raw();
	const first = pixels();
	const extra = pixels();
	const preparation = pixels();
	const firstFinished = Promise.withResolvers<void>();
	const { toBuffer } = sharp.prototype;
	let extraStartedAfterFirst: boolean | undefined;
	let completedFirst = false;
	sharp.prototype.toBuffer = new Proxy(toBuffer, {
		apply(target, receiver, args) {
			const launch = () => Reflect.apply(target, receiver, args);
			// These two would overlap if the extra Gallery call were admitted. The
			// chosen preparation can only start once the chosen Gallery pipeline finishes.
			if (receiver === preparation) return firstFinished.promise.then(launch);
			if (receiver === extra) extraStartedAfterFirst = completedFirst;
			const result = launch();
			if (receiver !== first) return result;
			return Promise.resolve(result).finally(() => {
				completedFirst = true;
				firstFinished.resolve();
			});
		},
	});

	try {
		using trace = trackDecodeOverlap(sharp, () => 2);
		await Promise.all([
			trace.during("gallery", () => first.toBuffer()),
			trace.during("gallery", () => extra.toBuffer()),
			trace.during("preparation", () => preparation.toBuffer()),
		]);
		expect(extraStartedAfterFirst).toBe(true);
		expect(trace.evidence().dispatched).toEqual(["gallery"]);
		expect(trace.evidence().sample).toBeNull();
	} finally {
		sharp.prototype.toBuffer = toBuffer;
	}
});

test.serial.each(["cleaned", "original"] as const)(
	"Qwen %s measurement rejects Gallery metadata overlapping WebP pixel decodes",
	async (mode) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-qwen-metadata-"));
		const { metadata, toBuffer } = sharp.prototype;
		try {
			const paths = await fixtures(directory);
			// Leave the seed read alone. Hold the first Save at metadata until preparation
			// has decoded the original and, in cleaned mode, the metadata-stripped copy.
			const scope = new AsyncLocalStorage<boolean>();
			const webpDecoded = Promise.withResolvers<void>();
			let metadataCalls = 0;
			let remainingDecodes = mode === "cleaned" ? 2 : 1;
			sharp.prototype.metadata = new Proxy(metadata, {
				apply(target, receiver, args) {
					const read = () => Reflect.apply(target, receiver, args);
					if (scope.getStore() && ++metadataCalls === 2) {
						return webpDecoded.promise.then(read);
					}
					return read();
				},
			});
			sharp.prototype.toBuffer = new Proxy(toBuffer, {
				apply(target, receiver, args) {
					const result = Reflect.apply(target, receiver, args);
					if (
						!(result instanceof Promise) ||
						!scope.getStore() ||
						metadataCalls !== 2 ||
						remainingDecodes === 0
					)
						return result;
					return result.then(
						(value: unknown) => {
							if (--remainingDecodes === 0) webpDecoded.resolve();
							return value;
						},
						(error: unknown) => {
							webpDecoded.reject(error);
							throw error;
						},
					);
				},
			});

			const evidence = await refused(
				scope.run(true, () => measure("combined", "8k", paths, { enabled: mode === "cleaned" })),
			);
			expect(evidence.paired).toBe(false);
			expect(evidence.sample).toBeNull();
			expect(metadataCalls).toBe(3);
			expect(remainingDecodes).toBe(0);
		} finally {
			sharp.prototype.metadata = metadata;
			sharp.prototype.toBuffer = toBuffer;
			await rm(directory, { recursive: true, force: true });
		}
	},
	60_000,
);

test.serial.each([
	{ first: "ordinary", late: false, synchronize: false },
	{ first: "adam7", late: false, synchronize: true },
	{ first: "adam7", late: false, synchronize: false },
	{ first: "adam7", late: true, synchronize: false },
] as const)(
	"WAV overlap with Adam7 when $first verifies first (late commit: $late, synchronized: $synchronize)",
	async ({ first, late, synchronize }) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-w1-verify-order-"));
		const installation = await openRuntimeInstallation(join(directory, "studio"));
		const ordinary = join(directory, "ordinary.png");
		const adam7 = join(directory, "adam7.png");
		const saved = join(directory, "saved.png");
		const widths = { ordinary: 384, adam7: 512 };
		const releaseSecond = Promise.withResolvers<void>();
		const secondMetadata = Promise.withResolvers<void>();
		const secondPath = synchronize || first === "ordinary" ? adam7 : ordinary;
		const file = Bun.file;
		const { metadata } = sharp.prototype;
		try {
			for (const [path, width] of [
				[ordinary, widths.ordinary],
				[adam7, widths.adam7],
				[saved, 64],
			] as const) {
				await sharp({ create: { width, height: width, channels: 3, background: "#345" } })
					.png({ progressive: path === adam7 })
					.toFile(path);
			}
			await providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
			const seed = await file(saved).arrayBuffer();
			// In the synchronized case deliver the ordinary file completely before Adam7.
			// Otherwise let the first verifier start before finishing the second transfer.
			using _files = spyOn(Bun, "file").mockImplementation((...args) => {
				const [path] = args;
				const source: Bun.BunFile = Reflect.apply(file, Bun, args);
				if (path === saved)
					return Object.defineProperty(source, "arrayBuffer", { value: async () => seed });
				if (path !== secondPath && !(synchronize && path === ordinary)) return source;
				const stream = source.stream.bind(source);
				return Object.defineProperty(source, "stream", {
					value: () =>
						stream().pipeThrough(
							new TransformStream<Uint8Array, Uint8Array>({
								async transform(chunk, controller) {
									if (path === secondPath) await releaseSecond.promise;
									controller.enqueue(chunk);
								},
								flush() {
									if (synchronize && path === ordinary) releaseSecond.resolve();
								},
							}),
						),
				});
			});
			const verificationOrder: number[] = [];
			let activeMetadata: Promise<Metadata> | undefined;
			sharp.prototype.metadata = new Proxy(metadata, {
				apply(target, receiver, args) {
					const result: Promise<Metadata> = Reflect.apply(target, receiver, args);
					activeMetadata = result.then((value) => {
						if (value.width !== 64) verificationOrder.push(value.width);
						if (verificationOrder.length === 2) secondMetadata.resolve();
						if (!synchronize && value.width === widths[first]) releaseSecond.resolve();
						return value;
					});
					return activeMetadata;
				},
			});
			const prepared: number[] = [];
			const result = await measureGalleryContention(
				installation,
				createGallery(installation),
				[ordinary, adam7, saved],
				async () => {
					// The production verifier starts metadata immediately after the callback.
					await Promise.resolve();
					prepared.push((await activeMetadata)?.width ?? 0);
					if (late) await secondMetadata.promise;
					return "prepared";
				},
				{ synchronize },
			);
			expect(seed.byteLength).toBe(0);
			expect(verificationOrder).toEqual(
				first === "ordinary" ? [widths.ordinary, widths.adam7] : [widths.adam7, widths.ordinary],
			);
			expect(prepared).toEqual([widths.adam7]);
			expect(result.outcomes).toEqual([
				"saved",
				"saved",
				"read",
				"read",
				"read",
				"read",
				"prepared",
			]);
			expect(result.concurrency).toMatchObject({
				transfers: 2,
				verifications: 1,
				reads: 2,
				overlapped: true,
				preparationVerification: first === "ordinary" ? 2 : 1,
				preparedDuringVerify: !late,
			});
		} finally {
			releaseSecond.resolve();
			secondMetadata.resolve();
			sharp.prototype.metadata = metadata;
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
	10_000,
);
