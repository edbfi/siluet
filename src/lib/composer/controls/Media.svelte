<script lang="ts">
import { tick } from "svelte";
import type { MediaKind } from "#lib/core/form/media.ts";
import type { Value } from "#lib/core/form/request.ts";
import { control as controlStyle, note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "../composer.svelte.ts";
import DropZone from "./DropZone.svelte";
import FileInput from "./FileInput.svelte";
import MediaTile from "./MediaTile.svelte";
import type { ControlProps } from "./props.ts";

let { id, field, value, onchange }: ControlProps<"media"> = $props();

const composer = getComposer();
const { many, max, accepts } = $derived(field.control);
const entries = $derived((many ? (value ?? []) : value === undefined ? [] : [value]) as string[]);
/** A slot for a single file replaces it. A longer list only grows until it is full. */
const replaces = $derived(max === 1 && entries.length > 0);
const room = $derived(max === 1 ? 1 : max - entries.length);

let input = $state<ReturnType<typeof FileInput>>();
let linkInput = $state<HTMLInputElement>();
let linkOpen = $state(false);
let link = $state("");

const toValue = (next: string[]): Value => (next.length === 0 ? undefined : many ? next : next[0]);

function add(added: string[]) {
	onchange(toValue(replaces ? added : [...entries, ...added]));
}

const addFiles = (files: { file: File; kind: MediaKind }[]) =>
	add(files.map(({ file, kind }) => composer.attach(file, kind)));

function addLink() {
	const address = link.trim();
	if (!address) return linkInput?.focus();
	add([address]);
	link = "";
	linkOpen = false;
}

function move(at: number, by: -1 | 1) {
	const next = [...entries];
	const [moved] = next.splice(at, 1);
	if (moved !== undefined) next.splice(at + by, 0, moved);
	onchange(toValue(next));
}
</script>

<DropZone ontake={input?.take}>
	{#if entries.length}
		<ol
			class={css({
				display: "grid",
				gridTemplateColumns: "minmax(0, 1fr)",
				gap: "0.6rem",
				margin: 0,
				padding: 0,
				listStyle: "none",
			})}
		>
			{#each entries as address, at (`${at} ${address}`)}
				<li class={css({ minWidth: 0 })}>
					<MediaTile
						{address}
						{accepts}
						position={max > 1 && many ? at + 1 : undefined}
						label={field.label}
						onback={at > 0 ? () => move(at, -1) : undefined}
						onforward={at < entries.length - 1 ? () => move(at, 1) : undefined}
						onremove={() => onchange(toValue(entries.toSpliced(at, 1)))}
					/>
				</li>
			{/each}
		</ol>
	{/if}
	<div class={css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0 0.85rem" })}>
		<FileInput
			bind:this={input}
			label={field.label}
			{accepts}
			{replaces}
			{room}
			onfiles={addFiles}
		/>
		{#if room > 0}
			<button
				type="button"
				class={textAction}
				aria-expanded={linkOpen}
				aria-label={`Use a link for ${field.label}`}
				onclick={async () => {
					linkOpen = !linkOpen;
					await tick();
					linkInput?.focus();
				}}
			>
				Use a link
			</button>
		{/if}
	</div>
	{#if accepts.some((kind) => kind !== "image")}
		<p class={note}>
			Video and audio files are sent as they are, with any location or device details inside them.
		</p>
	{/if}
	{#if linkOpen && room > 0}
		<div class={css({ display: "flex", width: "100%", gap: "0.5rem" })}>
			<input
				bind:this={linkInput}
				bind:value={link}
				class={controlStyle}
				id={`${id}-link`}
				type="text"
				inputmode="url"
				autocomplete="off"
				spellcheck="false"
				placeholder="https://"
				aria-label={`Link for ${field.label}`}
				onkeydown={(event) => {
					if (event.key !== "Enter" || event.ctrlKey || event.metaKey) return;
					event.preventDefault();
					addLink();
				}}
			>
			<button type="button" class={css({ minHeight: "44px" })} onclick={addLink}>Add</button>
		</div>
	{/if}
</DropZone>
