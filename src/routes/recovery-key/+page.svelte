<script lang="ts">
import OwnerPage from "#lib/components/owner/OwnerPage.svelte";
import RecoveryKey from "#lib/components/owner/RecoveryKey.svelte";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
let title = $state("Save your recovery key");
</script>

<OwnerPage {title}>
	<RecoveryKey
		bind:title
		heading="h1"
		words={data.words}
		asked={data.asked}
		message={form?.message}
		submit="Open my studio"
		standing={{
			unsure:
				"Your recovery key may be saved already. If Siluet shows you other words after you sign in, save those instead.",
			done: "Your recovery key is saved. Enter your password to go on.",
			refused:
				"Your recovery key is not saved yet. After you sign in, Siluet shows you other words to save.",
		}}
	>
		{#snippet lead()}
			These 24 words open your studio if you forget your password. If you lose both, nobody can open
			it. Keep them away from this computer.
		{/snippet}
	</RecoveryKey>
</OwnerPage>
