<script lang="ts">
import { onDestroy, type Snippet, tick } from "svelte";
import { sessionClient } from "#lib/session/session-client.ts";
import { control, label } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { enhance } from "$app/forms";
import { followChange, type Standing } from "./change.ts";
import LongWait from "./LongWait.svelte";
import { credentials, field, fields, leadText, primary } from "./owner-styles.ts";

/** Shows a new recovery key, then asks for two of its words from the owner's copy. */
let {
	title = $bindable(""),
	heading,
	words,
	asked,
	message,
	action,
	submit,
	standing,
	lead,
	cancel,
}: {
	/** What the page is about now. */
	title?: string;
	heading: "h1" | "h2";
	words: string[];
	/** Which words to ask for, from 0. */
	asked: number[];
	/** Why the last answer was refused. */
	message?: string;
	/** The form action that takes the two words. */
	action?: string;
	/** The button that confirms them. */
	submit: string;
	/** What counts if a lock comes before the answer. */
	standing: Standing;
	lead: Snippet;
	/** What else the owner can do, unless the words are being confirmed. */
	cancel?: Snippet<[boolean]>;
} = $props();
/** The words are away while the owner types two of them. */
let asking = $state(false);
let copied = $state(false);
let sending = $state(false);
/** The studio gave no answer that says what happened. */
let failure = $state<string | null>(null);
let mounted = true;
onDestroy(() => {
	mounted = false;
	// Said here so far. A lock that took the page away keeps it.
	sessionClient().dropNote();
});
const problem = $derived(failure ?? message);
let top = $state<HTMLElement>();
$effect.pre(() => {
	title = asking ? "Check your copy" : "Save your recovery key";
});
const names = ["first", "second"];
const secondary = studioButton({ appearance: "secondary" });

const list = css({
	display: "grid",
	gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
	gridTemplateRows: "repeat(8, auto)",
	gridAutoFlow: "column",
	gap: "0.4rem 0.75rem",
	margin: 0,
	padding: "1rem",
	listStyle: "none",
	background: "field",
	border: "1px solid {colors.line}",
	borderRadius: "9px",
	fontWeight: 600,
	"& li": { display: "flex", gap: "0.5rem", minWidth: 0 },
	"& span": {
		flex: "0 0 1.35rem",
		textAlign: "end",
		color: "muted",
		fontWeight: 450,
		fontVariantNumeric: "tabular-nums",
	},
	// Three columns of the longest words need more than a narrow phone has.
	"@media (max-width: 400px)": {
		gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
		gridTemplateRows: "repeat(12, auto)",
	},
});

async function show(next: boolean) {
	asking = next;
	copied = false;
	await tick();
	top?.focus();
}
async function copy() {
	copied = await navigator.clipboard.writeText(words.join(" ")).then(
		() => true,
		() => false,
	);
}
</script>

<div class={credentials}>
	<svelte:element this={heading} bind:this={top} tabindex="-1" class={css({ outline: "none" })}
		>{title}</svelte:element
	>
	{#if asking}
		<p class={leadText}>Enter words {asked[0] + 1} and {asked[1] + 1} to show that you saved it.</p>
		<form
			method="POST"
			{action}
			class={fields}
			{@attach enhance(() => {
				sending = true;
				failure = null;
				const answered = followChange(standing);
				return async ({ result, update }) => {
					const isHere = mounted;
					failure = await answered(result, isHere ? () => update({ reset: false }) : null);
					sending = false;
				};
			})}
		>
			{#each asked as position, at (position)}
				<label class={[label, field]}
					>Word {position + 1}<input
						class={control}
						name={names[at]}
						required
						autocomplete="off"
						autocapitalize="none"
						spellcheck="false"
					></label
				>
			{/each}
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
			<LongWait busy={sending} />
		</form>
		<button class={secondary} type="button" disabled={sending} onclick={() => show(false)}>
			Show the words again
		</button>
	{:else}
		<p class={leadText}>{@render lead()}</p>
		<ol class={list} aria-label="Recovery key">
			{#each words as word, at (at)}
				<li><span aria-hidden="true">{at + 1}</span>{word}</li>
			{/each}
		</ol>
		<button class={secondary} type="button" onclick={copy}>
			<span aria-live="polite">{copied ? "Copied" : "Copy the words"}</span>
		</button>
		<button class={primary} type="button" onclick={() => show(true)}>I have saved them</button>
	{/if}
	{@render cancel?.(sending)}
</div>
