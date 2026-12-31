<script lang="ts">
import { onMount, type Snippet } from "svelte";
import { sessionClient } from "#lib/session/session-client.ts";
import type { AttemptView } from "#lib/session/sign-in-attempt.ts";
import { control, label, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { credentials, field, fields, leadText, primary } from "./owner-styles.ts";

/**
 * Claims the studio, signs in, or takes the password again for a session that goes on. `lead` says what
 * for, and a code is asked for in the same place.
 */
let {
	kind,
	title,
	titleId,
	username,
	lead,
	ondone,
}: {
	kind: "claim" | "sign-in" | "reopen";
	title: string;
	titleId?: string;
	/** Known already, so that only the password is missing. */
	username?: string;
	lead: Snippet;
	/** It worked. A page goes to this address next. */
	ondone?: (destination: string) => unknown;
} = $props();
const claim = $derived(kind === "claim");
// The candidate key, its base and a pending proof live only in this tab's memory.
let view = $state<AttemptView>({ factor: false, busy: false, retry: false, message: null });
let form = $state<HTMLFormElement>();
/** A committed attempt's destination is loading: the form sends nothing more. */
let navigating = $state(false);
const locked = $derived(view.busy || navigating);
const pending = $derived(view.factor);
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
	const login = { username: field("username"), password: field("password") };
	const destination = pending
		? cancel
			? await attempts.cancel()
			: await attempts.factor(field("code"))
		: await attempts.submit(kind, claim ? { token: field("token"), ...login } : login);
	await open(destination);
}
async function retry() {
	if (locked) return;
	await open(await sessionClient().attempts.retry());
}
async function open(destination: string | null) {
	if (!destination || !ondone) return;
	navigating = true;
	try {
		await ondone(destination);
	} finally {
		navigating = false;
	}
}
</script>

<form method="POST" class={credentials} onsubmit={submit} aria-busy={locked} bind:this={form}>
	<h1
		id={titleId}
		tabindex="-1"
		{@attach (node) => {
			if (pending && !view.message) node.focus();
		}}
	>
		{pending ? "Verify your sign-in" : title}
	</h1>
	<p class={leadText}>
		{#if pending}
			Enter a code from your authenticator, or an unused backup code. A backup code replaces your
			authenticator once.
		{:else}
			{@render lead()}
		{/if}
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
				>Authenticator or backup code<input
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
					value={username}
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
					Use at least 15 characters. Your password encrypts your jobs, API keys and saved prompts.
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
	{:else if !claim}
		<p class={note}>
			Forgot your password? Stop Siluet and run <code>bun run owner:recover</code>. You need your
			recovery key.
		</p>
	{/if}
</form>
