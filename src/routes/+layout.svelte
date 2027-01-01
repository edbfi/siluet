<script lang="ts">
import "../app.css";
import { onMount, tick } from "svelte";
import { activityPoller } from "#lib/activity/poller.ts";
import icon from "#lib/assets/siluet-icon.svg";
import BackupCodes from "#lib/components/owner/BackupCodes.svelte";
import LockDialog from "#lib/components/owner/LockDialog.svelte";
import StudioShell from "#lib/components/shell/StudioShell.svelte";
import { readSeconds } from "#lib/composer/attachments.ts";
import { setWorkspace, Workspace } from "#lib/jobs/workspace.svelte.ts";
import { isDownloadUnload } from "#lib/media/download.ts";
import { type CodesView, type Lock, sessionClient } from "#lib/session/session-client.ts";
import { authenticatedUpload } from "#lib/session/upload.ts";
import { css } from "#styled-system/css";
import { goto, refreshAll } from "$app/navigation";
import { page } from "$app/state";
import type { LayoutProps } from "./$types";

let { children }: LayoutProps = $props();
let remountKey = $state(0);
let menuOpen = $state(false);
// The dialog opens only after the drawer has closed, so no other modal holds the top layer.
let shown = $state<CodesView | null>(null);
let lock = $state<Lock | null>(null);
let keepsPage = $state(false);
let note = $state<string | null>(null);
/** Every page except Setup, Sign in and errors sits inside the shell. */
const inShell = $derived(
	!page.error && !["/setup", "/recovery-key", "/sign-in"].includes(page.url.pathname),
);

const workspace = setWorkspace(
	new Workspace({
		fetch: (url, init) => fetch(url, init),
		upload: (url, init) => authenticatedUpload(sessionClient())(url, init),
		wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		measure: readSeconds,
		onaccepted: () => activityPoller().nudge(),
	}),
);

onMount(() => {
	const client = sessionClient();
	let latest = 0;
	let loginKey = 0;
	const unsubscribe = client.subscribe(async (state) => {
		const notification = ++latest;
		if (state.loginKey !== loginKey) workspace.reset();
		loginKey = state.loginKey;
		remountKey = state.remountKey;
		// What the page showed is from before the lock.
		if (lock && !state.lock && !client.leaving && client.mode !== "held")
			void refreshAll().then(client.dropNote, () => {});
		lock = state.lock;
		keepsPage = state.keepsPage;
		note = state.note;
		if (state.codes && !shown) {
			menuOpen = false;
			await tick();
		}
		// A later notification has already set what shows.
		if (notification === latest) shown = state.codes;
	});
	// Revalidate when the tab comes back. The one pageshow handler loads a pending destination
	// instead, and checks nothing on that path. Hiding keeps the bearer for a pagehide keepalive.
	const visible = () => {
		if (document.visibilityState === "visible") void client.check(true);
	};
	const focus = () => void client.check(true);
	const pageshow = (event: PageTransitionEvent) => client.pageshow(event.persisted);
	const beforeunload = (event: BeforeUnloadEvent) => {
		// Nothing is lost by a download, and a load that the session needs cannot be called off.
		if (isDownloadUnload() || client.leaving) return;
		if (workspace.holdsWork) event.preventDefault();
	};
	const pagehide = (event: PageTransitionEvent) => {
		if (!event.persisted) workspace.releaseDrafts();
		client.pagehide();
	};
	addEventListener("focus", focus);
	addEventListener("pageshow", pageshow);
	addEventListener("pagehide", pagehide);
	addEventListener("beforeunload", beforeunload);
	document.addEventListener("visibilitychange", visible);
	return () => {
		unsubscribe();
		removeEventListener("focus", focus);
		removeEventListener("pageshow", pageshow);
		removeEventListener("pagehide", pagehide);
		removeEventListener("beforeunload", beforeunload);
		document.removeEventListener("visibilitychange", visible);
	};
});
function done() {
	const next = sessionClient().done();
	if (next) void goto(next);
}
</script>

<svelte:head><link rel="icon" href={icon}></svelte:head>
{#if lock}
	<LockDialog {lock} {note} holdsWork={workspace.holdsWork} />
{/if}
{#if !lock || keepsPage}
	<div class={css({ display: "contents", "&[inert]": { display: "none" } })} inert={!!lock}>
		{#key remountKey}
			{#if inShell}
				<StudioShell pathname={page.url.pathname} bind:menuOpen> {@render children()} </StudioShell>
			{:else}
				{@render children()}
			{/if}
		{/key}
	</div>
{/if}
<!-- Codes that came behind a lock are shown after it. -->
{#if shown && !lock}
	<BackupCodes codes={shown.codes} notice={shown.notice} ondone={done} />
{/if}
