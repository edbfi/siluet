<script lang="ts">
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Hint from "#lib/components/settings/Hint.svelte";
import {
	badges,
	events,
	secondaryAction,
	setting,
	settingsPanel,
} from "#lib/components/settings/settings-styles.ts";
import { enhance } from "$app/forms";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import ReportDialog from "./ReportDialog.svelte";

let { data }: PageProps = $props();
let open = $state(false);
let pending = $state(false);
let error = $state<string | null>(null);
const tones = { info: badges.neutral, warning: badges.warning, error: badges.danger };
const words = { info: "Info", warning: "Warning", error: "Error" };
const labels: Record<string, string> = {
	method: "Method",
	endpoint: "Address",
	status: "HTTP status",
	ms: "Milliseconds",
	requestId: "Request ID",
	task: "Task ID",
	code: "Error code",
	text: "Provider's message",
};
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

/** This page's address with one part of its query changed. */
function link(name: string, value: string | number) {
	const query = new URLSearchParams(page.url.search);
	query.set(name, String(value));
	return `?${query}`;
}
</script>

<svelte:head><title>Diagnostics · Settings · Siluet</title></svelte:head>
<section class={settingsPanel} aria-label="Diagnostics">
	<div class={setting.rows}>
		<div class={setting.row}>
			<div class={setting.text}>
				<div class={setting.title}>
					<h2>Diagnostic events</h2>
					<Hint label="diagnostic events"
						>Filter by level or provider to find a failed request. Clearing events removes them
						all.</Hint
					>
				</div>
				<p class={setting.para}>
					Siluet keeps up to 5,000 events on this computer, without keys, prompts, links or file
					names. Set how long to keep them in <a href="/settings/storage">Storage</a>.
				</p>
			</div>
			<form
				method="POST"
				action="?/clear"
				{@attach enhance(({ cancel }) => {
					if (pending) return cancel();
					pending = true;
					error = null;
					return async ({ result, update }) => {
						await update();
						pending = false;
						if (result.type === "success") open = false;
						else error = "Siluet could not clear the events. Try again.";
					};
				})}
			>
				<ConfirmDialog
					bind:open
					title="Clear diagnostic events?"
					action="Clear events"
					{pending}
					{error}
				>
					<p>This deletes every event, including those you have not reported yet.</p>
				</ConfirmDialog>
			</form>
		</div>
		<div class={setting.row} data-stack>
			<form class={events.filters} aria-label="Filter events">
				<label
					>Level<select name="level" value={data.filters.level}>
						<option value="">All</option>
						{#each data.levels.slice(1) as level (level)}
							<option value={level}>{words[level]}{level === "warning" ? " or worse" : ""}</option>
						{/each}
					</select></label
				>
				<label
					>Provider<select name="provider" value={data.filters.provider}>
						<option value="">All</option>
						{#each data.providers as provider (provider.id)}
							<option value={provider.id}>{provider.name}</option>
						{/each}
					</select></label
				>
				<button class={secondaryAction} type="submit">Show</button>
			</form>
			{#if data.events.length}
				<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
				<ul class={events.list} role="list" aria-label="Events">
					{#each data.events as event (event.id)}
						<li class={events.event}>
							<details>
								<summary class={events.summary}>
									<span class={tones[event.level]}>{words[event.level]}</span>
									{event.message}
								</summary>
								<dl class={events.facts}>
									<dt>Time</dt>
									<dd>{time.format(event.at)}</dd>
									<dt>Type</dt>
									<dd>{event.type}</dd>
									{#if event.provider}
										<dt>Provider</dt>
										<dd>{event.provider}</dd>
									{/if}
									{#each Object.entries(event.detail) as [name, value] (name)}
										<dt>{labels[name] ?? name}</dt>
										<dd>{value}</dd>
									{/each}
								</dl>
								{#if event.provider}
									<a href={link("report", event.id)} data-sveltekit-reset="false"
										>Report to {event.provider}</a
									>
								{/if}
							</details>
						</li>
					{/each}
				</ul>
				{#if data.older}
					<p><a href={link("before", data.older)}>Older events</a></p>
				{/if}
			{:else}
				<p class={setting.para}>No events.</p>
			{/if}
		</div>
	</div>
</section>
{#if data.report}
	<ReportDialog report={data.report} />
{/if}
