<script lang="ts">
import { attachmentIds } from "#lib/core/form/request.ts";
import {
	caution,
	controlBase,
	label,
	note,
	panelHeading,
	textAction,
} from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "./composer.svelte.ts";

let { id }: { id: string } = $props();

const composer = getComposer();
const files = $derived(
	attachmentIds(composer.request).flatMap((id) => composer.attachment(id) ?? []),
);
const price = $derived(composer.spec?.price);
const source = $derived(composer.spec?.source);

const section = css({ display: "grid", gap: "0.35rem", minWidth: 0 });
const list = css({ margin: 0, paddingInlineStart: "1.15rem", display: "grid", gap: "0.25rem" });
const day = (time: string) => time.slice(0, 10);
</script>

<section
	{id}
	tabindex="-1"
	class={css({
		display: "grid",
		alignContent: "start",
		gap: "1.25rem",
		gridTemplateColumns: "minmax(0, 1fr)",
		borderBlockStart: "1px solid {colors.line}",
		paddingBlockStart: "1rem",
		overflowWrap: "anywhere",
	})}
	aria-labelledby={`${id}-heading`}
>
	<h2 class={panelHeading} id={`${id}-heading`}>Request details</h2>

	<div class={section}>
		<label class={label} for={`${id}-json`}>Request as JSON</label>
		<textarea
			class={css(controlBase, {
				minHeight: "12rem",
				maxHeight: "60vh",
				fontFamily: "ui-monospace, monospace",
				fontSize: "0.85rem",
				resize: "vertical",
				fieldSizing: "content",
			})}
			id={`${id}-json`}
			rows="12"
			spellcheck="false"
			autocomplete="off"
			value={composer.jsonText}
			aria-invalid={!!composer.jsonError}
			aria-describedby={`${id}-json-help`}
			oninput={({ currentTarget }) => composer.editJson(currentTarget.value)}
			onblur={() => composer.settleJson()}
		></textarea>
		{#if composer.jsonError}
			<div id={`${id}-json-help`} role="status">
				<p class={caution}>{composer.jsonError} Send uses the values in the form.</p>
				<button type="button" class={textAction} onclick={() => composer.resetJson()}>
					Go back to the form’s request
				</button>
			</div>
		{:else}
			<p class={note} id={`${id}-json-help`}>
				Edits here change the form.
				{#if files.length}
					Siluet replaces each “attachment:…” with a link just before sending.
				{/if}
			</p>
		{/if}
	</div>

	{#if composer.warnings.length}
		<div class={section}>
			<h3 class={label}>The provider may refuse this</h3>
			<ul class={[caution, list]}>
				{#each composer.warnings as warning, at (at)}
					<li>{warning}</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if files.length}
		<div class={section}>
			<h3 class={label}>Files</h3>
			<ul class={[note, list]}>
				{#each files as file, at (at)}
					<li>
						{file.name}{file.kind === "image"
							? ""
							: file.seconds
								? ` · ${file.seconds.toFixed(1)} seconds`
								: " · length unknown"}
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	<div class={section}>
		<h3 class={label}>Price</h3>
		{#if price}
			<p class={[note, css({ whiteSpace: "pre-line" })]}>{price.text}</p>
			<p class={note}>Read on {day(price.readAt)}.</p>
		{:else}
			<p class={note}>The provider has not published a price that Siluet can read.</p>
		{/if}
	</div>

	{#if source}
		<div class={section}>
			<h3 class={label}>Options</h3>
			<p class={note}>
				Read on {day(source.readAt)} from
				{#if source.url.startsWith("https://")}
					<a class={css({ color: "accent" })} href={source.url} target="_blank" rel="noreferrer"
						>the provider’s documentation</a
					>.
				{:else}
					the provider’s documentation.
				{/if}
			</p>
		</div>
	{/if}
</section>
