<script lang="ts">
import { setting, settingsPanel } from "#lib/components/settings/settings-styles.ts";
import type { PageProps } from "./$types";
import Provider from "./Provider.svelte";

let { data }: PageProps = $props();
</script>

<svelte:head><title>Providers · Settings · Siluet</title></svelte:head>
{#each data.providers as provider (provider.id)}
	<Provider {provider} />
{:else}
	<section class={settingsPanel} aria-label="Providers">
		<p class={[setting.row, setting.para]}>No providers are available.</p>
	</section>
{/each}
