<script lang="ts">
import { type Lock, sessionClient } from "#lib/session/session-client.ts";
import { css } from "#styled-system/css";
import SignInForm from "./SignInForm.svelte";
import StayingDialog from "./StayingDialog.svelte";

/** Stands in for the page while the studio is not open for this browser. */
let {
	lock,
	note,
	holdsWork,
}: {
	lock: Lock;
	/** Which password or recovery key counts now. */
	note: string | null;
	holdsWork: boolean;
} = $props();
let content = $state<HTMLElement>();
const { username } = sessionClient();

/** The field that is still empty, or the text that says what goes on. */
const first = () =>
	content?.querySelector<HTMLElement>(
		`${username ? "[type=password], [name=code], textarea" : "input"}, [role=status], button`,
	);
const asksPassword = $derived(lock === "locked" || lock === "finishing");
// The dialog stays while one state follows another, and its focus moves on, unless the form stays too.
$effect(() => {
	if (asksPassword || lock) first()?.focus();
});
const form = css({ "& form": { width: "100%" }, "& h1": { fontSize: "1.65rem" } });
const quiet = css({
	outline: "none",
	"& p": { color: "muted", marginBlockStart: "0.75rem" },
});
</script>

<StayingDialog titleId="lock-title" {first}>
	<div bind:this={content}>
		{#if asksPassword}
			<div class={form}>
				<SignInForm
					kind="reopen"
					title={lock === "locked" ? "Siluet is locked" : "Siluet is finishing your jobs"}
					titleId="lock-title"
					{username}
				>
					{#snippet lead()}
						{lock === "finishing" ? "Then it locks." : ""}
						{note ?? "Enter your password to go on."}
						{holdsWork ? "Your draft is still here." : ""}
					{/snippet}
				</SignInForm>
			</div>
		{:else}
			<div class={quiet} role="status" tabindex="-1">
				<h2 id="lock-title">{lock === "locking" ? "Locking…" : "Siluet does not answer"}</h2>
				<p>
					{lock === "locking"
						? "Siluet finishes what is under way first."
						: "If you stopped it, start it again. This page then goes on by itself."}
					{note}
					{holdsWork ? "Your draft is still here." : ""}
				</p>
			</div>
		{/if}
	</div>
</StayingDialog>
