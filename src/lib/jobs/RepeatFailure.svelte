<script lang="ts">
import { priceText } from "#lib/core/price-text.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { filePage } from "./file-page.ts";
import { getWorkspace } from "./workspace.svelte.ts";

let { job, away = false }: { job: string; away?: boolean } = $props();
const workspace = getWorkspace();
const send = $derived(workspace.repeating(job));
const failed = $derived(send && workspace.failedSends(send.output, job));
</script>

{#if send && failed}
	<p
		role="alert"
		class={css({ flex: "1 1 16rem", overflowWrap: "anywhere", fontSize: "0.875rem" })}
	>
		{#if away}
			<a href={filePage(job)} class={textAction}
				>{send.output === "image" ? "Image" : "Video"} repeat</a
			>
			· {priceText(send.request.estimate, 1)} ·
		{/if}
		{#if failed.unknown}
			The first attempt may have arrived. Retrying won’t submit it twice.
		{/if}
		{failed.message}
	</p>
	<div class={css({ display: "flex", gap: "1rem", flexWrap: "wrap" })}>
		<button type="button" class={textAction} onclick={failed.retry}>Try again</button>
		<button type="button" class={textAction} onclick={failed.dismiss}>Dismiss</button>
	</div>
{/if}
