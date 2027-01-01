<script lang="ts" generics="Item">
import type { Snippet } from "svelte";
import { stateText } from "#lib/activity/activity.ts";
import Icon from "#lib/components/Icon.svelte";
import Select from "#lib/components/Select.svelte";
import { jobStates } from "#lib/core/job.ts";
import { control, label, note, textAction, toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import type { Library } from "./library.svelte.ts";

let {
	list,
	providers,
	children,
}: {
	list: Library<Item>;
	providers: { id: string; name: string }[];
	children?: Snippet;
} = $props();
const id = $props.id();
const gallery = $derived(list.view === "gallery");
const draft = $derived(list.draft);
const field = css({ display: "grid", gap: "0.3rem", minWidth: 0 });
const line = css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem 1rem" });
</script>

<header class={[line, css({ justifyContent: "space-between" })]}>
	<h1>{gallery ? "Gallery" : "Jobs"}</h1>
	<div
		class={css({
			display: "flex",
			alignItems: "center",
			gap: "0.5rem clamp(0.5rem, 2vw, 1rem)",
			flexWrap: "wrap",
			"@media (max-width: 540px)": { "&:has(input)": { width: "100%" } },
		})}
	>
		<button
			type="button"
			class={[
				toolAction,
				css({
					minHeight: "44px",
					"&[aria-expanded=true]": { color: "accent", background: "accentSurface" },
				}),
			]}
			aria-expanded={list.expanded}
			aria-controls={list.expanded ? id : undefined}
			onclick={list.toggle}
		>
			<Icon name="filter" /> Filters{list.count ? ` (${list.count})` : ""}
		</button>
		{@render children?.()}
	</div>
</header>
{#if list.expanded}
	<form
		{id}
		aria-label={gallery ? "Filter Gallery" : "Filter jobs"}
		autocomplete="off"
		onsubmit={(event) => {
			event.preventDefault();
			void list.search();
		}}
		class={css({ display: "grid", gap: "0.85rem", marginBlockStart: "1rem" })}
	>
		<div
			class={css({
				display: "grid",
				gridTemplateColumns: "repeat(auto-fit,minmax(min(10rem,100%),1fr))",
				gap: "0.75rem",
				// Keep the two dates together when the fields need a second row.
				"@media (min-width: 541px) and (max-width: 1090px)": {
					gridTemplateColumns: "repeat(3,minmax(0,1fr))",
					"& > :first-child:nth-last-child(odd)": { gridColumn: "span 2" },
				},
				"@media (max-width: 540px)": {
					gridTemplateColumns: "repeat(2,minmax(0,1fr))",
					"& > :first-child:nth-last-child(odd)": { gridColumn: "1/-1" },
				},
				"@media (max-width: 350px)": { gridTemplateColumns: "minmax(0,1fr)" },
			})}
		>
			<label class={field}>
				<span class={label}>Model</span>
				<input
					class={control}
					type="text"
					placeholder="Name or ID"
					maxlength="512"
					spellcheck="false"
					bind:value={draft.model}
				>
			</label>
			<label for={`${id}-provider`} class={field}>
				<span class={label}>Provider</span>
				<Select
					id={`${id}-provider`}
					value={draft.provider ?? ""}
					onchange={({ currentTarget }) => (draft.provider = currentTarget.value)}
				>
					<option value="">All providers</option>
					{#each providers as provider (provider.id)}
						<option value={provider.id}>{provider.name}</option>
					{/each}
				</Select>
			</label>
			<label for={`${id}-kind`} class={field}>
				<span class={label}>Media type</span>
				<Select
					id={`${id}-kind`}
					value={draft.kind ?? ""}
					onchange={({ currentTarget }) => (draft.kind = currentTarget.value as typeof draft.kind)}
				>
					<option value="">All types</option>
					<option value="image">Images</option>
					<option value="video">Videos</option>
					{#if gallery}
						<option value="other">Other files</option>
					{/if}
				</Select>
			</label>
			{#if !gallery}
				<label for={`${id}-state`} class={field}>
					<span class={label}>Status</span>
					<Select
						id={`${id}-state`}
						value={draft.state ?? ""}
						onchange={({ currentTarget }) =>
							(draft.state = jobStates.find((state) => state === currentTarget.value))}
					>
						<option value="">All statuses</option>
						{#each jobStates as state (state)}
							<option value={state}>
								{stateText({ state })}
							</option>
						{/each}
					</Select>
				</label>
			{/if}
			<label class={field}>
				<span class={label}>From</span>
				<input class={control} type="date" max={draft.to || "9999-12-31"} bind:value={draft.from}>
			</label>
			<label class={field}>
				<span class={label}>To</span>
				<input
					class={control}
					type="date"
					min={draft.from || undefined}
					max="9999-12-31"
					bind:value={draft.to}
				>
			</label>
		</div>
		<div class={css({ display: "flex", flexWrap: "wrap", alignItems: "end", gap: "0.5rem 1rem" })}>
			<label class={[field, css({ flex: "1 1 19rem", maxWidth: "36rem" })]}>
				<span class={label}>Search saved prompts</span>
				<input
					class={control}
					type="text"
					placeholder="Words or phrase"
					maxlength="512"
					spellcheck="false"
					autocapitalize="off"
					autocomplete="off"
					bind:value={draft.prompt}
				>
			</label>
			<button
				class={[
					studioButton(),
					css({ display: "inline-flex", alignItems: "center", gap: "0.45rem", minHeight: "44px" }),
				]}
				type="submit"
			>
				<Icon name="search" /> Search
			</button>
			<button class={textAction} type="button" onclick={() => list.search(true)}>
				Clear filters
			</button>
		</div>
	</form>
{/if}
{#if !list.bottom && (list.busy || list.progress || list.problem)}
	<div class={[line, css({ marginBlockStart: "0.75rem" })]}>
		{#if list.problem}
			<p role="alert" class={css({ color: "danger" })}>{list.problem}</p>
		{/if}
		{#if list.busy || list.progress}
			<p role="status" class={note}>{list.progress || "Loading…"}</p>
			{#if list.busy}
				<button type="button" class={textAction} onclick={list.cancel}>Cancel search</button>
			{/if}
		{/if}
	</div>
{/if}
{#if list.previous}
	<button
		class={textAction}
		type="button"
		disabled={list.busy}
		onclick={() => list.move({ before: list.previous })}
	>
		<Icon name="back" /> {gallery ? "Newer files" : "Newer jobs"}
	</button>
{/if}
{#if list.count && !list.items.length && !list.busy}
	<p class={css({ marginBlockStart: "1rem", color: "muted" })}>
		No {gallery ? "files" : "jobs"} match. Try fewer filters.
	</p>
{/if}
