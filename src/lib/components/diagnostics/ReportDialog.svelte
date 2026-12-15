<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import { tick } from "svelte";
import {
	dialog,
	logStyles,
	secondaryButton,
	setting,
} from "#lib/components/settings/settings-styles.ts";
import { redactPatterns, truncate } from "#lib/shared/diagnostics/patterns.ts";
import {
	promptHeading,
	reportWarning,
	type SupportReport,
} from "#lib/shared/diagnostics/report.ts";
import { goto } from "$app/navigation";
import { page } from "$app/state";

let { report }: { report: SupportReport } = $props();
const id = $props.id();
let open = $state(true);
let includePrompt = $state(false);
let prompt = $state("");
let preview = $state<HTMLTextAreaElement>();
let content = $state<HTMLDivElement>();
let closeButton = $state<HTMLButtonElement>();
let copy = $state("");
let attempt = 0;
const text = $derived.by(() => {
	if (!prompt) return report.text;
	const clean = truncate(redactPatterns(prompt), { bytes: 16 * 1024 }).text;
	return report.text.replace(`${promptHeading}  not included`, () => `${promptHeading}${clean}`);
});

function updatePrompt(value: string) {
	prompt = value;
	attempt++;
	copy = "";
}

function close() {
	open = false;
	updatePrompt("");
	const url = new URL(page.url.href);
	url.searchParams.delete("report");
	void goto(url, { replace: true, reset: false });
}

function initialFocus() {
	// Ark starts its focus trap on the next frame. Keep focus if it already moved inside.
	return content?.contains(document.activeElement) ? false : (closeButton ?? null);
}

function returnFocus() {
	return (
		document.getElementById(`report-${page.url.searchParams.get("report")}`) ??
		document.getElementById("diagnostic-log-title")
	);
}

async function copyReport() {
	const started = ++attempt;
	copy = "";
	try {
		await navigator.clipboard.writeText(text);
		if (started === attempt) copy = "copied";
	} catch {
		if (started !== attempt) return;
		copy = "failed";
		await tick();
		if (started !== attempt) return;
		preview?.focus();
		preview?.select();
	}
}

function download() {
	const link = document.createElement("a");
	const href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
	link.href = href;
	link.download = report.filename;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

const control = useDialog(() => ({
	id,
	open,
	onOpenChange: ({ open }) => {
		if (!open) close();
	},
	initialFocusEl: initialFocus,
	finalFocusEl: returnFocus,
}));
</script>

<svelte:window onpagehide={() => updatePrompt("")} />

<div {...control().getBackdropProps()} class={dialog.backdrop}></div>
<div {...control().getPositionerProps()} class={dialog.positioner}>
	<div
		{...control().getContentProps()}
		bind:this={content}
		class={[dialog.content, logStyles.report]}
	>
		<h2 {...control().getTitleProps()} class={dialog.title}>Provider support report</h2>
		<div {...control().getDescriptionProps()} class={dialog.description}>
			{reportWarning} Read this before you send it.
		</div>
		<button
			class={secondaryButton}
			type="button"
			aria-controls="{id}-prompt"
			aria-expanded={includePrompt}
			onclick={() => {
				includePrompt = !includePrompt;
				if (!includePrompt) updatePrompt("");
			}}
		>
			Add prompt
		</button>
		<div id="{id}-prompt" class={logStyles.reportPrompt} hidden={!includePrompt}>
			{#if includePrompt}
				<p class={setting.para} id="{id}-help">
					ToAPIs says “Do not send API Keys, signed URLs, full prompts, or private media.”
				</p>
				<label for="{id}-input">Paste a prompt</label>
				<textarea
					id="{id}-input"
					aria-describedby="{id}-help"
					value={prompt}
					oninput={(event) => updatePrompt(event.currentTarget.value)}
					autocomplete="off"
					spellcheck="false"
					rows="3"
				></textarea>
			{/if}
		</div>
		<div>
			<label for="{id}-preview">Report preview</label>
			<textarea
				id="{id}-preview"
				bind:this={preview}
				value={text}
				autocomplete="off"
				spellcheck="false"
				readonly
				rows="8"
			></textarea>
		</div>
		{#if copy === "copied"}
			<p class={setting.para} role="status">Copied</p>
		{:else if copy === "failed"}
			<p class={setting.para} role="alert">Copy failed. Select the text and copy it.</p>
		{/if}
		<div class={dialog.actions}>
			<button bind:this={closeButton} class={secondaryButton} type="button" onclick={close}>
				Close
			</button>
			<button class={secondaryButton} type="button" onclick={download}>Download</button>
			<button type="button" onclick={copyReport}>Copy</button>
		</div>
	</div>
</div>
