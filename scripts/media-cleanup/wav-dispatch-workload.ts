import { createHash } from "node:crypto";
import { toapisAudioUploadUrl } from "../../src/lib/server/providers/toapis/upload";
import { pinUploadPost } from "../../src/lib/server/providers/upload-post";
import { uploadFile } from "../../src/lib/server/services/file-edit/transfer";
import { uploadBounds } from "../../src/lib/server/services/file-edit/upload-policy";
import { stageChunkBytes } from "../../src/lib/server/services/media-staging/stage-readers";
import { type FileStages, maxStageBytes } from "../../src/lib/server/services/media-staging/stages";
import { maxWavSentBytes } from "../../src/lib/shared/media-staging/limits";

/** Add the real dispatch buffer and one streamed upload to the combined listener sample. */
export async function wavDispatchWorkload(stages: FileStages) {
	const session = { owner: "fixture", session: "fixture" };
	const scope = () => ({ ...session, draft: crypto.randomUUID() });
	const image = await imageStage();
	const slab = new Uint8Array(stageChunkBytes).fill(0x55);
	const hash = createHash("sha256");
	const audio = await stages.put(scope(), {
		mime: "audio/wav",
		transform: "none",
		rotated: false,
		width: 0,
		height: 0,
		wav: { duration: 15, channels: 2, sampleRate: 48_000, bitsPerSample: 24 },
		revision: 0,
		size: maxWavSentBytes,
		async write(file) {
			for (let offset = 0; offset < maxWavSentBytes; ) {
				const part = slab.subarray(0, Math.min(stageChunkBytes, maxWavSentBytes - offset));
				const { bytesWritten } = await file.write(part, 0, part.length, offset);
				if (!bytesWritten) throw new Error("The dispatch fixture could not write its stage.");
				hash.update(part.subarray(0, bytesWritten));
				offset += bytesWritten;
			}
			return hash.digest("hex");
		},
	});
	const claim = await stages.claimAll(session, [audio, image], "budget", async () => true);
	if (!("held" in claim)) throw new Error("Missing the mixed dispatch fixture claim.");
	const { held } = claim;
	const open = await (async () => {
		try {
			const stream = held.stream?.(0);
			if (
				!stream ||
				!held.tryBuffer() ||
				stages.buffered !== maxStageBytes ||
				(await held.check?.()) !== null
			)
				throw new Error("The mixed dispatch fixture has the wrong reservation.");
			// Touch the entire dispatch buffer before measuring resident memory.
			await held.next(1);
			return stream;
		} catch (error) {
			await held.release();
			throw error;
		}
	})();
	return {
		async during<T>(work: () => Promise<T>) {
			const firstPull = Promise.withResolvers<number>();
			const prepared = Promise.withResolvers<void>();
			const sent = send(firstPull.resolve, prepared.promise);
			const preparation = (async () => {
				try {
					const dispatchOverlapBytes = await Promise.race([
						firstPull.promise,
						sent.then(() => {
							throw new Error("The upload completed before preparation.");
						}),
					]);
					if (
						dispatchOverlapBytes <= 0 ||
						dispatchOverlapBytes >= audio.size ||
						stages.buffered !== maxStageBytes
					)
						throw new Error("Missing an active upload and its dispatch buffer.");
					const value = await work();
					if (stages.buffered !== maxStageBytes)
						throw new Error("Preparation outlasted the dispatch reservation.");
					return { value, dispatchOverlapBytes };
				} finally {
					prepared.resolve();
				}
			})();
			const [completed, uploaded] = await Promise.allSettled([preparation, sent]);
			if (completed.status === "rejected") throw completed.reason;
			if (uploaded.status === "rejected") throw uploaded.reason;
			return completed.value;
		},
		release: held.release,
	};

	async function send(firstPull: (bytes: number) => void, prepared: Promise<void>) {
		// The fixture preload routes the pinned POST to the parent's loopback receiver.
		if (Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) !== globalThis.fetch)
			throw new Error("Missing the loopback upload fixture.");
		const post = await pinUploadPost(toapisAudioUploadUrl, uploadBounds("toapis", audio.size));
		const source = await open();
		let pulledBytes = 0;
		const result = await uploadFile(
			"toapis",
			"fixture-key",
			audio,
			{
				...source,
				async next(bytes) {
					if (bytes.length > stageChunkBytes) throw new Error("An upload pull exceeded 64 KiB.");
					// Keep the request partially sent until preparation has finished.
					if (pulledBytes >= audio.size - stageChunkBytes) await prepared;
					return source.next(bytes);
				},
			},
			post,
			{
				onSent(bytes) {
					if (!pulledBytes) firstPull(bytes);
					pulledBytes = bytes;
				},
			},
		);
		if (result.kind !== "ready") throw new Error("The dispatch fixture did not settle.");
	}

	async function imageStage() {
		const bytes = new Uint8Array(maxStageBytes).fill(0x31);
		return stages.put(scope(), {
			mime: "image/png",
			transform: "none",
			bytes,
			size: bytes.length,
			digest: createHash("sha256").update(bytes).digest("hex"),
			revision: 0,
			rotated: false,
			width: 1,
			height: 1,
		});
	}
}
