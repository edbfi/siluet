<script lang="ts">
import { css } from "#styled-system/css";
import { referenceAction, requestHelp } from "../studio/request-styles.ts";
import type { RatioFollower } from "./ratio-follower.svelte.ts";

// The last option change, why a link's shape is unknown, and the offer to match a source again.
let {
	status,
	linkLine,
	ratio,
	onmatch,
}: { status: string; linkLine: string; ratio: RatioFollower; onmatch: () => void } = $props();
</script>

<p
	class={[requestHelp, css({ _empty: { position: "absolute" } })]}
	role="status"
	data-option-status
>
	{status}
</p>
{#if linkLine}
	<p class={requestHelp}>{linkLine}</p>
{/if}
{#if ratio.notice}
	{@const notice = ratio.notice}
	<div class={css({ display: "grid", gap: "0.25rem" })}>
		<p class={requestHelp}>{notice.text}</p>
		<button class={referenceAction} type="button" onclick={onmatch}>{notice.button}</button>
	</div>
{/if}
