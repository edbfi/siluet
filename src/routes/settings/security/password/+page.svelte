<script lang="ts">
import NewPassword from "#lib/components/owner/NewPassword.svelte";
import SecurityStep from "#lib/components/settings/SecurityStep.svelte";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
</script>

<svelte:head><title>Change password · Settings · Siluet</title></svelte:head>
<SecurityStep
	title="Change password"
	submit="Change password"
	needsCode={data.enabled}
	username={data.username}
	result={form}
	standing={{
		unsure:
			"Your password may have changed just now. Use the new one first, and the old one if that does not work.",
		done: "Your password is changed. Use the new one.",
		refused: "Your password was not changed. Use the old one.",
	}}
	done="Your password is changed. Other browsers have been signed out."
>
	{#snippet lead()}
		Other browsers are signed out. Your recovery key stays the same.
	{/snippet}
	<NewPassword />
</SecurityStep>
