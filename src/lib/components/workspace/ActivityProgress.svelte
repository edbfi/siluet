<script lang="ts">
import { useProgress } from "@ark-ui/svelte/progress";
import type { ActivityItem } from "#lib/shared/activity/activity.ts";
import { activityBytes, activityFigure } from "#lib/shared/activity/presentation.ts";
import { progress } from "./activity-strip-styles.ts";

let { item, label }: { item: ActivityItem; label: string } = $props();
const value = $derived(activityFigure(item));
const figure = $derived(value === null ? undefined : activityBytes(item));
const id = $props.id();
const bar = useProgress(() => ({ id, value }));
</script>

{#if value !== null || ("confirming" in item && item.confirming)}
	<div {...bar().getRootProps()}>
		<div
			{...bar().getTrackProps()}
			role="progressbar"
			class={progress.track}
			aria-label={label}
			aria-valuetext={figure}
		>
			<div {...bar().getRangeProps()} class={progress.range}></div>
		</div>
		{#if figure}
			<span class={progress.figure} data-transfer-figure aria-hidden="true">{figure}</span>
		{/if}
	</div>
{/if}
