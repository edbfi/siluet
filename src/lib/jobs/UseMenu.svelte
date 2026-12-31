<script lang="ts">
import { useMenu } from "@ark-ui/svelte/menu";
import { untrack } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import type { MediaItem } from "#lib/core/media.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { note, toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { fileUse, usesOf } from "./use-file.svelte.ts";

/** The same actions as `UseFile`, for a toolbar without room for each. */
let {
	item,
	onhold,
	onproblem,
}: {
	item: MediaItem;
	/** The toolbar has to stay with this file, also when a newer one arrives. */
	onhold: () => void;
	onproblem: (text: string) => void;
} = $props();
const id = $props.id();
const use = fileUse((text) => onproblem(text));
const uses = $derived(usesOf(item));
const only = $derived(uses.length === 1 ? uses[0] : undefined);

const menu = useMenu(() => ({
	id,
	"aria-label": "Use as input",
	onOpenChange: ({ open }) => open && onhold(),
	onSelect: ({ value }) => void use.start(item, value as OutputKind),
	positioning: { placement: "bottom-end", gutter: 6, overflowPadding: 12 },
}));
const file = $derived(item.id);
// Another file on screen ends what was asked for the last one.
$effect(() => {
	void file;
	return () => {
		use.cancel();
		untrack(() => menu().api.open && menu().api.setOpen(false));
	};
});
</script>

{#if only}
	<button
		type="button"
		class={toolAction}
		title={only.title}
		aria-disabled={use.busy}
		onclick={() => {
			onhold();
			void use.start(item, only.output);
		}}
	>
		<Icon name={only.output} />
		{only.name}
	</button>
{:else if uses.length}
	<button
		{...menu().api.getTriggerProps()}
		type="button"
		class={toolAction}
		title="Add this result to a draft"
		aria-disabled={use.busy}
	>
		<span>
			Use<span class={css({ "@media (max-width: 600px)": { srOnly: true } })}>{" as input"}</span>
		</span>
		<Icon name="open" />
	</button>
	{#if menu().api.open}
		<div {...menu().api.getPositionerProps()}>
			<div
				{...menu().api.getContentProps()}
				class={css({
					zIndex: 5,
					width: "min(21.5rem, 100vw - 2rem)",
					padding: "0.35rem",
					border: "1px solid {colors.border}",
					borderRadius: "10px",
					background: "surface",
					color: "ink",
					boxShadow: "0 12px 32px rgb(0 0 0 / 24%)",
					_focusVisible: { outline: "none" },
				})}
			>
				{#each uses as { output, name, title } (output)}
					<div
						{...menu().api.getItemProps({ value: output })}
						class={css({
							display: "grid",
							gridTemplateColumns: "auto minmax(0, 1fr)",
							alignItems: "center",
							gap: "0 0.75rem",
							minHeight: "44px",
							padding: "0.5rem 0.75rem",
							borderRadius: "6px",
							fontSize: "0.9rem",
							fontWeight: 600,
							cursor: "pointer",
							"&[data-highlighted]": { background: "accentSurface" },
						})}
					>
						<Icon name={output} />
						<span>{name}</span>
						<span class={[note, css({ gridColumn: 2, fontWeight: 450 })]}>{title}</span>
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/if}
