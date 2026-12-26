const maxBytes = 64 * 1024 * 1024;

/**
 * Load an image without the worker, through the page's own authenticated `fetch`. The caller revokes
 * the returned address.
 */
export async function loadImage(url: string, signal: AbortSignal) {
	const response = await fetch(url, { cache: "no-store", signal });
	const type = response.headers.get("content-type") ?? "";
	const reader = response.body?.getReader();
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	try {
		if (!response.ok || !reader || !type.startsWith("image/")) throw new Error("No image.");
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return URL.createObjectURL(new Blob(chunks, { type }));
			size += value.byteLength;
			if (size > maxBytes) throw new Error("The image is too large.");
			chunks.push(value);
		}
	} finally {
		void reader?.cancel().catch(() => {});
	}
}
