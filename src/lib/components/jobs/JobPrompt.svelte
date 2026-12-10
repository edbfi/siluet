<script lang="ts">
import type { PromptStoreState } from "#lib/shared/prompts/privacy.ts";
import { css } from "#styled-system/css";

type View = {
	revision: number | null;
	state: PromptStoreState;
	previews: Record<string, string | null>;
};
let {
	id,
	view,
}: {
	id: string;
	view: View;
} = $props();
let preview = $derived(Object.hasOwn(view.previews, id) ? view.previews[id] : undefined);
let status = $state(0);
let text = $state<string | null>(null);
let generation = 0;
$effect.pre(() => {
	void view;
	status = 0;
});
$effect.pre(() => {
	if (preview == null) text = null;
});

async function toggle(event: Event & { currentTarget: HTMLDetailsElement }) {
	const details = event.currentTarget;
	const opened = ++generation;
	text = null;
	if (!details.open || view.revision === null || preview == null) return;
	const revision = view.revision;
	const current = () =>
		opened === generation &&
		details.open &&
		details.isConnected &&
		view.revision === revision &&
		preview != null;
	try {
		const response = await fetch(`/jobs/${encodeURIComponent(id)}/prompt`, {
			cache: "no-store",
		});
		if (!current()) return;
		if (!response.ok) {
			status = response.status === 404 ? 404 : 503;
			return;
		}
		const value = await response.json();
		if (!current()) return;
		if (value.revision === revision && typeof value.prompt === "string") text = value.prompt;
		else details.open = false;
	} catch {
		if (current()) status = 503;
	}
}
</script>

{#if preview !== null}
	<div class={css({ fontSize: "0.875rem", minWidth: 0 })}>
		{#if view.state === "unavailable" || status === 503}
			<p>
				Saved prompts are unavailable.
				<a class={css({ color: "accent", textDecoration: "underline" })} href="/settings/privacy"
					>Settings › Privacy</a
				>
			</p>
		{:else if preview === undefined || status === 404}
			<p>Prompt not saved.</p>
		{:else}
			<p class={css({ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" })}>
				<strong>Prompt</strong> {preview}
			</p>
			<details ontoggle={toggle}>
				<summary class={css({ width: "fit-content", cursor: "pointer", color: "accent" })}>
					Show full prompt
				</summary>
				{#if text !== null}
					<p class={css({ whiteSpace: "pre-wrap", overflowWrap: "anywhere" })}>{text}</p>
				{/if}
			</details>
		{/if}
	</div>
{/if}
