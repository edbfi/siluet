<script lang="ts">
import type { MediaItem } from "#lib/core/media.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { downloadFiles } from "./download.ts";
import { canSaveTo, saveTo } from "./save-to.ts";

let { item }: { item: MediaItem } = $props();
let pending = $state<"download" | "save">();
const id = $derived(item.id);
// Both are about one file, and go away when another is shown.
let message = $derived<string>(id && "");
let problem = $derived<string>(id && "");
const button = [studioButton({ appearance: "secondary" }), css({ minHeight: "44px" })];

async function run(kind: "download" | "save") {
	if (pending) return;
	pending = kind;
	message = problem = "";
	const asked = id;
	let done = "";
	let failed = "";
	try {
		if (kind === "download") failed = (await downloadFiles([asked]))?.message ?? "";
		else if (await saveTo(item)) done = "Saved.";
	} catch {
		failed =
			kind === "download"
				? "The download did not start. Try again."
				: "The file was not saved there. Try again or use Download.";
	}
	pending = undefined;
	if (id === asked) [message, problem] = [done, failed];
}
</script>

<div class={css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" })}>
	<button
		type="button"
		class={button}
		aria-disabled={!!pending}
		aria-label={`Download ${item.name}`}
		onclick={() => run("download")}
	>
		Download
	</button>
	{#if canSaveTo()}
		<button
			type="button"
			class={button}
			aria-disabled={!!pending}
			aria-label={`Save ${item.name} to…`}
			onclick={() => run("save")}
		>
			{pending === "save" ? "Saving…" : "Save to…"}
		</button>
	{/if}
	<span class={css({ color: "muted", fontSize: "0.85rem" })} role="status">{message}</span>
	{#if problem}
		<p class={css({ width: "100%", color: "danger", fontSize: "0.85rem" })} role="alert">
			{problem}
		</p>
	{/if}
</div>
