<script lang="ts">
import { progressRange } from "#lib/shared/activity/presentation.ts";
import { grouped } from "#lib/shared/text.ts";
import { css } from "#styled-system/css";
import type { LocalCopy } from "./local-copy.svelte.ts";

let { copy, label }: { copy: LocalCopy; label: string } = $props();

const track = css({
	inlineSize: "100%",
	blockSize: "0.375rem",
	borderRadius: "full",
	overflow: "hidden",
	background: "line",
	"@media (forced-colors: active)": { outline: "1px solid CanvasText" },
});
const fill = css({
	display: "block",
	blockSize: "100%",
	background: "accent",
	"@media (forced-colors: active)": { background: "Highlight", forcedColorAdjust: "none" },
});
const sweep = css({
	inlineSize: "33.333%",
	animation: "localCopyWaiting 1.4s ease-in-out infinite alternate",
	_motionReduce: { animation: "none", marginInline: "auto" },
});

const progress = $derived(copy.progress);
const bytes = $derived(progress?.phase === "sending" ? progress.bytes : null);
const range = $derived(progressRange(bytes?.loaded ?? null, bytes?.total));
const figure = $derived(
	range.value === undefined
		? undefined
		: `${grouped(range.value)} of ${grouped(range.max)} bytes sent`,
);
</script>

<div
	role="progressbar"
	class={track}
	aria-label={`${copy.progressLabel} · ${label}`}
	aria-valuemin="0"
	aria-valuemax={range.max}
	aria-valuenow={range.value}
	aria-valuetext={figure}
>
	<div class={[fill, range.value === undefined && sweep]} style:width={range.width}></div>
</div>
{#if figure}
	<p
		class={css({ fontSize: "0.82rem", color: "muted", fontVariantNumeric: "tabular-nums" })}
		aria-hidden="true"
	>
		{figure}
	</p>
{/if}
