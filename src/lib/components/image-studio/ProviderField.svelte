<script lang="ts">
import { type ProviderId, providerNames } from "#lib/shared/providers/connections.ts";
import { css } from "#styled-system/css";
import { requestField, requestLabel, requestLink } from "../studio/request-styles.ts";

// The model's one provider, or where to connect it.
let { provider, connected }: { provider: ProviderId; connected: boolean } = $props();
</script>

<div class={requestField}>
	<span class={requestLabel}>API provider</span>
	{#if connected}
		<span>{providerNames[provider]}</span>
	{:else}
		<a
			class={css(requestLink, {
				display: "inline-flex",
				alignItems: "center",
				width: "fit-content",
				minHeight: "44px",
			})}
			href={`/settings/providers/${provider}`}
			>Connect {providerNames[provider]} in Settings</a
		>
	{/if}
</div>
