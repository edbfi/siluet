<script lang="ts">
import { useTooltip } from "@ark-ui/svelte/tooltip";
import { untrack } from "svelte";
import type { HTMLAnchorAttributes } from "svelte/elements";
import { isMoving, stateText, stateTone, statusText } from "#lib/activity/activity.ts";
import ProgressRing from "#lib/activity/ProgressRing.svelte";
import Icon from "#lib/components/Icon.svelte";
import type { JobSummary } from "#lib/core/contract.ts";
import type { MediaItem } from "#lib/core/media.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { filePage } from "./file-page.ts";
import { fileLabel, nameOf, sentText, stateHelp } from "./words.ts";

let {
	job,
	file,
	selected,
	pinned,
	isNew,
	onpick,
}: {
	job: JobSummary;
	/** Absent while the job has no file to show. */
	file?: MediaItem;
	selected: boolean;
	pinned: boolean;
	/** The page showed its job at work before. */
	isNew: boolean;
	onpick: (file: MediaItem) => void;
} = $props();

const id = $props.id();
const caption = useTooltip(() => ({
	id,
	openDelay: 200,
	closeDelay: 150,
	// The pointer can go on to the caption, and a tile that the keyboard scrolls into view keeps it.
	interactive: true,
	closeOnScroll: false,
	// The strip scrolls, and would cut off what leaves it.
	positioning: {
		strategy: "fixed" as const,
		placement: "top",
		gutter: 10,
		overflowPadding: 12,
		hideWhenDetached: true,
	},
}));
const tone = $derived(stateTone(job));
const reason = $derived(tone && [job.message, stateHelp(job)].filter(Boolean).join(" "));
/** Once, as the tile appears. */
const develops = untrack(() => isNew);

const box = css({
	position: "relative",
	display: "grid",
	placeItems: "center",
	width: "100%",
	aspectRatio: "1.65",
	maxHeight: "clamp(3.75rem,10svh,6.75rem)",
	padding: 0,
	border: 0,
	borderRadius: "7px",
	background: "surface",
	color: "muted",
	fontSize: "0.8rem",
	"&[aria-pressed=true]": { outline: "2px solid {colors.accent}", outlineOffset: "3px" },
	"&[data-pinned=true]": { outline: "2px dashed {colors.muted}", outlineOffset: "3px" },
	"&:hover, &:focus-visible": { outline: "2px solid {colors.ink}", outlineOffset: "3px" },
	"&[data-tone=danger]": { color: "danger" },
	"&[data-tone=warning]": { color: "warning" },
});
</script>

{#if file}
	<button
		{...caption().getTriggerProps()}
		type="button"
		class={[
			box,
			css({
				"& > span": { borderRadius: "inherit", position: "absolute", inset: 0 },
				// The picture comes up where its progress was.
				"&[data-new] img": {
					animation: "develop 1.1s cubic-bezier(0.16, 1, 0.3, 1) backwards",
					"@media (prefers-reduced-motion: reduce)": { animation: "none" },
				},
			}),
		]}
		aria-pressed={selected}
		data-pinned={pinned}
		data-new={develops || undefined}
		aria-label={`Show ${fileLabel(job, file)}`}
		onclick={() => {
			caption().setOpen(false);
			onpick(file);
		}}
	>
		<Thumbnail item={file} />
	</button>
{/if}
<a
	{...file ? {} : (caption().getTriggerProps() as HTMLAnchorAttributes)}
	class={css({
		display: "grid",
		fontSize: "0.8rem",
		color: "muted",
		textDecoration: "none",
		"&[data-tone=danger]": { color: "danger" },
		"&[data-tone=warning]": { color: "warning" },
		_hover: { color: "accent", "& > span:last-child": { textDecoration: "underline" } },
	})}
	href={filePage(job.job, file?.id)}
	aria-label={`${statusText(job)}, open job for ${file ? fileLabel(job, file) : nameOf(job)}`}
	data-tone={tone}
>
	{#if !file}
		<span class={box} data-tone={tone}>
			{#if isMoving(job)}
				<ProgressRing item={job} />
			{:else}
				<Icon name={tone ? "warning" : job.output} />
			{/if}
		</span>
	{/if}
	<span
		class={css({
			marginTop: "0.35rem",
			minHeight: "1.65rem",
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			"& svg": { width: "1rem", height: "1rem" },
		})}
	>
		{stateText(job)}<Icon name="forward" />
	</span>
</a>
{#if caption().open}
	<div {...caption().getPositionerProps()}>
		<div
			{...caption().getContentProps()}
			class={css({
				display: "grid",
				gap: "0.35rem",
				zIndex: 10,
				width: "max-content",
				maxWidth: "min(19rem, 100vw - 1.5rem)",
				padding: "0.8rem 1rem",
				border: "1px solid {colors.line}",
				borderRadius: "10px",
				background: "field",
				color: "ink",
				boxShadow: "0 10px 30px rgb(8 8 11 / 0.34)",
				overflowWrap: "anywhere",
				"&[data-state=open]": {
					animation: "lift 180ms cubic-bezier(0.16, 1, 0.3, 1)",
					"@media (prefers-reduced-motion: reduce)": { animation: "none" },
				},
			})}
		>
			<p
				class={css({
					font: "450 1.1rem / 1.35 {fonts.display}",
					textWrap: "pretty",
					lineClamp: 5,
				})}
			>
				{nameOf(job)}
			</p>
			<p class={note}>{job.promptLine ? job.title : job.provider}, {sentText(job)}</p>
			{#if reason}
				<p
					class={css({
						fontSize: "0.85rem",
						lineClamp: 8,
						"&[data-tone=danger]": { color: "danger" },
						"&[data-tone=warning]": { color: "warning" },
					})}
					data-tone={tone}
				>
					{reason}
				</p>
			{/if}
		</div>
	</div>
{/if}
