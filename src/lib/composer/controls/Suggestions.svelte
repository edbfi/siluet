<script lang="ts" generics="Item extends string | number">
import type { Snippet } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import { css } from "#styled-system/css";

let {
	label,
	items,
	onpick,
	children,
}: { label: string; items: Item[]; onpick: (item: Item) => void; children: Snippet } = $props();
</script>

{#if items.length}
	<div
		class={css({
			position: "relative",
			display: "grid",
			"& > input": { paddingInlineEnd: "2.9rem" },
		})}
	>
		{@render children()}
		<span
			class={css({
				position: "absolute",
				insetBlock: "1px",
				insetInlineEnd: "1px",
				display: "grid",
				placeItems: "center",
				width: "44px",
				borderRadius: "6px",
				color: "muted",
				_hover: { color: "ink", background: "canvas" },
				_focusWithin: { outline: "3px solid {colors.accent}", outlineOffset: "-3px" },
			})}
		>
			<Icon name="open" />
			<select
				class={css({
					position: "absolute",
					inset: 0,
					width: "100%",
					height: "100%",
					padding: 0,
					opacity: 0,
				})}
				aria-label={`Suggested values for ${label}`}
				value=""
				onchange={({ currentTarget }) => {
					const item = items[Number(currentTarget.value)];
					currentTarget.value = "";
					if (item !== undefined) onpick(item);
				}}
			>
				<option value="" disabled>Suggested values</option>
				{#each items as item, at (item)}
					<option value={String(at)}>{item}</option>
				{/each}
			</select>
		</span>
	</div>
{:else}
	{@render children()}
{/if}
