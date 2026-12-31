<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import { isAttachmentId } from "#lib/core/attachment.ts";
import type { MediaKind } from "#lib/core/form/media.ts";
import { caution, iconAction, note, panelHeading, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "../composer.svelte.ts";

let {
	address,
	accepts,
	position,
	label,
	waiting,
	onback,
	onforward,
	onremove,
}: {
	address: string;
	accepts: MediaKind[];
	/** Its place in a list, which prompts often refer to. */
	position?: number;
	label: string;
	/** ID of the text that says why the file has no place yet. */
	waiting?: string;
	onback?: () => void;
	onforward?: () => void;
	onremove: () => void;
} = $props();

const composer = getComposer();
const attachment = $derived(composer.attachment(address));
const upload = $derived(composer.upload(address));
const file = $derived(attachment?.file);
const kind = $derived(attachment?.kind ?? (accepts.length === 1 ? accepts[0] : undefined));
const name = $derived(
	attachment?.name ?? (isAttachmentId(address) ? "File is not attached" : address),
);
const spoken = $derived(position ? `${label} ${position}` : label);
const share = $derived(
	upload?.state === "sending" && upload.total
		? Math.floor((100 * upload.loaded) / upload.total)
		: undefined,
);
const length = $derived.by(() => {
	const seconds = attachment?.seconds;
	if (!seconds) return "";
	const whole = Math.round(seconds);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
});

let preview = $state("");
let dialog = $state<HTMLDialogElement>();
$effect(() => {
	if (!file) return;
	const url = URL.createObjectURL(file);
	preview = url;
	return () => {
		preview = "";
		URL.revokeObjectURL(url);
	};
});

const cover = css({ width: "100%", height: "100%", objectFit: "cover" });
const large = css({ display: "block", maxWidth: "100%", maxHeight: "75vh", marginInline: "auto" });
</script>

{#snippet picture()}
	{#if preview && kind === "image"}
		<img class={cover} src={preview} alt="">
	{:else if preview && kind === "video"}
		<!-- svelte-ignore a11y_media_has_caption -->
		<video class={cover} src={preview} preload="metadata" muted playsinline></video>
	{:else}
		<Icon name={file || attachment ? (kind ?? "add") : "link"} />
	{/if}
	{#if position}
		<span class={css({ insetBlockStart: "0.3rem", insetInlineStart: "0.3rem" })}>{position}</span>
	{/if}
	{#if length}
		<span class={css({ insetBlockEnd: "0.3rem", insetInlineEnd: "0.3rem" })}>{length}</span>
	{/if}
{/snippet}

<!-- biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls. -->
<div
	role="group"
	aria-label={name}
	aria-describedby={waiting}
	data-file={address}
	tabindex="-1"
	class={css({
		borderRadius: "8px",
		display: "grid",
		gridTemplateColumns: "4.5rem minmax(0, 1fr) auto",
		gap: "0.65rem",
		alignItems: "center",
		minWidth: 0,
	})}
>
	<svelte:element
		this={preview ? "button" : "div"}
		role={preview ? undefined : "presentation"}
		type={preview ? "button" : undefined}
		class={css({
			position: "relative",
			display: "grid",
			gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
			placeItems: "center",
			width: "100%",
			height: "3.25rem",
			padding: 0,
			overflow: "hidden",
			border: "1px solid {colors.line}",
			borderRadius: "8px",
			background: "canvas",
			color: "muted",
			"& > span": {
				position: "absolute",
				minWidth: "1.35rem",
				paddingInline: "0.3rem",
				borderRadius: "5px",
				background: "overlay",
				color: "overlayInk",
				fontSize: "0.75rem",
				fontWeight: 600,
				fontVariantNumeric: "tabular-nums",
				textAlign: "center",
			},
		})}
		aria-label={preview ? `Preview ${spoken}` : undefined}
		onclick={() => dialog?.showModal()}
	>
		{@render picture()}
	</svelte:element>
	<div
		class={css({
			minWidth: 0,
			display: "grid",
			gridTemplateColumns: "minmax(0, 1fr)",
			gap: "0.2rem",
		})}
	>
		{#if upload?.state === "sending"}
			<div
				class={css({
					height: "0.3rem",
					borderRadius: "999px",
					background: "line",
					overflow: "hidden",
				})}
				role="progressbar"
				aria-label={`Upload of ${name}`}
				aria-valuemin="0"
				aria-valuemax="100"
				aria-valuenow={share}
			>
				<div
					class={css({ height: "100%", background: "accent" })}
					style:width={`${share ?? 100}%`}
					style:opacity={share === undefined ? 0.4 : undefined}
				></div>
			</div>
		{/if}
		<p
			class={css({
				fontSize: "0.85rem",
				fontWeight: 550,
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap",
			})}
			title={name}
		>
			{share === undefined ? name : `${share}% · ${name}`}
		</p>
		{#if waiting}
			<!-- Nothing sends it from here. -->
		{:else if upload?.state !== "failed" && kind !== "image" && attachment}
			<p class={note}>Sent as it is</p>
		{:else if upload?.state === "done" && upload.treatment === "as-is"}
			<p class={note}>Sent unchanged</p>
		{/if}
	</div>
	<div class={css({ display: "flex", "& button:not(:last-child) svg": { rotate: "90deg" } })}>
		{#if onback || onforward}
			<button
				type="button"
				class={iconAction}
				aria-label={`Move ${spoken} earlier`}
				disabled={!onback}
				onclick={onback}
			>
				<Icon name="back" />
			</button>
			<button
				type="button"
				class={iconAction}
				aria-label={`Move ${spoken} later`}
				disabled={!onforward}
				onclick={onforward}
			>
				<Icon name="forward" />
			</button>
		{/if}
		<button type="button" class={iconAction} aria-label={`Remove ${spoken}`} onclick={onremove}>
			<Icon name="remove" />
		</button>
	</div>
	{#if upload?.state === "failed"}
		<div class={css({ gridColumn: "1/-1" })}>
			<p class={caution} role="alert">
				{upload.uncleaned ? upload.message : `Upload failed. ${upload.message}`}
			</p>
			<button
				type="button"
				class={[textAction, css({ marginBlock: "-0.4rem" })]}
				aria-label={`${upload.uncleaned ? "Send unchanged" : "Retry"}: ${name}`}
				onclick={() => composer.retryUpload(address, upload.uncleaned)}
			>
				{upload.uncleaned ? "Send unchanged" : "Retry"}
			</button>
		</div>
	{/if}
</div>

{#if preview}
	<dialog
		bind:this={dialog}
		class={css({
			width: "min(60rem, 92vw)",
			padding: "1rem",
			border: "1px solid {colors.line}",
			borderRadius: "15px",
			background: "surface",
			color: "ink",
			_backdrop: { background: "rgb(0 0 0 / 65%)" },
		})}
		aria-label={`Preview ${spoken}`}
	>
		<div
			class={css({
				display: "flex",
				alignItems: "center",
				justifyContent: "space-between",
				gap: "1rem",
				marginBlockEnd: "0.75rem",
			})}
		>
			<h2 class={[panelHeading, css({ overflowWrap: "anywhere" })]}>{name}</h2>
			<form method="dialog">
				<button
					type="submit"
					class={[iconAction, css({ width: "44px" })]}
					aria-label="Close preview"
				>
					<Icon name="remove" />
				</button>
			</form>
		</div>
		{#if kind === "image"}
			<img class={large} src={preview} alt={name}>
		{:else if kind === "video"}
			<!-- svelte-ignore a11y_media_has_caption -->
			<!-- biome-ignore lint/a11y/useMediaCaption: the user’s own file has no caption track -->
			<video class={large} src={preview} controls preload="none"></video>
		{:else}
			<!-- biome-ignore lint/a11y/useMediaCaption: the user’s own file has no caption track -->
			<audio class={css({ width: "100%" })} src={preview} controls preload="none"></audio>
		{/if}
	</dialog>
{/if}
