<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Icon from "#lib/components/Icon.svelte";
import type { GalleryItem } from "#lib/core/contract.ts";
import { filePage } from "#lib/jobs/file-page.ts";
import RepeatActions from "#lib/jobs/RepeatActions.svelte";
import UseFile from "#lib/jobs/UseFile.svelte";
import { nameOf, sizeText, timeText } from "#lib/jobs/words.ts";
import FileActions from "#lib/media/FileActions.svelte";
import MediaView from "#lib/media/MediaView.svelte";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { iconAction, label, note, panelHeading } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";

let {
	item,
	files,
	previous,
	next,
	onshow,
	onclose,
	onremoved,
}: {
	item: GalleryItem;
	/** Every file of the same job. */
	files: GalleryItem[];
	previous?: GalleryItem;
	next?: GalleryItem;
	onshow: (item: GalleryItem) => void;
	onclose: () => void;
	onremoved: (item: GalleryItem) => void;
} = $props();

let asking = $state(false);
let removing = $state(false);
let problem = $state<string | null>(null);

const id = $props.id();
const dialog = useDialog(() => ({
	id,
	open: true,
	onOpenChange: ({ open }) => {
		if (!open) onclose();
	},
}));

function step(event: KeyboardEvent) {
	// A focused player seeks with the same keys.
	if (asking || event.target instanceof HTMLVideoElement) return;
	const to = { ArrowLeft: previous, ArrowRight: next }[event.key];
	if (to) onshow(to);
}
const fact = css({ display: "grid", gap: "0.1rem" });
</script>

<svelte:window onkeydown={step} />
<div
	{...dialog().getBackdropProps()}
	class={css({ position: "fixed", inset: 0, zIndex: 20, background: "rgb(12 10 16 / 76%)" })}
></div>
<div
	{...dialog().getPositionerProps()}
	class={css({
		position: "fixed",
		inset: 0,
		zIndex: 21,
		display: "grid",
		placeItems: "center",
		padding: "clamp(0rem, 2vw, 1.5rem)",
	})}
>
	<div
		{...dialog().getContentProps()}
		class={css({
			display: "grid",
			gridTemplateColumns: "minmax(0, 1fr) 20rem",
			gridTemplateRows: "minmax(0, 1fr)",
			width: "min(100%, 82rem)",
			height: "min(100%, 54rem)",
			overflow: "hidden",
			borderRadius: "15px",
			background: "surface",
			color: "ink",
			"@media (max-width: 860px)": {
				display: "block",
				height: "100%",
				overflowY: "auto",
				borderRadius: 0,
			},
		})}
	>
		<div
			class={css({
				display: "grid",
				alignItems: "center",
				minHeight: 0,
				height: "100%",
				maxHeight: "min(54rem, 100dvh - 3rem)",
				background: "canvas",
				"@media (max-width: 860px)": { height: "auto", minHeight: "12rem", maxHeight: "70dvh" },
			})}
		>
			<MediaView {item} />
		</div>
		<div
			class={css({
				display: "grid",
				alignContent: "start",
				gap: "1.15rem",
				minWidth: 0,
				padding: "1rem 1.25rem 1.25rem",
				borderInlineStart: "1px solid {colors.line}",
				overflowY: "auto",
				"@media (max-width: 860px)": { borderInlineStart: 0, overflowY: "visible" },
			})}
		>
			<div class={css({ display: "flex", marginInline: "-0.6rem" })}>
				{#each [
					[previous, "back", "Newer file"],
					[next, "forward", "Older file"],
				] as const as [to, icon, name] (name)}
					<button
						type="button"
						class={[iconAction, css({ flex: "none", width: "44px" })]}
						aria-label={name}
						disabled={!to}
						onclick={() => to && onshow(to)}
					>
						<Icon name={icon} />
					</button>
				{/each}
				<button
					{...dialog().getCloseTriggerProps()}
					type="button"
					class={[iconAction, css({ flex: "none", width: "44px", marginInlineStart: "auto" })]}
					aria-label="Close"
				>
					<Icon name="remove" />
				</button>
			</div>
			<div class={css({ display: "grid", gap: "0.25rem" })}>
				<h2
					{...dialog().getTitleProps()}
					class={[panelHeading, css({ lineClamp: 5, overflowWrap: "anywhere" })]}
				>
					{nameOf(item)}
				</h2>
				{#if item.promptLine}
					<p class={note}>{item.title}</p>
				{/if}
				<p class={note}>{item.name}</p>
			</div>
			<FileActions {item} />
			{#key item.id}
				{#if item.job}
					<RepeatActions job={item.job} />
				{/if}
				<UseFile {item} />
			{/key}
			<dl class={css({ display: "grid", gap: "0.75rem", margin: 0, "& dd": { margin: 0 } })}>
				<div class={fact}>
					<dt class={note}>Saved</dt>
					<dd>
						<time datetime={new Date(item.savedAt).toISOString()}>{timeText(item.savedAt)}</time>
					</dd>
				</div>
				<div class={fact}>
					<dt class={note}>Size</dt>
					<dd>{sizeText(item.size)}</dd>
				</div>
				{#if item.job}
					<div class={fact}>
						<dt class={note}>Made by</dt>
						<dd>
							<a class={css({ color: "accent" })} href={filePage(item.job, item.id)}
								>Open its job</a
							>
						</dd>
					</div>
				{/if}
			</dl>
			{#if files.length > 1}
				<div class={css({ display: "grid", gap: "0.5rem" })}>
					<h3 class={label}>{files.length} files from this job</h3>
					<ul
						class={css({
							display: "grid",
							gap: "0.25rem",
							margin: 0,
							padding: 0,
							listStyle: "none",
						})}
					>
						{#each files as file (file.id)}
							<li>
								<button
									type="button"
									class={css({
										display: "grid",
										gridTemplateColumns: "3rem minmax(0, 1fr)",
										alignItems: "center",
										gap: "0.75rem",
										width: "100%",
										padding: "0.25rem",
										border: 0,
										borderRadius: "8px",
										background: "transparent",
										color: "ink",
										fontSize: "0.85rem",
										fontWeight: 400,
										textAlign: "start",
										_hover: { background: "canvas" },
										"&[aria-current]": { background: "accentSurface", fontWeight: 650 },
									})}
									aria-current={file.id === item.id || undefined}
									onclick={() => onshow(file)}
								>
									<span
										class={css({
											display: "block",
											height: "3rem",
											overflow: "hidden",
											borderRadius: "6px",
										})}
									>
										<Thumbnail item={file} />
									</span>
									<span class={css({ overflowWrap: "anywhere" })}>{file.name}</span>
								</button>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
			<form
				method="POST"
				action="?/remove"
				{@attach enhance(({ cancel }) => {
					if (removing) return cancel();
					removing = true;
					problem = null;
					return ({ result }) => {
						removing = false;
						if (result.type !== "success") {
							problem = "The file was not removed. Try again.";
							return;
						}
						asking = false;
						onremoved(item);
					};
				})}
			>
				<input type="hidden" name="id" value={item.id}>
				<ConfirmDialog
					bind:open={asking}
					title="Remove this file?"
					action="Remove"
					pending={removing}
					error={problem}
				>
					<p>Siluet deletes {item.name} from this computer. This cannot be undone.</p>
				</ConfirmDialog>
			</form>
		</div>
	</div>
</div>
