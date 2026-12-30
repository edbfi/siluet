<script lang="ts">
import { createListCollection, useCombobox } from "@ark-ui/svelte/combobox";
import { tick } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import type { Provider } from "#lib/core/contract.ts";
import { type ModelKey, type ModelSpec, modelKey } from "#lib/core/model.ts";
import { namesOf, operationName } from "#lib/core/model-names.ts";
import { controlBase, label, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { groupModels } from "./models.ts";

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

const used = $derived.by(() => {
	const available = new Map(models.map((spec) => [modelKey(spec), spec]));
	return [...new Set(recent.map(modelKey))].flatMap((key) => available.get(key) ?? []).slice(0, 5);
});

const collection = $derived(
	createListCollection({
		items: groups.flatMap(({ groups }) => groups.flatMap(({ specs }) => specs)),
		itemToValue: modelKey,
		itemToString: nameOf,
	}),
);
const picker = useCombobox(() => ({
	id,
	collection,
	value: selected ? [modelKey(selected)] : [],
	inputBehavior: "autohighlight" as const,
	openOnClick: true,
	placeholder: "Search models",
	positioning: { sameWidth: true, gutter: 4 },
	onInputValueChange: ({ inputValue, reason }) => {
		query = reason === "input-change" ? inputValue : "";
	},
	onOpenChange: async ({ open }) => {
		if (open) return;
		query = "";
		// An abandoned search gives way to the name of the model in use.
		await tick();
		picker().setInputValue(selected ? nameOf(selected) : "");
	},
	onValueChange: ({ items: [spec] }) => {
		if (spec && (!selected || modelKey(spec) !== modelKey(selected))) onchoose(spec);
	},
}));

const option = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "0.75rem",
	minHeight: "44px",
	padding: "0.4rem 0.75rem",
	borderRadius: "6px",
	fontSize: "0.9rem",
	cursor: "pointer",
	"&[data-highlighted]": { background: "accentSurface" },
	"&[data-state=checked]": { color: "accent", fontWeight: 650 },
});
</script>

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
				{#each groups as { provider, groups: families } (provider.id)}
					<div {...picker().getItemGroupProps({ id: provider.id })}>
						<p
							{...picker().getItemGroupLabelProps({ htmlFor: provider.id })}
							class={[note, css({ padding: "0.5rem 0.75rem 0.25rem", fontWeight: 650 })]}
						>
							{provider.name}
						</p>
						{#each families as family (family.key)}
							{const several = $derived(names.get(modelKey(family.specs[0] as ModelSpec))?.several)}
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
								</p>
							{/if}
							{#each family.specs as spec (modelKey(spec))}
								<!-- biome-ignore lint/a11y/useFocusableInteractive: focus stays in the search field. -->
								<div
									{...picker().getItemProps({ item: spec })}
									class={[option, several && css({ marginInlineStart: "0.85rem" })]}
									role="option"
									aria-label={nameOf(spec)}
								>
									<span>{several ? operationName(spec.operation) : spec.title}</span>
									{#if spec.possiblyWithdrawn}
										<span class={note}>May be withdrawn</span>
									{/if}
								</div>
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
{#if !selected && !missing && !used.length}
	<p class={note}>Choose a model to see its options.</p>
{:else if !selected && used.length}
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
						>{providers.find((provider) => provider.id === spec.provider)
							?.name}{spec.possiblyWithdrawn ? " · May be withdrawn" : ""}</span
					></span
				><Icon name="forward" />
			</button>
		{/each}
	</div>
{/if}
