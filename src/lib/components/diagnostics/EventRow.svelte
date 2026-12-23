<script lang="ts">
import { badges, logStyles, setting } from "#lib/components/settings/settings-styles.ts";
import type { DiagnosticEvent, Level } from "#lib/shared/diagnostics/event.ts";
import { providerNames } from "#lib/shared/settings/categories.ts";
import EventDetail from "./EventDetail.svelte";

let { event, report }: { event: DiagnosticEvent; report: { id: string; href: string } | null } =
	$props();
const detailId = $props.id();
let open = $state(false);
const disclosureState = $derived(open ? "open" : "closed");
const levels: Record<Level, string> = { info: "Info", warn: "Warning", error: "Error" };
const levelTones: Record<Level, keyof typeof badges> = {
	info: "neutral",
	warn: "caution",
	error: "danger",
};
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

<li class={logStyles.row} data-state={disclosureState}>
	<button
		class={logStyles.trigger}
		type="button"
		data-state={disclosureState}
		aria-expanded={open}
		aria-controls={detailId}
		onclick={() => (open = !open)}
	>
		<span class={[setting.title, setting.para]}>
			<span class={badges[levelTones[event.level]]}>{levels[event.level]}</span>
			<span>{event.category}</span>
			<time datetime={event.at}>{new Date(event.at).toLocaleString()}</time>
		</span>
		<span>{event.summary}</span>
		{#if meta}
			<span class={setting.para}>{meta}</span>
		{/if}
		<span class={logStyles.indicator} aria-hidden="true">⌄</span>
	</button>
	{#if event.ids.job}
		<a
			class={logStyles.link}
			href={`/jobs/${encodeURIComponent(event.ids.job)}`}
			aria-label="View job {event.ids.job} in Jobs"
			>View job</a
		>
	{/if}
	{#if open}
		<div id={detailId} class={[logStyles.detail, setting.para]}>
			<EventDetail {event} {report} />
		</div>
	{/if}
</li>
