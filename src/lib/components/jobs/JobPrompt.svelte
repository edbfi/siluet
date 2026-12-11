<script lang="ts">
import { untrack } from "svelte";
import { promptReadGeneration } from "#lib/shared/prompts/jobs-read.ts";
import { revokePromptReads } from "#lib/shared/prompts/notices.ts";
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
	onmissing,
}: {
	id: string;
	view: View;
	onmissing: (id: string) => void;
} = $props();
let preview = $derived(Object.hasOwn(view.previews, id) ? view.previews[id] : undefined);
let failure = $state<"unavailable" | "retry" | null>(null);
let text = $state<string | null>(null);
let generation = 0;
$effect.pre(() => {
	void view;
	if (untrack(() => failure) !== "retry") failure = null;
});
$effect.pre(() => {
	if (preview == null) text = null;
});

async function toggle(event: Event & { currentTarget: HTMLDetailsElement }) {
	const details = event.currentTarget;
	const opened = ++generation;
	text = null;
	if (failure === "retry") failure = null;
	if (!details.open || view.revision === null || preview == null) return;
	const revision = view.revision;
	const read = promptReadGeneration;
	const current = () =>
		opened === generation &&
		read === promptReadGeneration &&
		details.open &&
		details.isConnected &&
		view.revision === revision &&
		preview != null;
	try {
		const response = await fetch(`/jobs/${encodeURIComponent(id)}/prompt`, {
			cache: "no-store",
		});
		// A confirmed deletion revokes Jobs reads even if this disclosure closed or unmounted.
		if (response.status === 404) {
			revokePromptReads();
			return;
		}
		if (!current()) return;
		if (!response.ok) {
			failure = response.status === 503 ? "unavailable" : "retry";
			if (failure === "unavailable") onmissing(id);
			return;
		}
		const value = await response.json();
		if (!current()) return;
		if (value.revision === revision && typeof value.prompt === "string") text = value.prompt;
		else details.open = false;
	} catch {
		if (current()) failure = "retry";
	}
}
</script>

{#if preview !== null}
	<div class={css({ fontSize: "0.875rem", minWidth: 0 })}>
		{#if view.state === "unavailable" || failure === "unavailable"}
			<p>
				Saved prompts are unavailable.
				<a class={css({ color: "accent", textDecoration: "underline" })} href="/settings/privacy"
					>Settings › Privacy</a
				>
			</p>
		{:else if preview === undefined}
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
				{:else if failure === "retry"}
					<p role="status">Siluet could not load the full prompt. Close and reopen to try again.</p>
				{/if}
			</details>
		{/if}
	</div>
{/if}
