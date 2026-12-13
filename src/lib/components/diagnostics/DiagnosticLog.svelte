<script lang="ts">
import { logStyles, setting } from "#lib/components/settings/settings-styles.ts";
import type { LogView } from "#lib/shared/diagnostics/log.ts";
import { afterNavigate, goto } from "$app/navigation";
import { page } from "$app/state";
import EventRow from "./EventRow.svelte";
import LogFilters from "./LogFilters.svelte";

let { log }: { log: LogView } = $props();
let heading = $state<HTMLHeadingElement>();
const path = "/settings/diagnostics";
const href = (edge?: "before" | "after", cursor?: string) => {
	const params = new URLSearchParams(log.filters);
	if (edge && cursor) params.set(edge, cursor);
	return params.size ? `${path}?${params}` : path;
};

function reportLink(id: number) {
	const selector = log.reportIds[id];
	if (!selector) return null;
	const url = new URL(page.url.href);
	url.searchParams.set("report", selector);
	return { id: `report-${selector}`, href: url.pathname + url.search };
}

afterNavigate(({ from, to }) => {
	if (from?.route.id === path && to?.route.id === path && to.url) {
		const previous = new URL(from.url);
		const next = new URL(to.url);
		const fromReport = previous.searchParams.get("report");
		const toReport = next.searchParams.get("report");
		if (fromReport !== toReport && toReport) return;
		if (fromReport && !toReport) {
			previous.searchParams.delete("report");
			if (previous.search === next.search) {
				const trigger = document.getElementById(`report-${fromReport}`);
				if (trigger) return trigger.focus();
			}
		}
		heading?.focus();
	}
});

function showNewest(event: MouseEvent) {
	if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	event.preventDefault();
	const target = href();
	return goto(target, {
		refreshAll: true,
		replace: target === location.pathname + location.search,
	});
}

const notices = {
	cleared: "Diagnostics were cleared.",
	"no-older": "No older events.",
	"no-newer": "No newer events.",
	"read-failed": "Siluet could not read diagnostic events. Try Show newest.",
} as const;
</script>

<section class={setting.row} data-stack aria-labelledby="diagnostic-log-title">
	<div class={setting.title}>
		<h2 id="diagnostic-log-title" tabindex="-1" bind:this={heading}>Diagnostic log</h2>
	</div>
	{#key log}
		<LogFilters filters={log.filters} errors={log.errors} />
	{/key}
	<div class={setting.para} role="status" aria-atomic="true">
		{#key log}
			<span>Showing {log.events.length} {log.events.length === 1 ? "event" : "events"}</span>
		{/key}
	</div>
	{#if log.notice}
		<p class={setting.para}>{notices[log.notice]}</p>
	{/if}
	<nav class={setting.control} aria-label="Diagnostic log pages" data-sveltekit-preload-data="off">
		{#if log.newer}
			<a class={logStyles.link} href={href("after", log.newer)}>Newer</a>
		{/if}
		{#if log.older}
			<a class={logStyles.link} href={href("before", log.older)}>Older</a>
		{/if}
		<a class={logStyles.link} href={href()} onclick={showNewest}>Show newest</a>
	</nav>
	{#if log.events.length}
		<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit role when list markers are hidden. -->
		<ol class={logStyles.list} role="list" aria-labelledby="diagnostic-log-title">
			{#each log.events as event (`${event.id}.${event.at}`)}
				<EventRow {event} report={reportLink(event.id)} />
			{/each}
		</ol>
	{:else if !log.notice && !Object.keys(log.errors).length}
		<p class={setting.para}>
			{Object.keys(log.filters).length
				? "No events match these filters."
				: "No diagnostic events yet."}
		</p>
	{/if}
</section>
