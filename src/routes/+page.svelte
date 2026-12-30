<script lang="ts">
import { onMount } from "svelte";
import dusk from "#lib/assets/after-dusk.webp";
import Icon from "#lib/components/Icon.svelte";
import { keyUnreadable } from "#lib/session/key-store.ts";
import { type SignOut, sessionClient } from "#lib/session/session-client.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";

const workspace = css({
	display: "grid",
	gridTemplateColumns: "minmax(17rem, 1fr) minmax(0, 1.85fr)",
	gap: "clamp(2rem, 5vw, 4rem)",
	alignItems: "center",
	minHeight: "min(42rem, 69svh)",
	"@media (max-width: 760px)": {
		gridTemplateColumns: "minmax(0, 1fr)",
		minHeight: 0,
		gap: "1.5rem",
	},
});
const picture = css({
	width: "100%",
	height: "auto",
	borderRadius: "6px",
	"@media (max-width: 760px)": {
		gridRow: 1,
		maxHeight: "32svh",
		objectFit: "cover",
		objectPosition: "center 44%",
	},
});
const actions = css({ display: "grid", gap: "0.75rem", marginBlock: "2rem" });
const launch = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "center",
	gap: "0.65rem",
	minHeight: "3rem",
	borderRadius: "9px",
	textDecoration: "none",
	fontWeight: 650,
	fontSize: "0.9375rem",
	border: "1px solid {colors.border}",
	color: "ink",
	background: "surface",
	_hover: { borderColor: "accent" },
	"&:first-child": {
		background: "accent",
		color: "accentInk",
		borderColor: "accent",
		_hover: { opacity: 0.9 },
	},
});
const account = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "1rem",
	borderBlockStart: "1px solid {colors.line}",
	paddingBlockStart: "1.25rem",
	fontSize: "0.875rem",
	overflowWrap: "anywhere",
	"& button": { flexShrink: 0 },
});
let { data } = $props();
let signingOut = $state(false);
let signOutProblem = $state<Exclude<SignOut, "signed-out"> | null>(null);
const signOutProblems = {
	other: "This browser signed in again since. Sign out again to end that session.",
	retry: "Sign-out did not finish. Retry.",
	unreadable: `You are still signed in. ${keyUnreadable}`,
	keyless:
		"This browser no longer has the key for this session, so Siluet could not end it. It ends by itself after 7 days without use. Reload every Siluet tab to leave it, and sign out again if you are still signed in.",
};
async function signOut() {
	signingOut = true;
	signOutProblem = null;
	try {
		const outcome = await sessionClient().signOut();
		if (outcome !== "signed-out") signOutProblem = outcome;
	} finally {
		signingOut = false;
	}
}
onMount(() => {
	// A sign-out that found another sign-in left this offer for the session it joined.
	if (sessionClient().takeSignOutOffer()) signOutProblem = "other";
});
</script>
<svelte:head><title>Studio home · Siluet</title></svelte:head>
<div class={workspace}>
	<div>
		<h1>Studio home</h1>
		<div class={actions}>
			<a class={launch} href="/image"><Icon name="image" />Create an image</a>
			<a class={launch} href="/video"><Icon name="video" />Create a video</a>
		</div>
		<div class={account}>
			<div>
				<span class={css({ display: "block", color: "muted" })}>Signed in as</span
				><strong>{data.username}</strong>
			</div>
			<button
				type="button"
				class={studioButton({ appearance: "secondary" })}
				disabled={signingOut}
				onclick={signOut}
			>
				Sign out
			</button>
		</div>
		{#if signOutProblem}
			<p role="alert" class={css({ color: "danger" })}>
				{signOutProblems[signOutProblem]}
			</p>
		{/if}
		<a href="/settings/providers" class={textAction}>Manage providers</a>
	</div>
	<img src={dusk} width="1200" height="750" alt="" class={picture}>
</div>
