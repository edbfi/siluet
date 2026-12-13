<script lang="ts">
import { tick } from "svelte";
import { logStyles, secondaryAction, setting } from "#lib/components/settings/settings-styles.ts";
import type { DiagnosticEvent } from "#lib/shared/diagnostics/event.ts";

let { event, report }: { event: DiagnosticEvent; report: { id: string; href: string } | null } =
	$props();
const uid = $props.id();
const facts = $derived([
	["Event type", event.type],
	["Operation", event.operation],
	["Runtime ID", event.ids.runtime],
	["Job ID", event.ids.job],
	["Request ID", event.ids.request],
	[
		event.ids.providerRequest
			? `Provider request ID (${event.ids.providerRequest.from})`
			: "Provider request ID",
		event.ids.providerRequest?.id,
	],
	["Provider task ID", event.ids.providerTask],
	["HTTP method", event.http?.method],
	["Endpoint", event.http?.endpoint],
	["HTTP status", event.http?.status],
	["Elapsed", event.http && `${event.http.ms} ms`],
	["Provider code", event.providerCode],
	...Object.entries(event.detail),
]);
const excerpt = $derived(Object.entries(event.excerpt ?? {}));
let copy = $state<"idle" | "copied" | "failed">("idle");
let fallback = $state<HTMLTextAreaElement>();
const copyText = $derived(
	[
		event.summary,
		...(event.providerCode ? [`Provider code: ${event.providerCode}`] : []),
		...(excerpt.length
			? ["Provider text", ...excerpt.map(([key, value]) => `${key}: ${value}`)]
			: []),
	].join("\n"),
);

async function copyError() {
	try {
		await navigator.clipboard.writeText(copyText);
		copy = "copied";
	} catch {
		copy = "failed";
		await tick();
		fallback?.focus();
		fallback?.select();
	}
}
</script>

<dl class={setting.para}>
	{#each facts as [key, value] (key)}
		{#if value != null}
			<div>
				<dt>{key}</dt>
				<dd>{String(value)}</dd>
			</div>
		{/if}
	{/each}
</dl>
{#if excerpt.length}
	<h3>Provider text</h3>
	<dl class={setting.para}>
		{#each excerpt as [key, value] (key)}
			<div>
				<dt>{key}</dt>
				<dd>{String(value)}</dd>
			</div>
		{/each}
	</dl>
{/if}
{#if event.truncated}
	<p class={setting.para}>Some details were shortened.</p>
{/if}
<div class={setting.control}>
	<button class={secondaryAction} type="button" onclick={copyError}>Copy error</button>
	{#if report}
		<a
			class={logStyles.link}
			href={report.href}
			id={report.id}
			data-sveltekit-preload-data="off"
			data-sveltekit-reset="false"
			>Report problem</a
		>
	{/if}
	{#if copy === "copied"}
		<span class={setting.para} role="status">Copied</span>
	{/if}
</div>
{#if copy === "failed"}
	<div class={setting.para}>
		<label for="{uid}-error"><strong>Error text</strong></label>
		<span role="alert">Copy failed. Select the text and copy it.</span>
		<textarea id="{uid}-error" bind:this={fallback} readonly rows="4" value={copyText}></textarea>
	</div>
{/if}
