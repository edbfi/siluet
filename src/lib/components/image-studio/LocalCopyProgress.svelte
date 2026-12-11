<script lang="ts">
import { useProgress } from "@ark-ui/svelte/progress";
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
	animation: "localCopyCleaning 1.4s ease-in-out infinite alternate",
	_motionReduce: { animation: "none", marginInline: "auto" },
});

const count = new Intl.NumberFormat("en-US");
const progress = $derived(copy.progress);
const bytes = $derived(progress?.phase === "sending" ? progress.bytes : null);
const id = $props.id();
const bar = useProgress(() => ({ id, value: bytes?.loaded ?? null, max: bytes?.total ?? 100 }));
const figure = $derived(
	bytes ? `${count.format(bytes.loaded)} of ${count.format(bytes.total)} bytes sent` : undefined,
);
</script>

<div {...bar().getRootProps()}>
	<div
		{...bar().getTrackProps()}
		role="progressbar"
		class={track}
		aria-label={`${copy.progressLabel} · ${label}`}
		aria-valuetext={figure}
	>
		<div {...bar().getRangeProps()} class={[fill, !bytes && sweep]}></div>
	</div>
</div>
{#if figure}
	<p
		class={css({ fontSize: "0.82rem", color: "muted", fontVariantNumeric: "tabular-nums" })}
		aria-hidden="true"
	>
		{figure}
	</p>
{/if}
