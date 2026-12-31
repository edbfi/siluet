import { automaticHeader } from "#lib/core/contract.ts";
import { type MediaItem, mediaUrl } from "#lib/core/media.ts";
import { capturePoster } from "./poster.ts";
import { mediaReady } from "./worker-client.ts";

const posters = new Map<string, Promise<string | null>>();
let last: Promise<unknown> = Promise.resolve();

/**
 * A still for a video that has none yet, as an address for this page. The studio keeps it for the next
 * visit. Videos are read one at a time.
 */
export function posterOf({ id }: MediaItem) {
	let poster = posters.get(id);
	if (!poster) {
		poster = last.then(async () => {
			const still = (await mediaReady()) ? await capturePoster(mediaUrl(id)) : null;
			if (!still) return null;
			const headers = { [automaticHeader]: "true" };
			void fetch(`${mediaUrl(id)}/poster`, { method: "PUT", headers, body: still }).catch(() => {});
			return URL.createObjectURL(still);
		});
		last = poster;
		posters.set(id, poster);
	}
	return poster;
}
