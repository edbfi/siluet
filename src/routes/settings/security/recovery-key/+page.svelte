<script lang="ts">
import RecoveryKey from "#lib/components/owner/RecoveryKey.svelte";
import SecurityStep from "#lib/components/settings/SecurityStep.svelte";
import { settingsPanel } from "#lib/components/settings/settings-styles.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
const message = $derived(form && "message" in form ? form.message : undefined);
/** Why the earlier key cannot be kept. */
let tooLate = $state("");
</script>

<svelte:head><title>New recovery key · Settings · Siluet</title></svelte:head>
{#if data.step}
	<div class={[settingsPanel, css({ paddingBlock: "var(--pad)" })]}>
		<RecoveryKey
			heading="h2"
			words={data.step.words}
			asked={data.step.asked}
			{message}
			action="?/confirm"
			submit="Use this recovery key"
			standing={{
				unsure:
					"Your recovery key may have changed just now. Keep the new one and the earlier one until you have made another in Settings → Security.",
				done: "Your new recovery key works from now on, and the earlier one does not. Enter your password to go on.",
				refused:
					"Your earlier recovery key still counts, and the new one does not. Enter your password to go on.",
			}}
		>
			{#snippet lead()}
				These 24 words replace your earlier recovery key, which works until you have confirmed them.
				Keep them away from this computer.
			{/snippet}
			{#snippet cancel(isBusy: boolean)}
				<form
					method="POST"
					action="?/cancel"
					{@attach enhance(() => async ({ result, update }) => {
						if (result.type === "failure") tooLate = String(result.data?.message);
						else await update();
					})}
				>
					<button class={textAction} type="submit" disabled={isBusy}>Keep the earlier key</button>
				</form>
				<p class={css({ color: "danger" })} role="alert">{tooLate}</p>
			{/snippet}
		</RecoveryKey>
	</div>
{:else}
	<SecurityStep
		title="New recovery key"
		action="?/start"
		submit="Show 24 new words"
		needsCode={data.enabled}
		username={data.username}
		result={form}
		done="Your new recovery key works from now on, and the earlier one does not. Other browsers have been signed out."
	>
		{#snippet lead()}
			Make one if you lost your recovery key, or if someone may have seen it. Other browsers are
			signed out. An old copy of your data still opens with the key it had then.
		{/snippet}
	</SecurityStep>
{/if}
