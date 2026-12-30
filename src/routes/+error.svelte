<script lang="ts">
import Brand from "#lib/components/owner/Brand.svelte";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { page } from "$app/state";

const error = $derived(page.error);
const frame = css({
	minHeight: "100svh",
	display: "grid",
	alignContent: "center",
	justifyItems: "start",
	gap: "1.25rem",
	"& h1": { marginBlockStart: "1.25rem" },
	"& p": { color: "muted", overflowWrap: "anywhere" },
	padding: "2rem clamp(1.25rem, 5vw, 5rem)",
	maxWidth: "40rem",
	marginInline: "auto",
});
</script>

<svelte:head><title>Studio access · Siluet</title></svelte:head>
<main class={frame}>
	<Brand />
	<h1>{page.status === 404 ? "Not found" : "Studio access"}</h1>
	<p role="alert">{error?.message ?? "The studio could not complete the request."}</p>
	{#if error?.location}
		<a class={textAction} href={error.location}>Sign in</a>
	{:else}
		<a class={textAction} href="/">Open the studio</a>
	{/if}
</main>
