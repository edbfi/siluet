<script lang="ts">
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
	<ul class="provider-tabs__list">
		{#each data.providers as provider (provider.id)}
			{@const href = `/settings/providers/${provider.id}`}
			<li>
				<a
					class="provider-tabs__link"
					{href}
					data-sveltekit-reset="false"
					aria-current={page.url.pathname === href
						? "page"
						: provider.id === data.provider
							? "location"
							: undefined}
				>
					<span class="provider-tabs__name">{providerNames[provider.id]}</span>
					<span class="provider-tabs__state" data-state={provider.state}
						>{states[provider.state]}</span
					>
				</a>
			</li>
		{/each}
	</ul>
</nav>
<section class="studio-panel settings__panel" aria-labelledby="provider-title">
	<header class="settings__head">
		<h2 id="provider-title">{name}</h2>
		<p class="settings__para">{descriptions[data.provider]}</p>
	</header>
	{#if sections.length > 1}
		<nav
			class="settings-tabs__nav settings-tabs__nav--level_section"
			aria-label={`${name} sections`}
		>
			<ul class="settings-tabs__list settings-tabs__list--level_section">
				{#each sections as section (section.path)}
					{@const href = `/settings/providers/${data.provider}${section.path}`}
					<li>
						<a
							class="settings-tabs__link settings-tabs__link--level_section"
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
