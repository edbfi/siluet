<script lang="ts">
import { onDestroy } from "svelte";
import {
	downloadPrivate,
	exportOnMachine,
	type MediaKind,
	MediaUnavailable,
} from "./private-media.ts";

let {
	available = true,
	src,
	downloadUrl = src,
	mime = "application/octet-stream",
	kind,
	name,
	size,
	actions,
	status,
	onunavailable,
	oninterrupted,
	checkChosenFile = $bindable(),
}: {
	available?: boolean;
	src: string;
	downloadUrl?: string;
	mime?: string;
	kind: MediaKind;
	name: string;
	size: number;
	actions: string;
	status: string;
	onunavailable?: () => void;
	oninterrupted?: () => void;
	checkChosenFile?: boolean;
} = $props();
const picker = (
	globalThis as typeof globalThis & {
		showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
	}
).showSaveFilePicker?.bind(globalThis);
let active = $state<AbortController>();
let message = $state("");
onDestroy(() => active?.abort());

// Keep the chosen member fixed even when the owner selects another while the picker is open.
async function save(choose?: typeof picker) {
	if (active || !available) return;
	const controller = new AbortController();
	active = controller;
	const original = { src, downloadUrl, mime, kind, name, size };
	let file: FileSystemFileHandle | undefined;
	message = "Saving…";
	try {
		if (choose) {
			file = await choose({ suggestedName: original.name });
			controller.signal.throwIfAborted();
			await downloadPrivate(
				original.downloadUrl,
				original.mime,
				original.kind,
				original.name,
				original.size,
				{ file, controller },
			);
			checkChosenFile = false;
			message = `Saved ${file.name}.`;
		} else {
			message = await exportOnMachine(original.src, controller.signal);
		}
	} catch (error) {
		if (error instanceof MediaUnavailable && !controller.signal.aborted) {
			message = "File unavailable.";
			if (src === original.src) onunavailable?.();
		} else if (!choose) {
			message =
				"A copy may already exist. Check the exports folder on the Siluet machine before retrying.";
		} else if (file) {
			message = "Save interrupted.";
			if (!controller.signal.aborted && src === original.src) oninterrupted?.();
		} else {
			message =
				error instanceof DOMException && error.name === "AbortError"
					? "Cancelled."
					: "Could not open the file picker.";
		}
		if (file) checkChosenFile = true;
	} finally {
		active = undefined;
	}
}
</script>

<p class={status} role="status">
	{message}{checkChosenFile ? " Check the chosen file. It may be empty." : ""}
</p>
{#if active || available}
	<div class={actions}>
		{#if picker && available}
			<button type="button" disabled={!!active} onclick={() => save(picker)}>
				Download to chosen file
			</button>
		{/if}
		<button type="button" onclick={() => (active ? active.abort() : save())}>
			{active ? "Cancel export" : "Export on this machine"}
		</button>
	</div>
{/if}
