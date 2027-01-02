<script lang="ts">
import { onMount } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import dusk from "#lib/assets/after-dusk.webp";
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Icon from "#lib/components/Icon.svelte";
import { jobsKey } from "#lib/core/contract.ts";
import { followJobs } from "#lib/jobs/live.svelte.ts";
import RecentWork from "#lib/jobs/RecentWork.svelte";
import UnfinishedJobs from "#lib/jobs/UnfinishedJobs.svelte";
import { leavingText } from "#lib/jobs/words.ts";
import { keyUnreadable } from "#lib/session/key-store.ts";
import { type SignOut, sessionClient } from "#lib/session/session-client.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { invalidate } from "$app/navigation";
import type { PageProps } from "./$types";

const phone = "@media (max-width: 760px)";
const stacked = new MediaQuery("(max-width: 900px)");
const workspace = css({
	display: "grid",
	gridTemplateColumns: "minmax(17rem, 1fr) minmax(0, 1.85fr)",
	gridTemplateAreas: '"start picture" "account picture"',
	columnGap: "clamp(2rem, 5vw, 4rem)",
	rowGap: "2rem",
	// Until there is work, the example picture stands in the middle.
	"&:has(> img)": { alignContent: "center", minHeight: "min(42rem, 69svh)" },
	[phone]: {
		gridTemplateColumns: "minmax(0, 1fr)",
		gridTemplateAreas: '"start" "picture" "account"',
		"&:has(> img)": { minHeight: 0 },
	},
});
const picture = css({
	gridArea: "picture",
	width: "100%",
	height: "auto",
	borderRadius: "6px",
	[phone]: { maxHeight: "32svh", objectFit: "cover", objectPosition: "center 44%" },
});
const actions = css({
	display: "grid",
	gap: "0.75rem",
	marginBlockStart: "1.5rem",
	"& > div": {
		display: "grid",
		gridTemplateColumns: "repeat(auto-fit, minmax(min(10rem, 100%), 1fr))",
		gap: "inherit",
	},
});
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
	"&[data-main]": {
		background: "accent",
		color: "accentInk",
		borderColor: "accent",
		_hover: { opacity: 0.9 },
	},
});
const account = css({
	gridArea: "account",
	alignSelf: "end",
	borderBlockStart: "1px solid {colors.line}",
	paddingBlockStart: "0.5rem",
	fontSize: "0.85rem",
	color: "muted",
	"& > div": {
		display: "flex",
		flexWrap: "wrap",
		alignItems: "center",
		gap: "0 1.25rem",
	},
	"& > div > p": { flex: "1 1 auto", overflowWrap: "anywhere" },
});
let { data }: PageProps = $props();
// A job that changes may have saved new files.
const live = followJobs(
	() => data.unfinished.items,
	() => invalidate(jobsKey, true),
);
const unfinished = $derived(data.unfinished.items.map(live));
let signingOut = $state(false);
/** Signing out has effects that the owner should know before. */
let asksFirst = $state(false);
let hasLeft = false;
const open = $derived(data.leaving.running + data.leaving.waiting);
/** Jobs that signing out loses, and those that a lock loses if it comes first. */
const stuck = $derived(data.openElsewhere ? 0 : data.leaving.stuck);
const lost = $derived(data.leaving.lost - stuck);
/** Jobs that Siluet cannot finish first, but that go on later. */
const later = $derived(data.openElsewhere ? 0 : data.leaving.later);
let signOutProblem = $state<keyof typeof signOutProblems | null>(null);
const signOutProblems: Record<Exclude<SignOut, "signed-out"> | "open", string> = {
	open: "Siluet did not lock. Retry.",
	other: "This browser signed in again since. Sign out again to end that session.",
	retry: "Sign-out did not finish. Retry.",
	unreadable: `You are still signed in. ${keyUnreadable}`,
	keyless:
		"This browser can no longer use the key for this session, so Siluet could not end it. It ends by itself after 7 days without use. Reload every Siluet tab to leave it, and sign out again if you are still signed in.",
};
async function signOut(event: SubmitEvent) {
	event.preventDefault();
	if (signingOut) return;
	signingOut = true;
	signOutProblem = null;
	if (!asksFirst) {
		// Other browsers come and go, and jobs go on, without this page.
		await invalidate(jobsKey, true);
		// Siluet can have locked meanwhile, and then the owner who comes back did not ask to leave.
		if (hasLeft) return;
		asksFirst = open + later + data.leaving.lost > 0 || data.openElsewhere;
		if (asksFirst) {
			signingOut = false;
			return;
		}
	}
	try {
		const outcome = await sessionClient().signOut();
		if (outcome !== "signed-out") signOutProblem = outcome;
	} finally {
		signingOut = asksFirst = false;
	}
}
/** This browser stays signed in, so its password is enough to go on. */
async function lockNow() {
	signingOut = true;
	signOutProblem = null;
	const response = await fetch("/owner/lock", { method: "POST" }).catch(() => null);
	signingOut = asksFirst = false;
	if (response?.ok) sessionClient().close("locking");
	else signOutProblem = "open";
}
onMount(() => {
	// A sign-out that found another sign-in left this offer for the session it joined.
	if (sessionClient().takeSignOutOffer()) signOutProblem = "other";
	return () => {
		hasLeft = true;
	};
});
</script>
<svelte:head><title>Studio home · Siluet</title></svelte:head>
<div class={workspace}>
	<div class={css({ gridArea: "start", minWidth: 0 })}>
		<h1>Studio home</h1>
		<div class={actions}>
			{#if !data.connected}
				<p class={css({ color: "muted", maxWidth: "60ch", marginBlockEnd: "0.5rem" })}>
					To create images and videos, Siluet needs your API key from a provider.
				</p>
				<a class={launch} href="/settings/providers" data-main>
					<Icon name="link" />Connect a provider
				</a>
			{/if}
			<div>
				<a
					class={launch}
					href={stacked.current ? "/image#editor" : "/image"}
					data-main={data.connected || undefined}
				>
					<Icon name="image" />Create an image
				</a>
				<a class={launch} href={stacked.current ? "/video#editor" : "/video"}
					><Icon name="video" />Create a video</a
				>
			</div>
		</div>
		{#if unfinished.length}
			<UnfinishedJobs jobs={unfinished} more={data.unfinished.more} />
		{/if}
	</div>
	{#if data.recent.length}
		<RecentWork files={data.recent} />
	{:else}
		<img src={dusk} width="1200" height="750" alt="" class={picture}>
	{/if}
	<div class={account}>
		<div>
			<p>Signed in as <strong>{data.username}</strong></p>
			{#if data.connected}
				<a href="/settings/providers" class={textAction}>Manage providers</a>
			{/if}
			<form onsubmit={signOut}>
				<button type="submit" class={textAction} disabled={signingOut}>Sign out</button>
				<ConfirmDialog
					bind:open={asksFirst}
					title="Sign out?"
					action="Sign out"
					trigger={null}
					pending={signingOut}
					other={{ action: "Lock now", run: lockNow }}
				>
					{#if data.openElsewhere}
						<p>
							Siluet stays open, and jobs go on, until the other browser that is signed in leaves
							too. Lock now locks it there as well.
						</p>
					{:else if open}
						<p>
							{leavingText(data.leaving)}
							Siluet tries to finish {open === 1 ? "it" : "them"}, then locks, after 1 hour at the
							latest. Lock now does not wait for {open === 1 ? "it" : "them"}.
						</p>
					{:else}
						<p>Siluet then locks.</p>
					{/if}
					{#if later}
						<p>{later === 1 ? "1 job" : `${later} jobs`} cannot be finished before the lock.</p>
					{/if}
					{#if open || later}
						<p>
							After a lock, jobs go on with your next sign-in. A provider can delete a result after
							24 hours.
						</p>
					{/if}
					{#if stuck}
						<p>
							{stuck === 1
								? "1 job cannot be sent before the lock. It ends"
								: `${stuck} jobs cannot be sent before the lock. They end`}
							as Not sent, and a prompt that is not saved is lost.
						</p>
					{/if}
					{#if data.leaving.sending}
						<p>A job that is being sent right now may still be accepted.</p>
					{/if}
					{#if lost}
						<p>
							{lost === 1
								? "1 job is not sent yet. If Siluet locks before it is, it ends"
								: `${lost} jobs are not sent yet. If Siluet locks before they are, they end`}
							as Not sent, and a prompt that is not saved is lost.
						</p>
					{/if}
				</ConfirmDialog>
			</form>
		</div>
		{#if signOutProblem}
			<p role="alert" class={css({ color: "danger" })}>
				{signOutProblems[signOutProblem]}
			</p>
		{/if}
	</div>
</div>
