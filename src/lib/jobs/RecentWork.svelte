<script lang="ts">
import type { RecentFile } from "#lib/core/contract.ts";
import { shownAs } from "#lib/core/media.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { nameOf, timeText } from "./words.ts";

/** The newest pictures, the first one large. */
let { files }: { files: RecentFile[] } = $props();
const id = $props.id();
const [first, ...others] = $derived(files);
// The small picture is too coarse at this size.
const large = $derived(
	first && shownAs(first.type) === "image" ? { ...first, preview: undefined } : first,
);
// A file outlives its job.
const pageOf = ({ id, job }: RecentFile) =>
	job ? `/jobs/${encodeURIComponent(job)}?file=${encodeURIComponent(id)}` : "/gallery";

const tile = css({
	display: "grid",
	gap: "0.45rem",
	minWidth: 0,
	color: "muted",
	textDecoration: "none",
	_hover: { color: "accent", "& > span:first-child": { outlineColor: "accent" } },
	"& > span:first-child": {
		display: "block",
		aspectRatio: "4 / 3",
		overflow: "hidden",
		borderRadius: "6px",
		outline: "1px solid {colors.line}",
	},
	"&[data-large] > span:first-child": { aspectRatio: "16 / 10" },
});
const clipped = css({ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });
</script>

<section aria-labelledby={id} class={css({ gridArea: "picture", minWidth: 0 })}>
	<header
		class={css({
			display: "flex",
			alignItems: "center",
			gap: "0 1.25rem",
			marginBlockEnd: "0.25rem",
		})}
	>
		<h2
			{id}
			class={css({
				flex: 1,
				font: "550 1rem / 1.4 {fonts.body}",
				letterSpacing: "normal",
			})}
		>
			Recent work
		</h2>
		<a class={textAction} href="/jobs">All jobs</a>
		<a class={textAction} href="/gallery">Gallery</a>
	</header>
	{#if first && large}
		<a
			class={tile}
			href={pageOf(first)}
			title={first.promptLine}
			aria-label={`Open ${nameOf(first)}, ${first.name}`}
			data-large
		>
			<span>
				<!-- A video keeps the still it made, so another one starts afresh. -->
				{#key first.id}
					<Thumbnail item={large} />
				{/key}
			</span>
			<span
				class={[
					clipped,
					css({ color: "ink", font: "500 1.5rem / 1.3 {fonts.display}", letterSpacing: "-0.02em" }),
				]}
			>
				{nameOf(first)}
			</span>
			<span class={note}
				>{first.promptLine ? `${first.title}, ` : ""}{timeText(first.savedAt)}</span
			>
		</a>
	{/if}
	{#if others.length}
		<ul
			class={css({
				display: "grid",
				gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
				gap: "1rem 0.75rem",
				margin: 0,
				marginBlockStart: "1.25rem",
				padding: 0,
				listStyle: "none",
				"@media (max-width: 760px)": { gridTemplateColumns: "repeat(2, minmax(0, 1fr))" },
			})}
		>
			{#each others as file (file.id)}
				<li>
					<a
						class={tile}
						href={pageOf(file)}
						title={file.promptLine}
						aria-label={`Open ${nameOf(file)}, ${file.name}`}
					>
						<span><Thumbnail item={file} /></span>
						<span class={[clipped, css({ fontSize: "0.8rem" })]}>{nameOf(file)}</span>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</section>
