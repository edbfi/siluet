<script lang="ts">
import { createListCollection, useCombobox } from "@ark-ui/svelte/combobox";
import { tick } from "svelte";
import { type ModelSpec, modelKey } from "#lib/core/model.ts";
import { css } from "#styled-system/css";
import Icon from "./Icon.svelte";
import { groupModels, operationName, type Provider } from "./models.ts";
import { controlBase, label, note } from "./styles.ts";

let {
	models,
	providers,
	selected,
	onchoose,
}: {
	models: ModelSpec[];
	providers: Provider[];
	selected?: ModelSpec;
	onchoose: (spec: ModelSpec) => void;
} = $props();

const id = $props.id();
/** Only typed text searches. Opening the list shows every model. */
let query = $state("");
const groups = $derived(groupModels(models, providers, query));
/** How many operations each model has, whatever the search leaves. */
const operationCount = $derived.by(() => {
	const counts = new Map<string, number>();
	for (const spec of models) counts.set(familyKey(spec), (counts.get(familyKey(spec)) ?? 0) + 1);
	return counts;
});
const familyKey = (spec: ModelSpec) => modelKey({ ...spec, operation: "" });
const hasOperations = (spec: ModelSpec) => (operationCount.get(familyKey(spec)) ?? 0) > 1;
const nameOf = (spec: ModelSpec) =>
	hasOperations(spec) ? `${spec.title} · ${operationName(spec.operation)}` : spec.title;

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
	<div {...picker().getControlProps()} class={css({ position: "relative", display: "grid" })}>
		<input
			{...picker().getInputProps()}
			class={css(controlBase, { paddingInlineEnd: "2.9rem", fontWeight: 600 })}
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
					padding: "0.35rem",
					border: "1px solid {colors.border}",
					borderRadius: "10px",
					background: "surface",
					boxShadow: "0 12px 32px rgb(10 20 40 / 22%)",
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
							{@const several = hasOperations(family.specs[0] as ModelSpec)}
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
