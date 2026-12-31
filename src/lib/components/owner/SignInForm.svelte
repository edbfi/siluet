<script lang="ts">
import { onMount, type Snippet } from "svelte";
import { sessionClient } from "#lib/session/session-client.ts";
import type { AttemptView } from "#lib/session/sign-in-attempt.ts";
import { control, controlBase, label, note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import LongWait from "./LongWait.svelte";
import NewPassword from "./NewPassword.svelte";
import { credentials, field, fields, leadText, primary } from "./owner-styles.ts";

/**
 * Claims the studio, signs in, or takes the password again for a session that goes on. `lead` says what
 * for. A code, and the way back in with the recovery key, are asked for in the same place.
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
const id = $props.id();
const claim = $derived(kind === "claim");
// The candidate key, its base and a pending proof live only in this tab's memory.
let view = $state<AttemptView>({
	step: "primary",
	username: "",
	busy: false,
	retry: false,
	message: null,
});
let form = $state<HTMLFormElement>();
/** A committed attempt's destination is loading: the form sends nothing more. */
let navigating = $state(false);
const locked = $derived(view.busy || navigating);
const step = $derived(view.step);
const pending = $derived(step !== "primary");
/** The owner forgot the password. Null until the recovery key was asked for once. */
let recovering = $state<boolean | null>(null);
let words = $state("");
const count = $derived(words.match(/[a-z]+/gi)?.length ?? 0);
const heading = $derived(
	step === "password"
		? "Choose a new password"
		: pending
			? "Verify your sign-in"
			: recovering
				? "Forgot your password?"
				: title,
);
const submitLabel = $derived(
	step === "password"
		? "Save and sign in"
		: pending
			? "Verify code"
			: recovering
				? "Continue"
				: claim
					? "Claim studio"
					: "Sign in",
);
const wordsField = css(controlBase, { minHeight: "8.5rem", lineHeight: 1.6, resize: "vertical" });
onMount(() => {
	const { attempts } = sessionClient();
	const unsubscribe = attempts.subscribe((next) => {
		// As after a full-page submission, secrets are not kept once a request is refused.
		if (next.message && next.message !== view.message && !next.retry)
			for (const input of form?.querySelectorAll<HTMLInputElement>(
				'input[type="password"], input[name="code"]',
			) ?? [])
				input.value = "";
		// After its last step a recovery is over: the new password may work already.
		if (view.step === "password" && next.step === "primary") recovering = false;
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
	await open(await (cancel ? attempts.cancel() : send()));

	function send() {
		if (step === "password") return attempts.next({ password: field("new-password") });
		if (pending) return attempts.next({ code: field("code") });
		if (recovering) return attempts.submit("recover", { words });
		const login = { username: field("username"), password: field("password") };
		return attempts.submit(kind, claim ? { token: field("token"), ...login } : login);
	}
}
/** Between the password and the recovery key. What the other one was told is not for this one. */
function turn(next: boolean) {
	recovering = next;
	words = "";
	sessionClient().attempts.reset();
}
$effect(() => {
	// They are not kept once they were right.
	if (pending) words = "";
});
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
		class={css({ outline: "none" })}
		tabindex="-1"
		{@attach (node) => {
			if ((pending || recovering !== null) && !view.message) node.focus();
		}}
	>
		{heading}
	</h1>
	<p class={leadText}>
		{#if step === "password"}
			It replaces the old one, and other browsers are signed out. Your recovery key stays the same.
		{:else if pending}
			Enter a code from your authenticator, or an unused backup code. A backup code replaces your
			authenticator once.
		{:else if recovering}
			Enter the 24 words of your recovery key, then choose a new password.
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
		{#if step === "password"}
			<label class={[label, field]}
				>Username<input
					class={control}
					name="username"
					value={view.username}
					readonly
					autocomplete="username"
				></label
			>
			<NewPassword />
		{:else if pending}
			<label class={[label, field]}
				>Authenticator or backup code<input
					class={control}
					name="code"
					autocomplete="one-time-code"
					required
					spellcheck="false"
				></label
			>
		{:else if recovering}
			<div class={field}>
				<label class={[label, field]}
					>Recovery key<textarea
						class={wordsField}
						name="words"
						bind:value={words}
						required
						autocomplete="off"
						autocapitalize="none"
						spellcheck="false"
						aria-describedby={`${id}-words`}
					></textarea></label
				>
				<small id={`${id}-words`} class={note}>
					{count === 0 ? "Words, separated by spaces or lines." : `${count} of 24 words`}
				</small>
			</div>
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
					Use at least 15 characters. Your password encrypts your files, jobs, API keys and saved
					prompts.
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
		<button class={primary} type="submit" name="action" value={step} disabled={locked}>
			{submitLabel}
		</button>
	{/if}
	{#if step === "password"}
		<LongWait busy={view.busy} />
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
		<button class={textAction} type="button" disabled={locked} onclick={() => turn(!recovering)}>
			{recovering ? "Back to sign in" : "Forgot your password?"}
		</button>
	{/if}
	{#if step === "factor"}
		<p class={note}>
			Lost your authenticator and backup codes? Stop Siluet and run
			<code>bun run owner:recover</code>.
		</p>
	{/if}
</form>
