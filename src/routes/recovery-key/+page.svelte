<script lang="ts">
import { tick } from "svelte";
import OwnerPage from "#lib/components/owner/OwnerPage.svelte";
import {
	credentials,
	field,
	fields,
	leadText,
	primary,
} from "#lib/components/owner/owner-styles.ts";
import { control, label } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { enhance } from "$app/forms";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
/** The words are away while the owner types two of them. */
let asking = $state(false);
let copied = $state(false);
let sending = $state(false);
let heading = $state<HTMLElement>();
const title = $derived(asking ? "Check your copy" : "Save your recovery key");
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
	heading?.focus();
}
async function copy() {
	copied = await navigator.clipboard.writeText(data.words.join(" ")).then(
		() => true,
		() => false,
	);
}
</script>

<OwnerPage {title}>
	<div class={credentials}>
		<h1 bind:this={heading} tabindex="-1" class={css({ outline: "none" })}>{title}</h1>
		{#if asking}
			<p class={leadText}>
				Enter words {data.asked[0] + 1} and {data.asked[1] + 1} to show that you saved it.
			</p>
			<form
				method="POST"
				class={fields}
				{@attach enhance(() => {
					sending = true;
					return async ({ update }) => {
						await update({ reset: false });
						sending = false;
					};
				})}
			>
				{#each data.asked as position, at (position)}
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
				{#if form?.message}
					<p class={css({ color: "danger" })} role="alert">{form.message}</p>
				{/if}
				<button class={primary} type="submit" disabled={sending}>Open my studio</button>
			</form>
			<button class={secondary} type="button" disabled={sending} onclick={() => show(false)}>
				Show the words again
			</button>
		{:else}
			<p class={leadText}>
				These 24 words open your studio if you forget your password. Without both, nobody can open
				what is encrypted. Keep them away from this computer.
			</p>
			<ol class={list}>
				{#each data.words as word, at (at)}
					<li><span aria-hidden="true">{at + 1}</span>{word}</li>
				{/each}
			</ol>
			<button class={secondary} type="button" onclick={copy}>
				<span aria-live="polite">{copied ? "Copied" : "Copy the words"}</span>
			</button>
			<button class={primary} type="button" onclick={() => show(true)}>I have saved them</button>
		{/if}
	</div>
</OwnerPage>
