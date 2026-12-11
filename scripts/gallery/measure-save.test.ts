import { expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { briaWebp } from "../../tests/fixtures/bria-webp";
import { measure } from "./measure-save";

test.serial.each(["cleaned", "original"] as const)(
	"Qwen %s measurement rejects Gallery metadata overlapping WebP pixel decodes",
	async (mode) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-qwen-metadata-"));
		const { metadata, toBuffer } = sharp.prototype;
		try {
			const png = join(directory, "gallery.png");
			const webp = join(directory, "input.webp");
			await sharp({
				create: { width: 384, height: 384, channels: 3, background: "#345" },
			})
				.png()
				.toFile(png);
			await Bun.write(webp, (await briaWebp(false, 1024, 1024)).buffer);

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

			const result = scope.run(true, () =>
				measure("combined", "8k", [png, png, png, webp], { enabled: mode === "cleaned" }),
			);
			const refusal = "No pixel decodes overlapped while both Gallery read buffers were held. ";
			const error: unknown = await result.catch((failure: unknown) => failure);
			expect(error).toBeInstanceOf(Error);
			if (!(error instanceof Error)) throw new Error("The measurement succeeded.");
			expect(error.message.startsWith(refusal)).toBe(true);
			const evidence: NonNullable<Awaited<ReturnType<typeof measure>>["decodeOverlap"]> =
				JSON.parse(error.message.slice(refusal.length));
			expect(evidence.overlapMs).toBe(0);
			expect(evidence.gallery).toHaveLength(2);
			expect(evidence.preparation).toHaveLength(mode === "cleaned" ? 2 : 1);
			expect(evidence.heldReads).toHaveLength(2);
			const [, held] = evidence.heldReads;
			for (const { startMs, endMs } of [...evidence.gallery, ...evidence.preparation]) {
				expect(startMs).toBeGreaterThanOrEqual(held.startMs);
				expect(endMs).toBeLessThanOrEqual(held.endMs);
			}
		} finally {
			sharp.prototype.metadata = metadata;
			sharp.prototype.toBuffer = toBuffer;
			await rm(directory, { recursive: true, force: true });
		}
	},
	60_000,
);
