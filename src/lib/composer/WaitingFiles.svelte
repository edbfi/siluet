<script lang="ts">
import { kindList, mediaKinds } from "#lib/core/form/media.ts";
import { note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "./composer.svelte.ts";
import MediaTile from "./controls/MediaTile.svelte";

/** Files of the draft that the request has no place for. */
let {
	model,
	onuse,
}: {
	/** What the chosen model is called. */
	model?: string;
	onuse: (id: string) => void;
} = $props();
const id = $props.id();
const composer = getComposer();
const files = $derived(composer.waiting);
const kinds = $derived(mediaKinds.filter((kind) => files.some((file) => file.kind === kind)));
const several = $derived(files.length > 1);
const reason = $derived.by(() => {
	if (!model)
		return `Choose a model that takes ${several ? "these files" : `this ${kindList(kinds)}`}.`;
	if (composer.jsonError) return "Finish the edited JSON first, or go back to the form’s request.";
	if (files.some(({ id }) => composer.fits(id))) return `Not used with ${model} yet.`;
	const what = several ? "these files" : `this ${kindList(kinds)}`;
	return files.some((file) => composer.takes(file))
		? `${model} has no free place for ${what}. Remove another file or choose another model.`
		: `${model} has no field just for ${what}. Kept for a model that does.`;
});
</script>

<section
	aria-label="Files without a place"
	class={css({
		display: "grid",
		gridTemplateColumns: "minmax(0, 1fr)",
		gap: "0.6rem",
		padding: "0.75rem",
		border: "1px solid {colors.line}",
		borderRadius: "10px",
		background: "field",
	})}
>
	{#each files as { id: file, name, kind } (file)}
		<div>
			<MediaTile
				address={file}
				accepts={[kind]}
				label={name}
				waiting={`${id}-reason`}
				onremove={() => composer.removeWaiting(file)}
			/>
			{#if composer.fits(file)}
				<button
					type="button"
					class={[textAction, css({ marginBlockEnd: "-0.6rem" })]}
					aria-label={`Use ${name} here`}
					onclick={() => onuse(file)}
				>
					Use here
				</button>
			{/if}
		</div>
	{/each}
	<p id={`${id}-reason`} class={note} role="status">{reason}</p>
</section>
