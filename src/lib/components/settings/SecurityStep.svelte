<script lang="ts">
import { onDestroy, type Snippet } from "svelte";
import { followChange, type Standing } from "#lib/components/owner/change.ts";
import LongWait from "#lib/components/owner/LongWait.svelte";
import { credentials, field, fields, primary } from "#lib/components/owner/owner-styles.ts";
import { sessionClient } from "#lib/session/session-client.ts";
import { control, label, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";
import { settingsPanel } from "./settings-styles.ts";

/** A page for one change that needs the current password, and a code if two-step sign-in is on. */
let {
	title,
	action,
	submit,
	needsCode,
	username,
	result,
	done,
	standing,
	lead,
	children,
}: {
	title: string;
	action?: string;
	/** The button that sends the form. */
	submit: string;
	needsCode: boolean;
	username: string;
	result: { message?: string; isDone?: boolean } | null | undefined;
	/** What has changed. */
	done: string;
	/** What counts if a lock comes before the answer, for a form that changes something itself. */
	standing?: Standing;
	lead: Snippet;
	/** More fields. */
	children?: Snippet;
} = $props();
let sending = $state(false);
/** The studio gave no answer that says what happened. */
let failure = $state<string | null>(null);
let mounted = true;
onDestroy(() => {
	mounted = false;
	// Said here so far. A lock that took the page away keeps it.
	sessionClient().dropNote();
});
const problem = $derived(failure ?? result?.message);
const text = css({ color: "muted", fontSize: "0.95rem" });
</script>

<section
	class={[settingsPanel, css({ paddingBlock: "var(--pad)" })]}
	aria-labelledby="security-step"
>
	<div class={credentials}>
		<h2 id="security-step" class={css({ fontSize: "1.5rem" })}>{title}</h2>
		{#if result?.isDone}
			<p role="status" tabindex="-1" {@attach (node) => node.focus()}>{done}</p>
		{:else}
			<p class={text}>{@render lead()}</p>
			<form
				method="POST"
				{action}
				class={fields}
				aria-busy={sending}
				{@attach enhance(({ cancel }) => {
					if (sending) return cancel();
					sending = true;
					failure = null;
					const answered = standing && followChange(standing);
					return async ({ result, update }) => {
						const isHere = mounted;
						const show = () => update({ reset: result.type === "success" });
						if (answered) failure = await answered(result, isHere ? show : null);
						else if (result.type === "error")
							failure = "The studio could not complete the request. Try again.";
						else if (isHere) await show();
						// SvelteKit has moved the focus to the page. A next step begins at its heading.
						document.querySelector<HTMLElement>("h2[tabindex]")?.focus();
						sending = false;
					};
				})}
			>
				<!-- Tells a password manager whose password this is. -->
				<input type="text" name="username" autocomplete="username" value={username} readonly hidden>
				<label class={[label, field]}
					>Current password<input
						class={control}
						type="password"
						name="password"
						required
						autocomplete="current-password"
					></label
				>
				{#if needsCode}
					<label class={[label, field]}
						>Authenticator or backup code<input
							class={control}
							name="code"
							required
							autocomplete="one-time-code"
							spellcheck="false"
						></label
					>
				{/if}
				{@render children?.()}
				{#if problem && !sending}
					<p
						class={css({ color: "danger" })}
						role="alert"
						tabindex="-1"
						{@attach (node) => node.focus()}
					>
						{problem}
					</p>
				{/if}
				<button class={primary} type="submit" disabled={sending}>{submit}</button>
				{#if standing}
					<LongWait busy={sending} />
				{/if}
			</form>
		{/if}
		<a class={textAction} href="/settings/security">Back to Security</a>
	</div>
</section>
