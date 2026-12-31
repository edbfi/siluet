import { onDestroy } from "svelte";
import { type MediaItem, shownAs } from "#lib/core/media.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { beforeNavigate, goto } from "$app/navigation";
import { page } from "$app/state";
import { getWorkspace } from "./workspace.svelte.ts";

type Use = { output: OutputKind; name: string; title: string };
const uses: Record<OutputKind, Use[]> = {
	image: [
		{
			output: "image",
			name: "Use in an image",
			title: "Image-to-image, to edit or as a reference",
		},
		{
			output: "video",
			name: "Make into a video",
			title: "Image-to-video, as a frame or a reference",
		},
	],
	// Hardly any model that makes images takes a clip.
	video: [
		{
			output: "video",
			name: "Use in a video",
			title: "Video-to-video, to edit, extend or as a reference",
		},
	],
};
/** What a saved file can be the input of. */
export function usesOf({ type }: MediaItem) {
	const kind = shownAs(type);
	return kind ? uses[kind] : [];
}

/**
 * Takes the file on screen into a draft and opens its studio. Only Send there sends it. `report` gets
 * the reason when a file cannot be used, and an empty text before each try.
 */
export function fileUse(report: (problem: string) => void) {
	const workspace = getWorkspace();
	let left = new AbortController();
	const cancel = () => left.abort();
	// The page stays until the next one is loaded, and must not call the user back by then. A download
	// looks like an unload, though the page stays.
	beforeNavigate(({ willUnload }) => {
		if (!willUnload) cancel();
	});
	onDestroy(cancel);
	let busy = $state(false);
	return {
		cancel,
		get busy() {
			return busy;
		},
		async start(item: MediaItem, output: OutputKind) {
			if (busy) return;
			busy = true;
			report("");
			left = new AbortController();
			const { signal } = left;
			try {
				const problem = await workspace.take(output, item, signal);
				if (signal.aborted) return;
				if (problem) report(problem);
				// The form there brings the file into view by itself.
				else if (page.url.pathname !== `/${output}`) await goto(`/${output}`, { reset: false });
			} finally {
				busy = false;
			}
		},
	};
}
