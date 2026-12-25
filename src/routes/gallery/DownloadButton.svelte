<script lang="ts">
import { downloadFile } from "#lib/media/download.ts";
import type { MediaItem } from "#lib/media/types.ts";
import { studioButton } from "#styled-system/recipes";

let { item }: { item: MediaItem } = $props();
let pending = $state(false);
let failed = $state(false);

async function start() {
	pending = true;
	failed = false;
	try {
		await downloadFile(item.id);
	} catch {
		failed = true;
	} finally {
		pending = false;
	}
}
</script>

<button
	type="button"
	class={studioButton({ appearance: "secondary" })}
	disabled={pending}
	onclick={start}
	aria-label={`Download ${item.name}`}
>
	Download
</button>
{#if failed}
	<p role="alert">The download did not start. Try again.</p>
{/if}
