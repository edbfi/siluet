<script lang="ts">
import type { ActivityItem } from "#lib/core/contract.ts";
import { percent } from "./activity.ts";
import * as styles from "./activity-styles.ts";

let { item }: { item: ActivityItem } = $props();
const done = $derived(percent(item));
</script>

<div
	role="progressbar"
	class={styles.track}
	aria-label={item.title}
	aria-valuemin="0"
	aria-valuemax="100"
	aria-valuenow={done ?? undefined}
>
	<div
		class={styles.range}
		data-state={done === null ? "indeterminate" : undefined}
		style:width={done === null ? undefined : `${done}%`}
	></div>
</div>
