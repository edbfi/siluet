<script lang="ts">
import type { ActivityItem } from "#lib/shared/activity/activity.ts";
import { activityBytes, activityFigure, progressRange } from "#lib/shared/activity/presentation.ts";
import { progress } from "./activity-strip-styles.ts";

let { item, label }: { item: ActivityItem; label: string } = $props();
const range = $derived(progressRange(activityFigure(item)));
const figure = $derived(range.value === undefined ? undefined : activityBytes(item));
</script>

{#if range.value !== undefined || ("confirming" in item && item.confirming)}
	<div>
		<div
			role="progressbar"
			class={progress.track}
			aria-label={label}
			aria-valuemin="0"
			aria-valuemax={range.max}
			aria-valuenow={range.value}
			aria-valuetext={figure}
		>
			<div
				class={progress.range}
				data-state={range.value === undefined ? "indeterminate" : undefined}
				style:width={range.width}
			></div>
		</div>
		{#if figure}
			<span class={progress.figure} data-transfer-figure aria-hidden="true">{figure}</span>
		{/if}
	</div>
{/if}
