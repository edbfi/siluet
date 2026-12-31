<script lang="ts">
import { goto } from "$app/navigation";
import OwnerPage from "./OwnerPage.svelte";
import SignInForm from "./SignInForm.svelte";

let { claim = false }: { claim?: boolean } = $props();
const title = $derived(claim ? "Claim your studio" : "Welcome back");
</script>

<OwnerPage {title}>
	<SignInForm
		kind={claim ? "claim" : "sign-in"}
		{title}
		ondone={(destination) => goto(destination, { replace: true })}
	>
		{#snippet lead()}
			{claim
				? "Enter the token from your Siluet terminal, then choose a username and password."
				: "Sign in to open your studio. Sent jobs that Siluet did not finish before it locked go on after that."}
		{/snippet}
	</SignInForm>
</OwnerPage>
