<script lang="ts">
import { onMount, tick, untrack } from "svelte";
import { activityPoller } from "#lib/activity/poller.ts";
import Icon from "#lib/components/Icon.svelte";
import Composer from "#lib/composer/Composer.svelte";
import type { ComposerProps } from "#lib/composer/composer.svelte.ts";
import { goTo } from "#lib/composer/focus.ts";
import type { JobSummary, Provider } from "#lib/core/contract.ts";
import { estimate } from "#lib/core/estimate.ts";
import type { ModelSpec, OutputKind } from "#lib/core/model.ts";
import { validate } from "#lib/core/validate.ts";
import { note, panel, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { afterNavigate, invalidate } from "$app/navigation";
import { modelsKey } from "./keys.ts";
import { followJobs } from "./live.svelte.ts";
import RecentJobs from "./RecentJobs.svelte";
import { draftSource } from "./source.ts";
import { ageText, jobLabel, timeText } from "./words.ts";
import { getWorkspace } from "./workspace.svelte.ts";

let {
	title,
	output,
	models,
	enhancer,
	providers,
	builtAt,
	version,
	needsUpdate,
}: {
	title: string;
	output: OutputKind;
	models: ModelSpec[];
	enhancer: ComposerProps["enhancer"];
	providers: Provider[];
	builtAt: string;
	/** Of the models and their prices. */
	version: string;
	needsUpdate: boolean;
} = $props();

const workspace = getWorkspace();
// The composer places incoming files as soon as it mounts, even if they were already in the draft.
const arrived = untrack(() => workspace.draft(output).arrived?.at(-1));
const source = $derived(draftSource(workspace.draft(output), arrived));
let jobs = $state.raw<JobSummary[]>();
let failed = $state(false);

// Reads overlap, and their replies can come in any order. A list replaces only an older one, and only
// the newest read says whether the list is up to date.
let reads = 0;
let shownRead = 0;
async function refresh() {
	const read = ++reads;
	try {
		const response = await fetch("/jobs/recent", { headers: { accept: "application/json" } });
		if (!response.ok) throw new Error("No jobs.");
		const next: JobSummary[] = await response.json();
		if (read < shownRead) return;
		shownRead = read;
		jobs = next;
		if (read === reads) failed = false;
	} catch (error) {
		if (read === reads) failed = true;
		throw error;
	}
}
const retry = () => void refresh().catch(() => {});
const live = followJobs(() => jobs ?? [], refresh);
$effect(() => {
	void workspace.accepted;
	untrack(retry);
});
// The draft is kept apart from the models, so it stays as it is when they change.
let reading = false;
onMount(() =>
	activityPoller().subscribe(async ({ catalog }) => {
		if (reading || catalog === version) return;
		reading = true;
		try {
			await invalidate(modelsKey, true);
		} catch {
			// The next poll tries again.
		} finally {
			reading = false;
		}
	}),
);
const recent = $derived(jobs?.filter((job) => job.output === output).map(live));
const earlierJobs = $derived(
	(jobs ?? []).flatMap((job) =>
		job.task && job.state === "done"
			? { task: job.task, title: jobLabel(job), model: job.model }
			: [],
	),
);

const filled = $derived(workspace.filled(output));
const hadDraft = $derived(
	!!filled && (!!filled.previous.model || !!filled.previous.attachments.length),
);
let restored = $state(0);
function restore() {
	workspace.restore(output);
	restored++;
}

const built = $derived(Date.parse(builtAt));
const notice = css({
	display: "flex",
	flexWrap: "wrap",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "0 1.25rem",
	marginBlockEnd: "1rem",
	padding: "0.4rem 1rem",
	borderRadius: "10px",
	background: "accentSurface",
	fontSize: "0.875rem",
	"& > p": { flex: "1 1 16rem", paddingBlock: "0.4rem" },
	"& > div": { display: "flex", gap: "1rem" },
});

let recentJobs: ReturnType<typeof RecentJobs>;
let controls: HTMLDivElement;
function edit() {
	controls.scrollIntoView({ block: "start" });
	if (controls.querySelector("[data-field='[\"prompt\"]']")) {
		goTo(["prompt"]);
		return;
	}
	const model = controls.querySelector<HTMLInputElement>("input[role=combobox]");
	model?.focus({ preventScroll: true });
	model?.scrollIntoView({ block: "nearest" });
}
afterNavigate(({ type, to }) => {
	if (type === "link" && to?.url.hash === "#editor") edit();
	if (type === "goto" && filled && !to?.url.searchParams.has("enhancer")) void revealDraft();
});

async function revealDraft() {
	restored++;
	await tick();
	controls.scrollTop = 0;
	controls.scrollIntoView({ block: "start" });
	controls.querySelector<HTMLInputElement>("input[role=combobox]")?.focus({ preventScroll: true });
}
const media = [
	{ kind: "image", name: "Image" },
	{ kind: "video", name: "Video" },
] as const;
</script>

<div
	style:reading-flow="flex-visual"
	class={css({
		display: "grid",
		gridTemplateColumns: "clamp(22.375rem, 28vw, 28rem) minmax(0, 1fr)",
		gridTemplateRows: "minmax(0, 1fr)",
		minHeight: 0,
		minWidth: 0,
		"@media (max-width: 900px)": {
			display: "flex",
			flexDirection: "column",
		},
	})}
>
	<div
		id="editor"
		bind:this={controls}
		class={css({
			display: "flex",
			flexDirection: "column",
			minWidth: 0,
			overflowY: "auto",
			padding: "1.35rem clamp(1.25rem, 1.8vw, 2rem) 0",
			background: "surface",
			borderInlineEnd: "1px solid {colors.line}",
			"& > *": { flexShrink: 0 },
			"@media (max-width: 900px)": {
				overflowY: "visible",
				padding: "1rem var(--gutter) 0",
				borderInlineEnd: 0,
				borderBlockStart: "1px solid {colors.line}",
			},
		})}
	>
		<h1 class={css({ srOnly: true })}>{title}</h1>
		<div
			class={css({
				display: "none",
				"@media (max-width: 900px)": {
					display: "flex",
					alignItems: "center",
					gap: "1rem",
					justifyContent: "end",
					marginBlockEnd: "1rem",
				},
			})}
		>
			<nav
				aria-label="Studio navigation for image and video"
				class={css({
					display: "none",
					"@media (max-width: 48em)": { display: "flex" },
					flex: 1,
					gap: "0.25rem",
					padding: "0.25rem",
					background: "canvas",
					borderRadius: "11px",
				})}
			>
				{#each media as { kind, name } (kind)}
					<a
						href={`/${kind}`}
						aria-current={kind === output ? "page" : undefined}
						aria-label={`${name} Studio`}
						class={css({
							display: "flex",
							justifyContent: "center",
							alignItems: "center",
							gap: "0.5rem",
							flex: 1,
							minHeight: "44px",
							"@media (max-width: 24em)": { "& > svg": { display: "none" } },
							borderRadius: "8px",
							fontSize: "0.925rem",
							fontWeight: 600,
							textDecoration: "none",
							color: "muted",
							"&[aria-current]": { color: "accent", background: "accentSurface" },
							"&:not([aria-current]):hover": { color: "ink", background: "field" },
						})}
						><Icon name={kind} />{name}</a
					>
				{/each}
			</nav>
			<button
				type="button"
				class={textAction}
				aria-label="View preview"
				onclick={() => recentJobs.preview()}
			>
				View
			</button>
		</div>

		{#if needsUpdate}
			<div class={notice} role="status">
				<p>
					A newer model list is available, but this version of Siluet cannot read it. Update Siluet
					to get it.
				</p>
			</div>
		{/if}
		{#each workspace.stranded as file (file.id)}
			<div class={notice} role="alert">
				<p>{file.name} did not upload. Jobs that you sent with it are waiting.</p>
				<button
					type="button"
					class={textAction}
					aria-label={`Upload ${file.name} again`}
					onclick={() => workspace.upload(file.id)}
				>
					Upload again
				</button>
			</div>
		{/each}
		{#if filled}
			<div class={notice} role="status">
				<p>
					{#if filled.continues}
						This continues your {filled.name} job. Press Send when it is ready.
					{:else if filled.optionsOnly}
						Restored saved options for {filled.name}. The job has no saved prompt.
					{:else}
						Filled in for {filled.name}. Press Send when it is ready.
					{/if}
					{#if filled.missingLabels.length}
						Attach files again for {filled.missingLabels.join(", ")}.
					{:else if filled.missingFiles}
						{filled.missingFiles === 1 ? "A file" : `${filled.missingFiles} files`}
						must be attached again.
					{/if}
				</p>
				<div>
					{#if hadDraft}
						<button type="button" class={textAction} onclick={restore}>Go back to my draft</button>
					{/if}
					<button type="button" class={textAction} onclick={() => workspace.dismissFilled(output)}>
						Dismiss
					</button>
				</div>
			</div>
		{/if}

		{#if models.length}
			<!-- What the composer remembers beside a draft does not fit the one that comes back. -->
			{#key restored}
				<Composer
					{models}
					{enhancer}
					review={workspace.review(output)}
					onenhancerchange={() => invalidate(modelsKey, true)}
					{providers}
					bind:draft={() => workspace.draft(output), (draft) => workspace.setDraft(output, draft)}
					uploads={workspace.uploads}
					reconnecting={workspace.reconnecting(output)}
					failedSends={workspace.failedSends(output)}
					{earlierJobs}
					recentModels={jobs?.map((job) => job.model)}
					{validate}
					{estimate}
					onprogress={() => recentJobs.reveal()}
					onsend={(sending) => workspace.send(output, sending, builtAt)}
					onattach={(attachment) => workspace.attach(attachment)}
					ondetach={(id) => workspace.detach(id)}
					onretry={(id, unchanged) => workspace.upload(id, unchanged)}
				/>
			{/key}
		{:else}
			<div class={[panel, css({ padding: "1.5rem", maxWidth: "40rem" })]}>
				<p>There are no {output} models to choose from yet.</p>
				<p class={note}>
					Siluet reads its model list from GitHub when it starts. Check your connection, then
					restart Siluet.
				</p>
			</div>
		{/if}

		{#if models.length}
			<p
				class={[
					note,
					css({ fontSize: "0.75rem", textAlign: "center", paddingBlockEnd: "0.75rem" }),
				]}
			>
				Model list from
				<time datetime={builtAt} title={timeText(built)}>{ageText(built, Date.now())}</time>
			</p>
		{/if}
	</div>
	<div
		class={css({
			minWidth: 0,
			minHeight: 0,
			paddingInline: "var(--gutter)",
			"@media (max-width: 900px)": { order: -1 },
		})}
	>
		<RecentJobs
			bind:this={recentJobs}
			jobs={recent}
			{source}
			onedit={edit}
			{failed}
			onretry={retry}
			{output}
			onfill={revealDraft}
		/>
	</div>
</div>
