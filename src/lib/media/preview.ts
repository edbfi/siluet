import { automaticHeader } from "#lib/core/contract.ts";
import { mediaUrl } from "#lib/core/media.ts";
import { capturePoster } from "./poster.ts";
import { mediaReady } from "./worker-client.ts";

let last: Promise<void> = Promise.resolve();
const posters = new Map<string, ReturnType<typeof queue>>();

function queue(id: string) {
	const controller = new AbortController();
	const { signal } = controller;
	const still = last
		.then(async () => {
			if (signal.aborted) return null;
			if (!(await mediaReady()) || signal.aborted) return null;
			const blob = await capturePoster(mediaUrl(id), signal);
			if (!blob || signal.aborted) return null;
			const headers = { [automaticHeader]: "true" };
			void fetch(`${mediaUrl(id)}/poster`, { method: "PUT", headers, body: blob }).catch(() => {});
			return blob;
		})
		.catch(() => null);
	last = still.then(() => {});
	return { controller, still, users: 0 };
}

/** Share one capture across mounted tiles. The studio keeps the still for the next visit. */
export function posterOf(id: string, signal: AbortSignal) {
	const poster = posters.get(id) ?? queue(id);
	posters.set(id, poster);
	poster.users++;
	signal.addEventListener(
		"abort",
		() => {
			if (--poster.users) return;
			poster.controller.abort();
			posters.delete(id);
		},
		{ once: true },
	);
	return poster.still;
}
