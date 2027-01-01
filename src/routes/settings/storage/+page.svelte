<script lang="ts">
import { setting, settingsPanel } from "#lib/components/settings/settings-styles.ts";
import { type RetentionKind, retentionKinds } from "#lib/core/retention.ts";
import { refreshAll } from "$app/navigation";
import type { PageProps } from "./$types";
import StorageRow from "./StorageRow.svelte";

let { data }: PageProps = $props();

$effect(() => {
	if (!Object.values(data.storage).some((row) => row.remaining && !row.failed)) return;
	const timer = setTimeout(() => void refreshAll(), 3000);
	return () => clearTimeout(timer);
});

const names: Record<RetentionKind, string> = {
	events: "Diagnostic events",
	prompts: "Saved prompts",
	inputs: "Saved inputs",
	images: "Generated images",
	videos: "Generated videos",
};
</script>

<svelte:head><title>Storage · Settings · Siluet</title></svelte:head>
<section class={settingsPanel} aria-label="Storage">
	<div class={setting.rows}>
		<p class={[setting.band, setting.para]}>
			Automatic cleanup runs daily while Siluet is open or when you next unlock it. You can also
			clean up once without changing a rule.
		</p>
		{#each retentionKinds as kind (kind)}
			<StorageRow {kind} name={names[kind]} summary={data.storage[kind]} />
		{/each}
		<p class={[setting.band, setting.para]}>
			Choose what to save in <a href="/settings/privacy">Privacy</a>. Cleanup leaves job history and
			downloaded copies alone.
		</p>
	</div>
</section>
