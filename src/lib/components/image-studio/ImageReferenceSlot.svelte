<script lang="ts">
import { onDestroy, tick } from "svelte";
import {
	type ReferenceSlotDraft,
	referenceLabel,
} from "#lib/shared/image-studio/composer-draft.ts";
import {
	checkReferenceFile,
	isGifReference,
	parseReferenceUrl,
	publicReferenceUrlError,
	referenceFileAccept,
	type SeedreamReference,
} from "#lib/shared/image-studio/references.ts";
import type { SeedreamProvider } from "#lib/shared/image-studio/seedream-options.ts";
import { css } from "#styled-system/css";
import LocalCopyProgress from "../studio/LocalCopyProgress.svelte";
import type { LocalCopy } from "../studio/local-copy.svelte.ts";
import {
	referenceAction,
	requestControl,
	requestField,
	requestLabel,
} from "../studio/request-styles.ts";

const slot = css({ display: "grid", gap: "0.3rem", minWidth: 0, paddingBlock: "0.75rem" });
const fileName = css({ minWidth: 0, overflowWrap: "anywhere" });
const actionRow = css({
	display: "flex",
	alignItems: "center",
	flexWrap: "wrap",
	gap: "0 0.75rem",
});
const referenceDetail = css({ color: "muted", fontSize: "0.82rem" });

let {
	provider,
	gif = false,
	linksOnly,
	fixed,
	preventRemoval,
	index,
	hidden,
	label,
	slot: slotDraft,
	reference,
	localCopy,
	fileStatus,
	fileId,
	helpId,
	canMoveDown,
	reserveIdentity,
	onSelect,
	onRename,
	onMove,
	onRemove,
	onPreview,
}: {
	/** Null before a provider is connected: only a local JPEG or PNG can be prepared. */
	provider: SeedreamProvider | null;
	gif?: boolean;
	linksOnly: boolean;
	fixed: boolean;
	preventRemoval: boolean;
	index: number;
	hidden: boolean;
	/** The slot's visible name: "Reference image 2", or by role ("Source image", "Reference image 1"). */
	label: string;
	slot: ReferenceSlotDraft;
	reference: SeedreamReference | undefined;
	/** The staged copy of this slot's attached JPEG or PNG, when Siluet prepares one. */
	localCopy: LocalCopy | null;
	fileStatus: string;
	fileId: string;
	helpId: string;
	canMoveDown: boolean;
	reserveIdentity: () => number;
	onSelect: (
		reference: SeedreamReference,
		privateName?: string,
		replacementIdentity?: number,
	) => boolean;
	onRename: (name: string) => void;
	onMove: (offset: -1 | 1) => void;
	onRemove: () => void;
	onPreview: () => void;
} = $props();

const id = $props.id();
let urlField: HTMLInputElement;
let urlDisclosure: HTMLDetailsElement;
let url = $state("");
let candidateName = $state("");
let replacementIdentity = $state<number>();
let error = $state("");
let pending = $state(false);
let selection = 0;
const identity = $derived(referenceLabel(slotDraft.identity));
const candidateLabel = $derived(referenceLabel(replacementIdentity ?? slotDraft.identity));
const cleaning = $derived(
	reference?.kind === "file" && localCopy?.file === reference.file ? localCopy : null,
);
const failed = $derived(!!error || !!(!pending && cleaning?.failed));

function focusAttachment() {
	document.getElementById(fileId)?.focus({ preventScroll: true });
}

function tryAgain() {
	// The button leaves as cleaning starts. Keep focus on the attach control.
	focusAttachment();
	cleaning?.retry();
}

onDestroy(() => {
	selection++;
});

async function chooseFile(event: Event & { currentTarget: HTMLInputElement }) {
	const file = event.currentTarget.files?.[0];
	event.currentTarget.value = "";
	if (!file) return;

	const currentSelection = ++selection;
	error = "";
	pending = true;
	let result = await checkReferenceFile(provider, file, gif);
	if (selection !== currentSelection) return;
	if (!result && !(gif && isGifReference(file))) {
		try {
			const bitmap = await createImageBitmap(file);
			bitmap.close();
		} catch {
			result = "Could not decode this image. Choose a complete image file.";
		}
	}
	if (selection !== currentSelection) return;
	pending = false;
	if (result) {
		error = result;
		return;
	}
	if (onSelect({ kind: "file", file })) clearUrlFields();
}

async function chooseUrl() {
	const reference = parseReferenceUrl(url);
	if (!reference) {
		error = publicReferenceUrlError;
		urlField.focus();
		return;
	}

	selection++;
	pending = false;
	error = "";
	if (!onSelect(reference, candidateName, replacementIdentity)) return;
	clearUrlFields();
	await tick();
	focusAttachment();
}

function clearUrlFields() {
	url = "";
	candidateName = "";
	replacementIdentity = undefined;
	urlDisclosure.open = false;
}
</script>

{#snippet nameField(identity: string, value: string, onInput: (name: string) => void)}
	<label class={[requestField, requestLabel]}>
		Private name (optional)
		<input
			class={requestControl}
			type="text"
			aria-label={`Private name for reference ${identity}`}
			{value}
			oninput={(event) => onInput(event.currentTarget.value)}
			autocomplete="off"
			spellcheck="false"
		>
	</label>
{/snippet}

<div
	style:display={hidden ? "none" : undefined}
	class={[slot, index > 0 && css({ borderTop: "1px solid {colors.line}" })]}
>
	{#if linksOnly}
		<span class={requestLabel}>{label}</span>
	{:else}
		<label class={requestLabel} for={fileId}>{label}</label>
		<div
			class={[
				"group",
				css({
					position: "relative",
					display: "flex",
					alignItems: "center",
					minHeight: "44px",
					gap: "0.65rem",
					padding: "0.25rem",
					border: "1px dashed {colors.border}",
					borderRadius: "8px",
					fontSize: "0.85rem",
					"&:has(:focus-visible)": {
						outline: "3px solid {colors.accent}",
						outlineOffset: "3px",
					},
				}),
			]}
		>
			<span
				class={css({
					flex: "none",
					borderRadius: "5px",
					background: "canvas",
					padding: "0.35rem 0.6rem",
					color: "ink",
					fontWeight: 650,
					_groupHover: { color: "accent" },
				})}
				aria-hidden="true"
			>
				{reference?.kind === "file" ? "Replace file" : "Choose file"}
			</span>
			{#if reference?.kind === "file"}
				<span class={fileName} id={`${id}-name`}>{reference.file.name}</span>
			{/if}
			<input
				class={css({
					position: "absolute",
					inset: 0,
					width: "100%",
					height: "100%",
					opacity: 0,
					cursor: "pointer",
				})}
				id={fileId}
				type="file"
				accept={referenceFileAccept(provider, gif)}
				aria-describedby={`${helpId} ${id}-status${reference?.kind === "file" ? ` ${id}-name` : ""}`}
				onchange={chooseFile}
			>
		</div>
	{/if}
	{#if reference}
		{#if reference.kind === "url"}
			<p class={[fileName, referenceDetail]}>
				<strong class={css({ color: "ink" })}>Reference {identity}</strong> ·
				<span>{reference.hostname} (URL hidden)</span>
			</p>
			{@render nameField(identity, slotDraft.privateName, onRename)}
		{/if}
		<div class={[actionRow, referenceDetail]}>
			{#if reference.kind === "file"}
				<button
					class={referenceAction}
					type="button"
					onclick={onPreview}
					aria-label={`Preview ${label.toLowerCase()}`}
				>
					Preview
				</button>
			{/if}
			{#if !fixed}
				<button
					class={referenceAction}
					type="button"
					id={`${fileId}-up`}
					disabled={index === 0}
					onclick={() => onMove(-1)}
					aria-label={`Move up ${label.toLowerCase()}`}
				>
					Move up
				</button>
				<button
					class={referenceAction}
					type="button"
					id={`${fileId}-down`}
					disabled={!canMoveDown}
					onclick={() => onMove(1)}
					aria-label={`Move down ${label.toLowerCase()}`}
				>
					Move down
				</button>
			{/if}
			<button
				class={referenceAction}
				type="button"
				disabled={preventRemoval}
				onclick={onRemove}
				aria-label={`Remove ${label.toLowerCase()}`}
			>
				Remove
			</button>
		</div>
	{/if}

	<details
		class={referenceDetail}
		bind:this={urlDisclosure}
		ontoggle={(event) => {
			if (reference && event.currentTarget.open) replacementIdentity ??= reserveIdentity();
		}}
	>
		<summary
			id={linksOnly ? fileId : undefined}
			aria-label={linksOnly ? `Use a URL for ${label.toLowerCase()}` : undefined}
			aria-describedby={linksOnly ? helpId : undefined}
			class={css({
				minHeight: "44px",
				width: "fit-content",
				font: "inherit",
				fontWeight: 650,
				color: "accent",
				cursor: "pointer",
				paddingBlock: "0.65rem",
			})}
		>
			Use a URL
		</summary>
		<form
			class={requestField}
			onsubmit={(event) => {
				event.preventDefault();
				void chooseUrl();
			}}
		>
			<p class={requestLabel}>Reference {candidateLabel}</p>
			<label class={requestLabel} for={`${id}-url`}
				>HTTP or HTTPS URL for {label.toLowerCase()}</label
			>
			<input
				class={requestControl}
				bind:this={urlField}
				bind:value={url}
				id={`${id}-url`}
				type="text"
				inputmode="url"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				aria-describedby={`${id}-status`}
			>
			{@render nameField(candidateLabel, candidateName, (name) => (candidateName = name))}
			<button class={referenceAction} type="submit">Use URL</button>
		</form>
	</details>

	<p
		class={[
			css({ fontSize: "0.82rem", _empty: { position: "absolute" } }),
			failed ? css({ color: "danger" }) : css({ color: "muted" }),
		]}
		role="status"
		id={`${id}-status`}
	>
		{error || (pending ? "Checking file…" : cleaning ? fileStatus : "")}
	</p>
	{#if cleaning?.showsProgress && !error && !pending}
		<LocalCopyProgress copy={cleaning} {label} />
	{/if}
	{#if cleaning?.failed && !error && !pending}
		<button
			class={referenceAction}
			type="button"
			onclick={tryAgain}
			aria-describedby={`${id}-status`}
		>
			Try again
		</button>
	{/if}
</div>
