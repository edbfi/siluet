<script lang="ts">
import { tick } from "svelte";
import { parseReferenceUrl, publicReferenceUrlError } from "#lib/shared/image-studio/references.ts";
import type { ImageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import {
	createZImageDraft,
	type ZImageDraft,
	zImagePromptHint,
	zImageSizes,
} from "#lib/shared/image-studio/z-image.ts";
import { zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { css } from "#styled-system/css";
import {
	referenceAction,
	requestControl,
	requestError,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
	requestLink,
} from "../studio/request-styles.ts";
import ImagePrompt from "./ImagePrompt.svelte";
import ImageSelect, { operationChoices, ratioChoices } from "./ImageSelect.svelte";

let {
	draft = $bindable(),
	onEdit,
	privateName = $bindable(),
	connected,
	promptError,
	copy,
}: {
	draft: ZImageDraft;
	onEdit: () => void;
	privateName: string;
	connected: boolean;
	promptError?: string;
	copy: ImageReviewGuidance["fields"];
} = $props();
const id = $props.id();
let candidate = $state("");
let urlError = $state("");
let urlField = $state<HTMLInputElement>();
let nameField = $state<HTMLInputElement>();
function switchMode(operation: ZImageDraft["operation"]) {
	draft = createZImageDraft(operation, draft.prompt);
	candidate = "";
	privateName = "";
	urlError = "";
}
async function stage(event: SubmitEvent) {
	event.preventDefault();
	const reference = parseReferenceUrl(candidate);
	if (!reference) {
		urlError = publicReferenceUrlError;
		urlField?.focus();
		return;
	}
	onEdit();
	draft.references = [reference];
	candidate = "";
	urlError = "";
	await tick();
	nameField?.focus();
}
async function remove() {
	onEdit();
	draft.references = [];
	privateName = "";
	await tick();
	urlField?.focus();
}
</script>
<div class={requestFields}>
	<div class={requestField}>
		<span class={requestLabel}>API provider</span>
		{#if connected}
			<span>Poyo.ai</span>
		{:else}
			<a
				class={css(requestLink, {
					display: "inline-flex",
					alignItems: "center",
					width: "fit-content",
					minHeight: "44px",
				})}
				href="/settings/providers/poyo"
				>Connect Poyo.ai in Settings</a
			>
		{/if}
	</div>
	<ImageSelect
		label="Operation"
		choices={operationChoices(zImageModel.id, draft.provider)}
		value={draft.operation}
		onchange={switchMode}
	/>
</div>
{#if draft.operation === "edit"}
	<fieldset class={requestFieldset}>
		<legend class={requestLegend}>Reference image</legend>
		<p class={requestHelp} id={`${id}-help`}>
			{copy.zImageSource}
		</p>
		{#if draft.references[0]}
			<p class={css({ overflowWrap: "anywhere" })}>{draft.references[0].hostname} (URL hidden)</p>
			<label class={[requestField, requestLabel]}
				>Private name (optional)
				<input
					class={requestControl}
					bind:this={nameField}
					bind:value={privateName}
					autocomplete="off"
				>
			</label>
			<button class={referenceAction} type="button" onclick={remove}>Remove reference</button>
		{:else}
			<form onsubmit={stage} class={requestField}>
				<label class={[requestField, requestLabel]}
					>Public image URL
					<input
						class={requestControl}
						bind:this={urlField}
						bind:value={candidate}
						oninput={() => (urlError = "")}
						inputmode="url"
						autocomplete="off"
						spellcheck="false"
						aria-invalid={!!urlError}
						aria-describedby={urlError ? `${id}-help ${id}-error` : `${id}-help`}
					>
				</label>
				{#if urlError}
					<p class={requestError} role="status" id={`${id}-error`}>{urlError}</p>
				{/if}
				<button class={referenceAction} type="submit">Use URL</button>
			</form>
		{/if}
	</fieldset>
{/if}
<ImagePrompt
	copy={copy.prompt}
	bind:prompt={draft.prompt}
	{onEdit}
	operation={draft.operation}
	error={promptError}
	hint={zImagePromptHint}
/>
<ImageSelect
	label="Aspect ratio"
	value={draft.options.size ?? ""}
	choices={ratioChoices(zImageSizes, draft.operation === "edit" ? "Provider default" : undefined)}
	onchange={(size) => (draft.options = size ? { size } : {})}
/>
