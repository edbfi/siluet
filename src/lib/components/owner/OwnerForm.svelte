<script lang="ts">
import { onMount } from "svelte";
import temple from "#lib/assets/temple-at-dawn.webp";
import { sessionClient } from "#lib/session/session-client.ts";
import type { AttemptView } from "#lib/session/sign-in-attempt.ts";
import { control, label } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { goto } from "$app/navigation";
import Brand from "./Brand.svelte";

const entry = css({
	minHeight: "100svh",
	display: "grid",
	gridTemplateColumns: "clamp(24rem, 37vw, 36rem) minmax(0, 1fr)",
	gridTemplateRows: "auto 1fr",
	"@media (max-width: 760px)": {
		gridTemplateColumns: "minmax(0, 1fr)",
		gridTemplateRows: "auto auto 1fr",
		background: "surface",
	},
});
const identity = css({
	display: "flex",
	padding: "1.25rem clamp(1.25rem, 3vw, 3rem)",
	background: "surface",
});
const artwork = css({
	display: "grid",
	placeItems: "center",
	gridTemplateColumns: "minmax(0,1fr)",
	gridColumn: "2",
	gridRow: "1 / -1",
	padding: "clamp(1.5rem, 3vw, 4rem)",
	"& img": {
		width: "100%",
		height: "auto",
		maxHeight: "87svh",
		objectFit: "contain",
		borderRadius: "6px",
	},
	"@media (max-width: 760px)": {
		gridColumn: "1",
		gridRow: "2",
		padding: "0 1.25rem",
		"& img": {
			height: "clamp(7rem, 21svh, 13rem)",
			maxWidth: "26rem",
			objectFit: "cover",
			objectPosition: "center 35%",
		},
	},
});
const content = css({
	background: "surface",
	display: "grid",
	placeItems: "center",
	gridTemplateColumns: "minmax(0,1fr)",
	padding: "2rem clamp(1.25rem, 3vw, 3rem) clamp(2rem, 10vh, 7rem)",
	"@media (max-width: 760px)": { placeItems: "start center", padding: "1.75rem 1.25rem" },
});
const credentials = css({ width: "min(100%, 26rem)", minWidth: 0, display: "grid", gap: "1rem" });
const field = css({ display: "grid", minWidth: 0, gap: "0.5rem" });
const fields = css({
	display: "grid",
	minWidth: 0,
	gap: "1.25rem",
	border: 0,
	padding: 0,
	margin: 0,
});
const primary = css({ width: "100%", marginBlockStart: "0.5rem", minHeight: "3rem" });

let { claim = false }: { claim?: boolean } = $props();
// The candidate key, its base and a pending proof live only in this tab's memory.
let view = $state<AttemptView>({ factor: false, busy: false, retry: false, message: null });
let form = $state<HTMLFormElement>();
/** A committed attempt's destination is loading: the form sends nothing more. */
let navigating = $state(false);
const locked = $derived(view.busy || navigating);
const pending = $derived(view.factor);
const title = $derived(
	claim ? "Claim your studio" : pending ? "Verify your sign-in" : "Welcome back",
);
onMount(() => {
	const { attempts } = sessionClient();
	const unsubscribe = attempts.subscribe((next) => {
		// As after a full-page submission, secrets are not kept once a request is refused.
		if (next.message && next.message !== view.message && !next.retry)
			for (const input of form?.querySelectorAll<HTMLInputElement>(
				'input[name="password"], input[name="code"]',
			) ?? [])
				input.value = "";
		view = next;
	});
	attempts.mount(claim);
	return unsubscribe;
});
async function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
	event.preventDefault();
	const data = new FormData(event.currentTarget, event.submitter);
	const field = (name: string) => {
		const value = data.get(name);
		return typeof value === "string" ? value : "";
	};
	// While Retry is offered only Cancel submits: the held fields go through Retry.
	const cancel = pending && field("action") === "cancel";
	if (locked || (view.retry && !cancel)) return;
	const { attempts } = sessionClient();
	const destination = claim
		? await attempts.submit("claim", {
				token: field("token"),
				username: field("username"),
				password: field("password"),
			})
		: pending
			? cancel
				? await attempts.cancel()
				: await attempts.factor(field("code"))
			: await attempts.submit("sign-in", {
					username: field("username"),
					password: field("password"),
				});
	await open(destination);
}
async function retry() {
	if (locked) return;
	await open(await sessionClient().attempts.retry());
}
async function open(destination: string | null) {
	if (!destination) return;
	navigating = true;
	try {
		await goto(destination, { replace: true });
	} finally {
		navigating = false;
	}
}
</script>

<svelte:head><title>{title} · Siluet</title></svelte:head>
<main class={entry}>
	<div class={identity}>
		<Brand />
	</div>
	<div class={artwork}><img src={temple} alt="" width="1280" height="800"></div>
	<div class={content}>
		<form method="POST" class={credentials} onsubmit={submit} aria-busy={locked} bind:this={form}>
			<h1
				tabindex="-1"
				{@attach (node) => {
					if (pending && !view.message) node.focus();
				}}
			>
				{title}
			</h1>
			<p class={css({ color: "muted", marginBottom: "0.5rem" })}>
				{claim
					? "Enter the token from your Siluet terminal, then choose a username and password."
					: pending
						? "Enter an authenticator or unused recovery code. Using your last recovery code leaves only the authenticator for sign-in."
						: "Sign in to your local studio."}
			</p>
			<!-- While Retry is offered, the held fields are what it sends: they cannot change. -->
			<fieldset class={fields} disabled={view.retry}>
				{#if claim}
					<label class={[label, field]}
						>Claim token<input
							class={control}
							name="token"
							required
							autocomplete="off"
							autocapitalize="none"
							spellcheck="false"
						></label
					>
				{/if}
				{#if pending}
					<label class={[label, field]}
						>Authenticator or recovery code<input
							class={control}
							name="code"
							autocomplete="one-time-code"
							required
							spellcheck="false"
						></label
					>
				{:else}
					<label class={[label, field]}
						>Username<input
							class={control}
							name="username"
							required
							autocomplete="username"
							autocapitalize="none"
							spellcheck="false"
						></label
					>
					<label class={[label, field]}
						>Password<input
							class={control}
							type="password"
							name="password"
							required
							autocomplete={claim ? "new-password" : "current-password"}
							aria-describedby={claim ? "password-hint" : undefined}
						></label
					>
					{#if claim}
						<small id="password-hint" class={css({ color: "muted", marginTop: "-0.7rem" })}>
							Use at least 15 characters.
						</small>
					{/if}
				{/if}
			</fieldset>
			{#if view.message}
				<p
					class={css({ color: "danger", marginBottom: "0.5rem" })}
					role="alert"
					tabindex="-1"
					{@attach (element) => element.focus()}
				>
					{view.message}
				</p>
			{/if}
			{#if view.retry}
				<button class={primary} type="button" onclick={retry} disabled={locked}>Retry</button>
			{:else}
				<button
					class={primary}
					type="submit"
					name="action"
					value={pending ? "factor" : "primary"}
					disabled={locked}
				>
					{claim ? "Claim studio" : pending ? "Verify code" : "Sign in"}
				</button>
			{/if}
			{#if pending}
				<button
					class={studioButton({ appearance: "secondary" })}
					type="submit"
					name="action"
					value="cancel"
					formnovalidate
					disabled={locked}
				>
					Cancel
				</button>
			{/if}
		</form>
	</div>
</main>
