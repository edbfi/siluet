<script lang="ts">
import { type ActivityItem, percent } from "./activity.ts";
import * as strip from "./activity-strip-styles.ts";

let { item }: { item: ActivityItem } = $props();
const done = $derived(percent(item));
</script>

<div
	role="progressbar"
	class={strip.track}
	aria-label={item.title}
	aria-valuemin="0"
	aria-valuemax="100"
	aria-valuenow={done ?? undefined}
>
	<div
		class={strip.range}
		data-state={done === null ? "indeterminate" : undefined}
		style:width={done === null ? undefined : `${done}%`}
	></div>
</div>
