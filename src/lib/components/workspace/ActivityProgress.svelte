<script lang="ts">
import { Progress } from "@ark-ui/svelte/progress";
import type { ActivityItem } from "#lib/shared/activity/activity.ts";
import { activityBytes, activityFigure } from "#lib/shared/activity/presentation.ts";
import { progress } from "./activity-strip-styles.ts";

let { item, label }: { item: ActivityItem; label: string } = $props();
const value = $derived(activityFigure(item));
const figure = $derived(value === null ? undefined : activityBytes(item));
</script>

{#if value !== null || ("confirming" in item && item.confirming)}
	<Progress.Root {value}>
		<Progress.Track class={progress.track} aria-label={label} aria-valuetext={figure}>
			<Progress.Range class={progress.range} />
		</Progress.Track>
		{#if figure}
			<span class={progress.figure} data-transfer-figure aria-hidden="true">{figure}</span>
		{/if}
	</Progress.Root>
{/if}
