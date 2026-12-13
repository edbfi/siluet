<script lang="ts">
import {
	providerCards,
	sectionTabs,
	setting,
	settingsPanel,
} from "#lib/components/settings/settings-styles.ts";
import { providerNames, providerSections } from "#lib/shared/settings/categories.ts";
import { page } from "$app/state";
import type { LayoutProps } from "./$types";

let { data, children }: LayoutProps = $props();
const name = $derived(providerNames[data.provider]);
const sections = $derived(providerSections[data.provider]);
// Short words for the tab; the Connection row has the full phrase.
const states = {
	connected: "Connected",
	disconnected: "Disconnected",
	reconnect: "Reconnect",
	repair: "Repair needed",
};
const descriptions = {
	poyo: "Connect Poyo.ai for Z-Image. Seedream 5.5 is available through either provider.",
	toapis: "Image and video models, including Seedream 5.5 and Seedance 2.5.",
};
</script>

<nav aria-label="Providers">
	<ul class={providerCards.list}>
		{#each data.providers as provider (provider.id)}
			{@const href = `/settings/providers/${provider.id}`}
			<li>
				<a
					class={providerCards.link}
					{href}
					data-sveltekit-reset="false"
					aria-current={page.url.pathname === href
						? "page"
						: provider.id === data.provider
							? "location"
							: undefined}
				>
					<span class={providerCards.name}>{providerNames[provider.id]}</span>
					<span class={providerCards.state} data-state={provider.state}
						>{states[provider.state]}</span
					>
				</a>
			</li>
		{/each}
	</ul>
</nav>
<section class={settingsPanel} aria-labelledby="provider-title">
	<header class={setting.head}>
		<h2 id="provider-title">{name}</h2>
		<p class={setting.para}>{descriptions[data.provider]}</p>
	</header>
	{#if sections.length > 1}
		<nav class={sectionTabs.nav} aria-label={`${name} sections`}>
			<ul class={sectionTabs.list}>
				{#each sections as section (section.path)}
					{@const href = `/settings/providers/${data.provider}${section.path}`}
					<li>
						<a
							class={sectionTabs.link}
							{href}
							data-sveltekit-reset="false"
							aria-current={page.url.pathname === href ? "page" : undefined}
							>{section.label}</a
						>
					</li>
				{/each}
			</ul>
		</nav>
	{/if}
	{@render children()}
</section>
