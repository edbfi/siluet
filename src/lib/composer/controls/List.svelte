<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import { startValue, type Value } from "#lib/core/form/request.ts";
import { addAction, iconAction, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "../composer.svelte.ts";
import FieldRow from "../FieldRow.svelte";
import { mediaEntry, withPath } from "../values.ts";
import DropZone from "./DropZone.svelte";
import FileInput from "./FileInput.svelte";
import type { ControlProps } from "./props.ts";

let { field, path, value, onchange }: ControlProps<"list"> = $props();

const composer = getComposer();
let input = $state<ReturnType<typeof FileInput>>();
const item = $derived(field.control.item);
const entries = $derived((value ?? []) as Value[]);
const room = $derived(field.control.max - entries.length);
const media = $derived(mediaEntry(item));
/** Entries that are not filled in are not sent, so later ones move up. */
const sentAt = (at: number) => entries.slice(0, at).filter((entry) => entry !== undefined).length;

const change = (next: Value[]) => onchange(next.length ? next : undefined);

function move(at: number, by: -1 | 1) {
	const next = [...entries];
	[next[at], next[at + by]] = [next[at + by], next[at]];
	change(next);
}
</script>

<DropZone ontake={input?.take}>
	{#if entries.length}
		<ol class={css({ display: "grid", gap: "0.75rem", margin: 0, padding: 0, listStyle: "none" })}>
			{#each entries as entry, at (at)}
				{const name = $derived(`${item.label} ${at + 1}`)}
				<li
					class={css({
						display: "flex",
						alignItems: "start",
						gap: "0.5rem",
						"&:not(:first-child)": {
							borderBlockStart: "1px solid {colors.line}",
							paddingBlockStart: "0.75rem",
						},
					})}
				>
					<div class={css({ flex: "1 1 auto", minWidth: 0 })}>
						<FieldRow
							field={{ ...item, label: name, required: item.control.kind === "group" }}
							path={[...path, sentAt(at)]}
							value={entry}
							onchange={(next) => change(entries.with(at, next))}
						/>
					</div>
					<div
						class={css({
							display: "flex",
							flex: "none",
							flexDirection: "column",
							"@container (min-width: 34rem)": { flexDirection: "row" },
						})}
					>
						{#each [
							[-1, "back", "earlier"],
							[1, "forward", "later"],
						] as const as [by, icon, way] (by)}
							{#if entries.length > 1}
								<button
									type="button"
									class={[iconAction, css({ "& svg": { rotate: "90deg" } })]}
									aria-label={`Move ${name} ${way}`}
									disabled={!(at + by in entries)}
									onclick={() => move(at, by)}
								>
									<Icon name={icon} />
								</button>
							{/if}
						{/each}
						<button
							type="button"
							class={iconAction}
							aria-label={`Remove ${name}`}
							onclick={() => change(entries.toSpliced(at, 1))}
						>
							<Icon name="remove" />
						</button>
					</div>
				</li>
			{/each}
		</ol>
	{/if}
	<div class={css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" })}>
		{#if media}
			<FileInput
				bind:this={input}
				label={field.label}
				accepts={media.accepts}
				{room}
				onfiles={(files) =>
					change([
						...entries,
						...files.map(({ file, kind }) =>
							withPath(startValue(item), [media.name], composer.attach(file, kind)),
						),
					])}
			/>
		{/if}
		{#if room > 0}
			<button
				type="button"
				class={addAction}
				onclick={() => change([...entries, startValue(item)])}
			>
				<Icon name="add" />
				{media ? "Add empty entry" : `Add ${item.label.toLowerCase()}`}
			</button>
		{:else}
			<p class={note}>This field takes at most {field.control.max}.</p>
		{/if}
	</div>
</DropZone>
