<script lang="ts">
import { useCollapsible } from "@ark-ui/svelte/collapsible";
import type { DiagnosticEvent, Level } from "#lib/shared/diagnostics/event.ts";
import { providerNames } from "#lib/shared/settings/categories.ts";
import EventDetail from "./EventDetail.svelte";

let { event, report }: { event: DiagnosticEvent; report: { id: string; href: string } | null } =
	$props();
const id = $props.id();
const disclosure = useCollapsible({ id, lazyMount: true, unmountOnExit: true });
const levels: Record<Level, string> = { info: "Info", warn: "Warning", error: "Error" };
const levelTones: Record<Level, string> = { info: "neutral", warn: "caution", error: "danger" };
const meta = $derived(
	[
		event.provider && providerNames[event.provider],
		event.model,
		event.attempt && `Attempt ${event.attempt.n} of ${event.attempt.of}`,
	]
		.filter(Boolean)
		.join(" · "),
);
</script>

<li class="diagnostic-log__row" {...disclosure().getRootProps()}>
	<button class="diagnostic-log__trigger" {...disclosure().getTriggerProps()} type="button">
		<span class="settings__title settings__para">
			<span class="badge badge--tone_{levelTones[event.level]}">{levels[event.level]}</span>
			<span>{event.category}</span>
			<time datetime={event.at}>{new Date(event.at).toLocaleString()}</time>
		</span>
		<span>{event.summary}</span>
		{#if meta}
			<span class="settings__para">{meta}</span>
		{/if}
		<span class="diagnostic-log__indicator" aria-hidden="true">⌄</span>
	</button>
	{#if event.ids.job}
		<a
			class="diagnostic-log__link"
			href="/jobs#job-{event.ids.job}"
			aria-label="View job {event.ids.job} in Jobs"
			>View job</a
		>
	{/if}
	{#if !disclosure().isUnmounted}
		<div class="diagnostic-log__detail settings__para" {...disclosure().getContentProps()}>
			<EventDetail {event} {report} />
		</div>
	{/if}
</li>
