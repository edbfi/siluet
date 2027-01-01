<script lang="ts">
import { createListCollection, useCombobox } from "@ark-ui/svelte/combobox";
import Icon from "#lib/components/Icon.svelte";
import type { Provider } from "#lib/core/contract.ts";
import { type MediaKind, mediaKinds } from "#lib/core/form/media.ts";
import { type ModelKey, type ModelSpec, modelKey } from "#lib/core/model.ts";
import { namesOf, operationName } from "#lib/core/model-names.ts";
import { controlBase, label, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import {
	type Capability,
	capabilitiesOf,
	inputSummary,
	priorities,
	roles,
} from "./capabilities.ts";
import ModelFilters from "./ModelFilters.svelte";
import { groupModels } from "./models.ts";

let {
	models,
	providers,
	selected,
	attached,
	recent = [],
	missing,
	onchoose,
}: {
	models: ModelSpec[];
	providers: Provider[];
	selected?: ModelSpec;
	attached: MediaKind[];
	recent?: ModelKey[];
	missing: boolean;
	onchoose: (spec: ModelSpec) => void;
} = $props();

const id = $props.id();
const catalog = $derived(capabilitiesOf(models, providers));
const all = $derived([...catalog.values()]);
const inputs = $derived(
	mediaKinds.filter((kind) => all.some((spec) => spec.inputs.includes(kind))),
);
const availableRoles = $derived(
	roles.filter((role) => all.some((spec) => spec.roles.includes(role))),
);
let filters = $state<Capability[]>([]);
let filtersOpen = $state(false);
const matching = $derived(priorities(catalog, filters, attached));
/** Only typed text searches. Opening the list shows every model that passes the filters. */
let query = $state<string>();
const groups = $derived(groupModels(models, providers, query, matching));
const names = $derived(namesOf(models));
const nameOf = (spec: ModelSpec) => names.get(modelKey(spec))?.full ?? spec.title;

const providerOf = (spec: ModelSpec) => providers.find(({ id }) => id === spec.provider);

/** What `recent` was when the list opened, so neither its rows nor the typed text change by themselves. */
let openedWith = $state.raw<ModelKey[]>();
const used = $derived.by(() => {
	const available = new Map(models.map((spec) => [modelKey(spec), spec]));
	const first = Math.min(...matching.values());
	return [...new Set((openedWith ?? recent).map(modelKey))]
		.filter((key) => matching.get(key) === first)
		.flatMap((key) => available.get(key) ?? [])
		.slice(0, 5);
});

/** A recently used model is in the list twice, so each of its places needs a value of its own. */
type Item = { spec: ModelSpec; isRecent?: true };
/** It becomes part of an element's ID, which cannot hold a space. */
const itemKey = ({ spec, isRecent }: Item) =>
	`${isRecent ? "recent:" : ""}${encodeURIComponent(modelKey(spec))}`;
const shownRecent = $derived<Item[]>(
	query?.trim() ? [] : used.map((spec) => ({ spec, isRecent: true })),
);
const collection = $derived(
	createListCollection<Item>({
		items: [
			...shownRecent,
			...groups.flatMap(({ groups }) =>
				groups.flatMap(({ specs }) => specs.map((spec) => ({ spec }))),
			),
		],
		itemToValue: itemKey,
		itemToString: ({ spec }) => nameOf(spec),
	}),
);
const isSelected = (spec: ModelSpec) => !!selected && modelKey(spec) === modelKey(selected);
/** Of a model that is in the list twice, only the place at the top is marked. */
const marked = $derived(collection.items.find(({ spec }) => isSelected(spec)));
function choose(spec: ModelSpec) {
	filtersOpen = false;
	onchoose(spec);
}
const picker = useCombobox(() => ({
	id,
	collection,
	value: marked ? [itemKey(marked)] : [],
	// A filter can hide the chosen model without changing the draft or replacing a typed search.
	inputValue: query ?? (selected ? nameOf(selected) : ""),
	selectionBehavior: "preserve" as const,
	inputBehavior: "autohighlight" as const,
	openOnClick: true,
	placeholder: "Search models",
	positioning: { sameWidth: true, gutter: 4 },
	onInputValueChange: ({ inputValue, reason }) => {
		if (reason === "input-change") query = inputValue;
	},
	onInteractOutside: (event) => {
		const target = event.detail.target;
		if (query && target instanceof Element && target.closest("[data-model-filters]"))
			event.preventDefault();
	},
	onOpenChange: ({ open }) => {
		openedWith = open ? recent : undefined;
		if (!open) query = undefined;
	},
	onValueChange: ({ items: [item] }) => {
		if (item && !isSelected(item.spec)) choose(item.spec);
	},
}));

const joined = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");
/** Left out where the name of the model or the provider already says it. */
const makerOf = (spec: ModelSpec) =>
	spec.maker !== names.get(modelKey(spec))?.family &&
	spec.maker !== providerOf(spec)?.name &&
	spec.maker;
const withdrawn = (spec: ModelSpec) => spec.possiblyWithdrawn && "May be withdrawn";

const option = css({
	display: "grid",
	alignContent: "center",
	minHeight: "44px",
	padding: "0.4rem 0.75rem",
	borderRadius: "6px",
	fontSize: "0.9rem",
	lineHeight: 1.4,
	cursor: "pointer",
	// The heading of the provider stays above the list while it scrolls.
	scrollMarginBlockStart: "2.25rem",
	"&[data-highlighted]": { background: "accentSurface" },
	"&[aria-selected=true]": { color: "accent", fontWeight: 650 },
});
const heading = css({
	position: "sticky",
	insetBlockStart: "-0.35rem",
	zIndex: 1,
	display: "flex",
	justifyContent: "space-between",
	gap: "0.75rem",
	padding: "0.5rem 0.75rem 0.25rem",
	background: "surface",
	fontWeight: 650,
});
const detail = css({ fontWeight: 400 });
const inLine = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "0.5rem",
	"& svg": { width: "1.05rem", height: "1.05rem" },
});
</script>

{#snippet icons(spec: ModelSpec)}
	{const info = $derived(catalog.get(modelKey(spec)))}
	{#if info?.inputs.length}
		<span
			class={css({ display: "inline-flex", gap: "0.3rem", color: "muted" })}
			role="img"
			aria-label={inputSummary(info)}
			title={inputSummary(info)}
		>
			{#each info.inputs as kind (kind)}
				<Icon name={kind} />
			{/each}
		</span>
	{/if}
{/snippet}

{#snippet row(item: Item, name: string, about: string, isInset = false)}
	{const info = $derived(catalog.get(modelKey(item.spec)))}
	{const details = $derived(joined(about, info?.roles.filter((role) => role !== name).join(", ")))}
	<!-- biome-ignore lint/a11y/useFocusableInteractive: focus stays in the search field. -->
	<div
		{...picker().getItemProps({ item })}
		class={[option, isInset && css({ marginInlineStart: "0.85rem" })]}
		role="option"
		aria-selected={!!marked && itemKey(marked) === itemKey(item)}
		aria-label={joined(
			nameOf(item.spec),
			isInset && makerOf(item.spec),
			details,
			info && inputSummary(info),
		)}
	>
		<span class={inLine}><span>{name}</span>{@render icons(item.spec)}</span>
		{#if details}
			<span class={[note, detail]}>{details}</span>
		{/if}
	</div>
{/snippet}

<div {...picker().getRootProps()} class={css({ display: "grid", gap: "0.35rem", minWidth: 0 })}>
	<div class={inLine}>
		<label {...picker().getLabelProps()} for={picker().getInputProps().id} class={label}
			>Model</label
		>
		{#if inputs.length || availableRoles.length || filters.length}
			<button
				type="button"
				data-model-filters
				class={css({
					display: "inline-flex",
					alignItems: "center",
					gap: "0.35rem",
					minHeight: "44px",
					marginBlockStart: "-0.65rem",
					padding: 0,
					border: 0,
					fontSize: "0.85rem",
					background: "transparent",
					color: "muted",
					_hover: { color: "accent" },
					"&[aria-expanded=true], &[data-active]": { color: "accent" },
				})}
				aria-expanded={filtersOpen}
				data-active={filters.length || undefined}
				onclick={() => (filtersOpen = !filtersOpen)}
			>
				<Icon name="filter" /> Filters{filters.length ? ` (${filters.length})` : ""}
			</button>
		{/if}
	</div>
	{#if filtersOpen}
		<ModelFilters
			{inputs}
			roles={availableRoles}
			bind:filters
			count={collection.items.length - shownRecent.length}
		/>
	{/if}
	<div
		{...picker().getControlProps()}
		class={css({ position: "relative", display: "grid", minWidth: 0 })}
	>
		<span
			class={css({
				position: "absolute",
				insetInlineStart: "0.8rem",
				insetBlock: 0,
				display: "grid",
				placeItems: "center",
				pointerEvents: "none",
				color: "muted",
			})}
			><Icon name="search" /></span
		>
		<input
			{...picker().getInputProps()}
			class={css(controlBase, {
				paddingInlineStart: "2.55rem",
				paddingInlineEnd: "2.9rem",
				textOverflow: "ellipsis",
				fontWeight: 550,
			})}
			onfocus={({ currentTarget }) => currentTarget.select()}
		>
		<button
			{...picker().getTriggerProps()}
			type="button"
			class={css({
				position: "absolute",
				insetBlock: "1px",
				insetInlineEnd: "1px",
				display: "grid",
				placeItems: "center",
				width: "44px",
				padding: 0,
				border: 0,
				background: "transparent",
				color: "muted",
			})}
			aria-label="Show models"
		>
			<Icon name="open" />
		</button>
	</div>
	<div {...picker().getPositionerProps()}>
		{#if picker().open}
			<div
				{...picker().getContentProps()}
				class={css({
					zIndex: 5,
					maxHeight: "min(26rem, 60vh)",
					overflowY: "auto",
					overscrollBehavior: "contain",
					overflowWrap: "anywhere",
					padding: "0.35rem",
					border: "1px solid {colors.border}",
					borderRadius: "10px",
					background: "surface",
					boxShadow: "0 12px 32px rgb(0 0 0 / 24%)",
				})}
			>
				{#if shownRecent.length}
					<div {...picker().getItemGroupProps({ id: "recent" })}>
						<p {...picker().getItemGroupLabelProps({ htmlFor: "recent" })} class={[note, heading]}>
							Recently used
						</p>
						{#each shownRecent as item (itemKey(item))}
							{const { spec } = $derived(item)}
							{@render row(
								item,
								nameOf(spec),
								joined(providerOf(spec)?.name, makerOf(spec), withdrawn(spec)),
							)}
						{/each}
					</div>
				{/if}
				{#each groups as { key, provider, groups: families } (key)}
					<div {...picker().getItemGroupProps({ id: key })}>
						<p {...picker().getItemGroupLabelProps({ htmlFor: key })} class={[note, heading]}>
							{provider.name}
							{#if !provider.connected}
								<span class={detail}>Key needed</span>
							{/if}
						</p>
						{#each families as family (family.key)}
							{const [first] = $derived(family.specs)}
							{const several = $derived(!!first && !!names.get(modelKey(first))?.several)}
							{#if several}
								<p
									class={css({
										padding: "0.5rem 0.75rem 0.15rem",
										fontSize: "0.9rem",
										fontWeight: 600,
									})}
									aria-hidden="true"
								>
									{family.title}
									{#if first && makerOf(first)}
										<span class={[note, detail]}>{makerOf(first)}</span>
									{/if}
								</p>
							{/if}
							{#each family.specs as spec (modelKey(spec))}
								{@render row(
									{ spec },
									several ? operationName(spec.operation) : spec.title,
									joined(!several && makerOf(spec), withdrawn(spec)),
									several,
								)}
							{/each}
						{/each}
					</div>
				{:else}
					<p class={[note, css({ padding: "0.75rem" })]}>
						{query?.trim() ? `No model matches “${query}”.` : "No model matches."}
						{filters.length ? "Try clearing the filters." : ""}
					</p>
				{/each}
			</div>
		{/if}
	</div>
</div>
{#if selected}
	<div class={[note, inLine]}>
		<span>{joined(providerOf(selected)?.name, makerOf(selected), withdrawn(selected))}</span>
		{@render icons(selected)}
	</div>
{:else if !missing && !used.length}
	<p class={note}>Choose a model to see its options.</p>
{:else if used.length}
	<div class={css({ marginBlockStart: "1.25rem" })}>
		<h2 class={css({ fontSize: "1.35rem", marginBlockEnd: "0.55rem" })}>Recently used</h2>
		{#each used as spec (modelKey(spec))}
			<button
				type="button"
				class={css({
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "0.5rem",
					width: "100%",
					padding: "0.85rem 0",
					border: 0,
					borderTop: "1px solid {colors.line}",
					borderRadius: 0,
					background: "transparent",
					color: "ink",
					textAlign: "start",
					fontWeight: 550,
					overflowWrap: "anywhere",
					"& svg": { color: "muted" },
					_hover: { color: "accent" },
				})}
				onclick={() => choose(spec)}
			>
				<span
					>{nameOf(spec)}<span class={[note, css({ display: "block", fontWeight: 450 })]}
						>{joined(providerOf(spec)?.name, makerOf(spec), withdrawn(spec))}</span
					></span
				><span class={inLine}>{@render icons(spec)}<Icon name="forward" /></span>
			</button>
		{/each}
	</div>
{/if}
