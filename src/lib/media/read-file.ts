import type { MediaItem } from "#lib/core/media.ts";

/** Reads the studio's answer for a saved file whole. Nothing is returned once it exceeds `limit`. */
export async function readFile(
	response: Response,
	{ name, type }: Pick<MediaItem, "name" | "type">,
	limit: number,
	onprogress: (loaded: number) => void,
) {
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let loaded = 0;
	const reader = response.body?.getReader();
	try {
		for (;;) {
			const part = await reader?.read();
			if (!part || part.done) return new File(chunks, name, { type });
			loaded += part.value.byteLength;
			if (loaded > limit) return;
			chunks.push(part.value);
			onprogress(loaded);
		}
	} finally {
		void reader?.cancel().catch(() => {});
	}
}
