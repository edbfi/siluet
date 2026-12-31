<script lang="ts">
import { createListCollection, useCombobox } from "@ark-ui/svelte/combobox";
import { tick } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import type { Provider } from "#lib/core/contract.ts";
import { type ModelKey, type ModelSpec, modelKey } from "#lib/core/model.ts";
import { namesOf, operationName } from "#lib/core/model-names.ts";
import { controlBase, label, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { groupModels, takenFiles } from "./models.ts";

let {
	models,
	providers,
	selected,
	recent = [],
	missing,
	onchoose,
}: {
	models: ModelSpec[];
	providers: Provider[];
	selected?: ModelSpec;
	recent?: ModelKey[];
	missing: boolean;
	onchoose: (spec: ModelSpec) => void;
} = $props();

const id = $props.id();
/** Only typed text searches. Opening the list shows every model. */
let query = $state("");
const groups = $derived(groupModels(models, providers, query));
const names = $derived(namesOf(models));
const nameOf = (spec: ModelSpec) => names.get(modelKey(spec))?.full ?? spec.title;

const providerOf = (spec: ModelSpec) => providers.find(({ id }) => id === spec.provider);
const taken = $derived(takenFiles(models, providers));

/** What `recent` was when the list opened, so neither its rows nor the typed text change by themselves. */
let openedWith = $state.raw<ModelKey[]>();
const used = $derived.by(() => {
	const available = new Map(models.map((spec) => [modelKey(spec), spec]));
	return [...new Set((openedWith ?? recent).map(modelKey))]
		.flatMap((key) => available.get(key) ?? [])
		.slice(0, 5);
});

/** A recently used model is in the list twice, so each of its places needs a value of its own. */
type Item = { spec: ModelSpec; isRecent?: true };
/** It becomes part of an element's ID, which cannot hold a space. */
const itemKey = ({ spec, isRecent }: Item) =>
	`${isRecent ? "recent:" : ""}${encodeURIComponent(modelKey(spec))}`;
const shownRecent = $derived<Item[]>(
	query.trim() ? [] : used.map((spec) => ({ spec, isRecent: true })),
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
const isRecentSelected = $derived(used.some(isSelected));
/**
 * The list opens at this place, so a recent model leaves it at the top. It stays the same during a
 * search, since the field drops the typed text when its value changes.
 */
const marked = $derived(
	selected ? [itemKey({ spec: selected, ...(isRecentSelected && { isRecent: true }) })] : [],
);
/** Of a model that is in the list twice, only the place at the top is marked. */
const isMarked = ({ spec, isRecent }: Item) =>
	isSelected(spec) && (isRecent || !isRecentSelected || !shownRecent.length);
const picker = useCombobox(() => ({
	id,
	collection,
	value: marked,
	inputBehavior: "autohighlight" as const,
	openOnClick: true,
	placeholder: "Search models",
	positioning: { sameWidth: true, gutter: 4 },
	onInputValueChange: ({ inputValue, reason }) => {
		query = reason === "input-change" ? inputValue : "";
	},
	onOpenChange: async ({ open }) => {
		openedWith = open ? recent : undefined;
		if (open) return;
		query = "";
		// An abandoned search gives way to the name of the model in use.
		await tick();
		picker().setInputValue(selected ? nameOf(selected) : "");
	},
	onValueChange: ({ items: [item] }) => {
		if (item && !isSelected(item.spec)) onchoose(item.spec);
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
</script>

{#snippet row(item: Item, name: string, about: string, isInset = false)}
	<!-- biome-ignore lint/a11y/useFocusableInteractive: focus stays in the search field. -->
	<div
		{...picker().getItemProps({ item })}
		class={[option, isInset && css({ marginInlineStart: "0.85rem" })]}
		role="option"
		aria-selected={isMarked(item)}
		aria-label={joined(nameOf(item.spec), isInset && makerOf(item.spec), about)}
	>
		<span>{name}</span>
		{#if about}
			<span class={[note, detail]}>{about}</span>
		{/if}
	</div>
{/snippet}

<div {...picker().getRootProps()} class={css({ display: "grid", gap: "0.35rem", minWidth: 0 })}>
	<label {...picker().getLabelProps()} for={picker().getInputProps().id} class={label}>Model</label>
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
			><Icon name="model" /></span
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
				{#each groups as { provider, groups: families } (provider.id)}
					<div {...picker().getItemGroupProps({ id: provider.id })}>
						<p
							{...picker().getItemGroupLabelProps({ htmlFor: provider.id })}
							class={[note, heading]}
						>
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
									joined(!several && makerOf(spec), taken.get(modelKey(spec)), withdrawn(spec)),
									several,
								)}
							{/each}
						{/each}
					</div>
				{:else}
					<p class={[note, css({ padding: "0.75rem" })]}>No model matches “{query}”.</p>
				{/each}
			</div>
		{/if}
	</div>
</div>
{#if selected}
	<p class={note}>{joined(providerOf(selected)?.name, makerOf(selected), withdrawn(selected))}</p>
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
				onclick={() => onchoose(spec)}
			>
				<span
					>{nameOf(spec)}<span class={[note, css({ display: "block", fontWeight: 450 })]}
						>{joined(providerOf(spec)?.name, makerOf(spec), withdrawn(spec))}</span
					></span
				><Icon name="forward" />
			</button>
		{/each}
	</div>
{/if}
