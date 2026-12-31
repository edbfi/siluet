<script lang="ts">
import type { ActivityItem } from "#lib/core/contract.ts";
import { css } from "#styled-system/css";
import { percent } from "./activity.ts";

/** Turns until the provider says how far it is. Its size follows the font size around it. */
let { item }: { item: ActivityItem } = $props();
const done = $derived(percent(item));
</script>

<span
	role="progressbar"
	class={css({
		position: "relative",
		display: "grid",
		placeItems: "center",
		width: "3.4em",
		height: "3.4em",
		color: "ink",
		fontWeight: 600,
		fontVariantNumeric: "tabular-nums",
		letterSpacing: "-0.01em",
		// It goes when the job is done. A press on it still has to open the job.
		pointerEvents: "none",
	})}
	aria-label={item.title}
	aria-valuemin="0"
	aria-valuemax="100"
	aria-valuenow={done ?? undefined}
>
	<svg
		class={css({
			position: "absolute",
			inset: 0,
			width: "100%",
			height: "100%",
			fill: "none",
			strokeWidth: 2.5,
			"&[data-turning]": {
				animation: "turn 1.1s linear infinite",
				// A still arc would look like a share of the way, so a whole ring dims.
				"@media (prefers-reduced-motion: reduce)": {
					animation: "dim 1.2s ease-in-out infinite alternate",
				},
			},
		})}
		data-turning={done === null || undefined}
		viewBox="0 0 40 40"
		aria-hidden="true"
	>
		<circle class={css({ stroke: "line" })} cx="20" cy="20" r="18" />
		<!-- A round end would show as a dot at 0%. -->
		<circle
			class={css({
				stroke: "accent",
				strokeLinecap: "round",
				transition: "stroke-dashoffset 700ms cubic-bezier(0.16, 1, 0.3, 1)",
				_motionReduce: { transition: "none" },
				"[data-turning] > &": { _motionReduce: { strokeDashoffset: 0 } },
				"&[data-empty]": { stroke: "transparent" },
				"@media (forced-colors: active)": { stroke: "Highlight" },
			})}
			data-empty={done === 0 || undefined}
			cx="20"
			cy="20"
			r="18"
			pathLength="100"
			stroke-dasharray="100"
			stroke-dashoffset={100 - (done ?? 28)}
			transform="rotate(-90 20 20)"
		/>
	</svg>
	{#if done !== null}
		<span aria-hidden="true">{done}<small class={css({ fontSize: "0.72em" })}>%</small></span>
	{/if}
</span>
