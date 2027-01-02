import type { MediaKind } from "#lib/core/form/media.ts";

/** A local file in a draft. Its ID stands in the request until the server has a link for it. */
export type Attachment = {
	id: string;
	name: string;
	kind: MediaKind;
	/** Absent when the draft comes from an earlier job, and while a saved file is read. */
	file?: File;
	/** Already prepared in the studio. The original bytes never need to leave it. */
	retained?: true;
	/** The file in Gallery that it is a copy of. */
	saved?: { id: string; type: string; size: number };
	/** Length of a clip, once the browser has read it. 0 when it cannot tell for a saved one. */
	seconds?: number;
};

export type Upload =
	| { state: "sending"; loaded: number; total?: number }
	/** `as-is`: the provider gets the file unchanged, with any metadata it has. */
	| { state: "done"; treatment: "cleaned" | "as-is" }
	/** `uncleaned`: metadata could not be removed, so the user decides whether to send the file. */
	| { state: "failed"; message: string; uncleaned?: boolean };

/** Only measured lengths count, both in the price shown and in the request that saves it. */
export function clipSeconds(attachments: Attachment[]): Record<string, number> {
	return Object.fromEntries(
		attachments.flatMap(({ id, seconds = 0 }) =>
			seconds > 0 && Number.isFinite(seconds) ? [[id, seconds] as const] : [],
		),
	);
}

/** Reads how long a clip is. Nothing is returned when the browser cannot tell. */
export async function readSeconds(file: File, kind: "video" | "audio") {
	const player = document.createElement(kind);
	const url = URL.createObjectURL(file);
	try {
		return await new Promise<number | undefined>((resolve) => {
			const finish = () => resolve(Number.isFinite(player.duration) ? player.duration : undefined);
			player.preload = "metadata";
			player.onerror = () => resolve(undefined);
			player.ondurationchange = () => Number.isFinite(player.duration) && finish();
			player.onloadedmetadata = () => {
				if (Number.isFinite(player.duration)) return finish();
				// Recordings made in a browser state no length until the end has been reached.
				player.onseeked = finish;
				player.currentTime = Number.MAX_SAFE_INTEGER;
			};
			player.src = url;
		});
	} finally {
		player.removeAttribute("src");
		player.load();
		URL.revokeObjectURL(url);
	}
}
