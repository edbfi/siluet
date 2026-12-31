<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import Select from "#lib/components/Select.svelte";
import type { Filling } from "#lib/core/contract.ts";
import { isSecureLink } from "#lib/core/link.ts";
import JobActions from "#lib/jobs/JobActions.svelte";
import JobState from "#lib/jobs/JobState.svelte";
import { jobsKey } from "#lib/jobs/keys.ts";
import { followJobs } from "#lib/jobs/live.svelte.ts";
import UseFile from "#lib/jobs/UseFile.svelte";
import { costText, nameOf, timeText } from "#lib/jobs/words.ts";
import { getWorkspace } from "#lib/jobs/workspace.svelte.ts";
import FileActions from "#lib/media/FileActions.svelte";
import MediaView from "#lib/media/MediaView.svelte";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { countUse } from "#lib/session/use.ts";
import { label, note, panel, panelHeading, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { afterNavigate, goto, invalidate } from "$app/navigation";
import { page } from "$app/state";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const workspace = getWorkspace();
const refresh = () => invalidate(jobsKey, true);
const live = followJobs(() => [data.job], refresh);
const job = $derived(live(data.job));

let chosen = $state<string>();
const wanted = $derived(chosen ?? page.url.searchParams.get("file"));
const file = $derived(job.files.find(({ id }) => id === wanted) ?? job.files[0]);
const prompt = $derived(typeof job.input?.prompt === "string" ? job.input.prompt : "");
const links = $derived(job.links.filter(({ url }) => isSecureLink(url)));
let use = $state("0");
// Links between related jobs keep this page open.
afterNavigate(() => (use = "0"));

/** Opens the studio with the request filled in. Only Send there sends it. */
function open(filling: Filling | undefined, review = false) {
	if (!filling) return;
	workspace.fill(filling);
	void goto(`/${filling.output}${review ? `?enhancer=${job.state}` : ""}`);
}

const section = css({
	display: "grid",
	gap: "0.6rem",
	padding: "1.15rem",
	borderBlockStart: "1px solid {colors.line}",
	_first: { borderBlockStart: 0 },
});
const button = css({ minHeight: "44px" });
const facts = css({
	display: "grid",
	gridTemplateColumns: "minmax(6rem, auto) minmax(0, 1fr)",
	gap: "0.35rem 1rem",
	margin: 0,
	fontSize: "0.875rem",
	"& dt": { color: "muted" },
	"& dd": { margin: 0, overflowWrap: "anywhere" },
});
const shown = (value: unknown) =>
	typeof value === "boolean"
		? value
			? "On"
			: "Off"
		: typeof value === "string"
			? value
			: JSON.stringify(value);
</script>

<svelte:head><title>{job.title} · Jobs · Siluet</title></svelte:head>
<a class={textAction} href="/jobs"><Icon name="back" />All jobs</a>
<h1
	class={css({
		overflowWrap: "anywhere",
		"&[data-prompt]": {
			maxWidth: "34em",
			fontSize: "clamp(1.65rem, 2.6vw, 2.15rem)",
			lineHeight: 1.2,
			letterSpacing: "-0.025em",
			textWrap: "pretty",
			lineClamp: 2,
		},
	})}
	data-prompt={job.promptLine ? "" : undefined}
>
	{nameOf(job)}
</h1>
<p class={css({ marginBlock: "0.35rem 1.25rem", color: "muted" })}>
	{job.promptLine ? `${job.title}, ` : ""}{job.provider},
	<time datetime={new Date(job.createdAt).toISOString()}>{timeText(job.createdAt)}</time>
	{#if job.batch.jobs > 1}
		, job {job.batch.position} of {job.batch.jobs}
	{/if}
</p>

<div
	class={css({
		display: "grid",
		alignItems: "start",
		gap: "1rem",
		"@container (min-width: 52rem)": {
			gridTemplateColumns: "minmax(0, 1.5fr) minmax(20rem, 1fr)",
		},
	})}
>
	<div class={panel}>
		<section class={section} aria-label="State">
			<JobState {job} />
			<p class={note}>{costText(job)}</p>
			{#if data.next}
				<button
					type="button"
					class={[button, css({ justifySelf: "start" })]}
					onclick={() => open(data.next)}
				>
					Continue
				</button>
			{/if}
			<div
				class={css({
					display: "flex",
					flexWrap: "wrap",
					gap: "0 1rem",
					_empty: { display: "none" },
				})}
			>
				<JobActions {job} ondone={(action) => (action === "remove" ? goto("/jobs") : refresh())} />
			</div>
		</section>
		{#if file}
			<section class={section} aria-label="Files">
				<div
					class={css({
						display: "grid",
						alignItems: "center",
						maxHeight: "70dvh",
						overflow: "hidden",
						borderRadius: "8px",
						background: "canvas",
					})}
				>
					<MediaView item={file} />
				</div>
				{#if job.files.length > 1}
					<ul
						class={css({
							display: "flex",
							flexWrap: "wrap",
							gap: "0.5rem",
							margin: 0,
							padding: 0,
							listStyle: "none",
						})}
					>
						{#each job.files as item (item.id)}
							<li>
								<button
									type="button"
									class={css({
										display: "block",
										width: "4rem",
										height: "4rem",
										padding: 0,
										overflow: "hidden",
										border: "2px solid {colors.line}",
										borderRadius: "8px",
										"&[aria-current]": { borderColor: "accent" },
									})}
									aria-label={`Show ${item.name}`}
									aria-current={item.id === file.id || undefined}
									onclick={() => {
										chosen = item.id;
										countUse();
									}}
								>
									<Thumbnail {item} />
								</button>
							</li>
						{/each}
					</ul>
				{/if}
				<p class={note}>{file.name}</p>
				{#key file.id}
					<FileActions item={file} />
					<UseFile item={file} />
				{/key}
			</section>
		{/if}
	</div>

	<div class={panel}>
		<section class={section} aria-labelledby="again">
			<h2 class={panelHeading} id="again">Use it again</h2>
			<p class={note}>
				{#if job.input}
					These open a studio with the request filled in. You decide there whether to send it.
				{:else}
					This job has no saved prompt. Run again fills in the options that were saved.
					{#if !data.savesPrompts}
						To keep the prompts of new jobs, turn on
						<a class={css({ color: "accent" })} href="/settings/privacy">Save prompts</a>.
					{/if}
				{/if}
			</p>
			<button
				type="button"
				class={[
					button,
					css({
						justifySelf: "start",
						display: "inline-flex",
						alignItems: "center",
						gap: "0.5rem",
					}),
				]}
				onclick={() => open(data.again)}
			>
				<Icon name="again" /> Run again
			</button>
			{#if data.reviewPrompt && prompt && (job.state === "done" || job.state === "failed")}
				<button type="button" class={textAction} onclick={() => open(data.again, true)}>
					{job.state === "done" ? "Refine from result" : "Review prompt"}
				</button>
			{/if}
			{#if data.uses.length}
				<label class={label} for="use">Continue with…</label>
				<div class={css({ display: "flex", gap: "0.5rem" })}>
					<div class={css({ flex: "1 1 auto", minWidth: 0 })}>
						<Select
							id="use"
							value={use}
							onchange={({ currentTarget }) => (use = currentTarget.value)}
						>
							{#each data.uses as filling, at (at)}
								<option value={String(at)}>{filling.name}</option>
							{/each}
						</Select>
					</div>
					<button
						type="button"
						class={[studioButton({ appearance: "secondary" }), button]}
						onclick={() => open(data.uses[Number(use)])}
					>
						Open
					</button>
				</div>
			{/if}
		</section>
		{#if prompt}
			<section class={section} aria-labelledby="prompt">
				<h2 class={panelHeading} id="prompt">Prompt</h2>
				<p
					class={css({
						font: "450 1.25rem / 1.45 {fonts.display}",
						whiteSpace: "pre-line",
						overflowWrap: "anywhere",
						maxWidth: "70ch",
					})}
				>
					{prompt}
				</p>
			</section>
		{/if}
		<section class={section} aria-labelledby="options">
			<h2 class={panelHeading} id="options">Options</h2>
			{#if job.options.length}
				<dl class={facts}>
					{#each job.options as option, at (at)}
						<dt>{option.label}</dt>
						<dd>{shown(option.value)}</dd>
					{/each}
				</dl>
			{:else}
				<p class={note}>None were set. The provider used its defaults.</p>
			{/if}
			{#if job.input}
				<details>
					<summary
						class={[label, css({ minHeight: "44px", paddingBlock: "0.75rem", cursor: "pointer" })]}
					>
						Request as JSON
					</summary>
					<pre
						class={css({
							margin: 0,
							maxHeight: "24rem",
							overflow: "auto",
							padding: "0.75rem",
							borderRadius: "7px",
							background: "canvas",
							font: "0.8125rem / 1.5 ui-monospace, monospace",
							whiteSpace: "pre-wrap",
							overflowWrap: "anywhere",
						})}
					>{JSON.stringify(job.input, null, 2)}</pre>
				</details>
			{/if}
		</section>
		<section class={section} aria-labelledby="provider">
			<h2 class={panelHeading} id="provider">At {job.provider}</h2>
			<dl class={facts}>
				<dt>Model</dt>
				<dd>{job.model.id}</dd>
				{#if job.task}
					<dt>Task</dt>
					<dd>{job.task}</dd>
				{/if}
			</dl>
			{#if links.length}
				<h3 class={label}>Result links</h3>
				<p class={note}>Anyone who has a link can open the file until it expires.</p>
				<ul
					class={css({ display: "grid", gap: "0.35rem", margin: 0, paddingInlineStart: "1.15rem" })}
				>
					{#each links as link, at (at)}
						<li>
							<a
								class={css({ color: "accent" })}
								href={link.url}
								target="_blank"
								rel="noreferrer noopener"
								>File {at + 1}</a
							>
							{#if link.expiresAt}
								<span class={note}>until {timeText(link.expiresAt)}</span>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if job.related.length}
				<h3 class={label}>Other jobs with this task</h3>
				<ul
					class={css({ display: "grid", gap: "0.35rem", margin: 0, paddingInlineStart: "1.15rem" })}
				>
					{#each job.related as id, at (id)}
						<li>
							<a class={css({ color: "accent" })} href={`/jobs/${encodeURIComponent(id)}`}
								>Job {at + 1}</a
							>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>
</div>
