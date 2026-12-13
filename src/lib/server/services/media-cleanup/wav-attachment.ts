import { maxWavAttachedBytes, WavPreparationError } from "./wav";

/** In-memory W1 measurement baseline. The streamed listener uses createSourceReceiver. */
export async function readWavAttachment(
	{
		body,
		headers,
		signal: requestSignal,
	}: Pick<Request, "body" | "headers"> & {
		signal?: AbortSignal;
	},
	{
		deadline,
		signal = requestSignal,
	}: {
		deadline: number;
		/** The request signal combined with any installation shutdown signal. */
		signal?: AbortSignal;
	},
) {
	if (!body) throw new WavPreparationError("attachment-length");
	const reader = body.getReader();
	const check = () => {
		if (performance.now() >= deadline) throw new WavPreparationError("timeout");
		if (signal?.aborted) throw new WavPreparationError("cancelled");
	};
	const read = async (size: number) => {
		// Only return this exact-size buffer after the stream has supplied every byte.
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (;;) {
			const chunk = await reader.read();
			check();
			if (chunk.done) {
				if (offset !== size) throw new WavPreparationError("attachment-length");
				return bytes;
			}
			if (!(chunk.value instanceof Uint8Array) || chunk.value.byteLength > size - offset)
				throw new WavPreparationError("attachment-length");
			bytes.set(chunk.value, offset);
			offset += chunk.value.byteLength;
		}
	};

	// Stop waiting even if the request stream's pending read fails to settle on cancellation.
	const interrupted = Promise.withResolvers<never>();
	const abort = () => interrupted.reject(new WavPreparationError("cancelled"));
	signal?.addEventListener("abort", abort, { once: true });
	const timer = setTimeout(
		() => interrupted.reject(new WavPreparationError("timeout")),
		Math.ceil(deadline - performance.now()),
	);
	try {
		check();
		const declared = headers.get("content-length");
		if (!declared || !/^\d+$/.test(declared)) throw new WavPreparationError("attachment-length");
		const size = Number(declared);
		if (size > maxWavAttachedBytes) throw new WavPreparationError("attached-size");
		if (size === 0) throw new WavPreparationError("attachment-length");
		const bytes = await Promise.race([read(size), interrupted.promise]);
		check();
		return bytes;
	} catch (error) {
		void reader.cancel().catch(() => {});
		check();
		throw error;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", abort);
		reader.releaseLock();
	}
}
