<script lang="ts">
import { onMount, tick } from "svelte";
import VideoTile from "#lib/components/gallery/VideoTile.svelte";
import JobPrompt from "#lib/components/jobs/JobPrompt.svelte";
import { privateSource } from "#lib/components/media/private-media.ts";
import ActivityProgress from "#lib/components/workspace/ActivityProgress.svelte";
import * as shell from "#lib/components/workspace/studio-shell-styles.ts";
import type { Activity, UploadActivity } from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import { advancePromptRead, promptReadGeneration } from "#lib/shared/prompts/jobs-read.ts";
import { subscribePromptNotices } from "#lib/shared/prompts/notices.ts";
import { enhance, type SubmitFunction } from "$app/forms";
import { invalidate } from "$app/navigation";
import type { PageProps } from "./$types";
import { fileSlotLabel, fileSlotProgress, hasFileCopy } from "./file-state.ts";
import { historyChanges, historyPollMs } from "./history-refresh.ts";
import JobOriginals from "./JobOriginals.svelte";
import JobResultLinks from "./JobResultLinks.svelte";
import * as styles from "./jobs-styles.ts";
import { filters, type JobUpdate, jobAnnouncement } from "./presentation.ts";

// The fetch wrapper requests projected rows. Only an older tab consumes the other load shape.
let { data: response, form }: Pick<PageProps, "data" | "form"> = $props();
const data = $derived.by(() => {
	if (!response.announcementIds || !hasFileCopy(response))
		throw new Error("Reload Jobs to use this server version.");
	return response;
});
let promptRead = $state(-1);
// A notice revokes the current view and every Jobs request started before its delivery.
// A request started afterwards can use the current store even if a restore lowered its revision.
const prompts = $derived(data.promptRead === promptRead ? data.prompts : null);
let unavailableClaims = $state.raw(new Set<string>());
$effect.pre(() => {
	void data.prompts;
	unavailableClaims = new Set();
});
function promptGone(id: string) {
	unavailableClaims = new Set(unavailableClaims).add(id);
}

type Action = (typeof data)["views"][string]["actions"][number]["action"] | "leave";
let pending = $state<Record<string, Action | undefined>>({});
let refreshing = $state(false);
let visible = $state(false);
let revalidate = $state(false);
let snapshot = $state.raw<Activity>();
let requested = new Set<string>();
let retryOnPoll = false;
async function refreshHistory() {
	const before = data;
	refreshing = true;
	let applied = false;
	try {
		await invalidate("studio:jobs");
		// Navigation can supersede an invalidation before it updates the page.
		applied = data !== before;
	} catch {
		// A later poll can retry a rejected invalidation.
	}
	retryOnPoll = !applied;
	refreshing = false;
}

$effect(() => {
	// A server from before prompt previews has no generation to refresh.
	if (promptRead >= 0 && data.promptRead != null && data.promptRead !== promptRead)
		revalidate = true;
});

const previewNotice = $state<Record<string, string>>({});
let uploads = $state.raw<Map<string, UploadActivity>>(new Map());
let overflow = $state(0);
onMount(() => {
	const stopNotices = subscribePromptNotices(() => {
		if (promptRead >= 0) promptRead = promptReadGeneration;
	});
	promptRead = promptReadGeneration;
	const hide = (event: PageTransitionEvent) => {
		if (event.persisted) promptRead = -1;
	};
	const restore = (event: PageTransitionEvent) => {
		if (event.persisted) promptRead = advancePromptRead();
	};
	addEventListener("pagehide", hide);
	addEventListener("pageshow", restore);
	visible = document.visibilityState === "visible";
	function onVisibility() {
		const next = document.visibilityState === "visible";
		// Recent transitions may have expired while hidden. Revalidate even if Activity is empty.
		if (next && !visible) revalidate = true;
		if (!next) snapshot = undefined;
		visible = next;
	}
	document.addEventListener("visibilitychange", onVisibility);
	const stopActivity = activityPoller().subscribe((activity) => {
		const files = new Map<string, UploadActivity>();
		for (const item of activity.items)
			if ("files" in item) files.set("batch" in item ? item.batch : item.job, item);
		overflow = activity.overflow;
		uploads = files;
		snapshot = activity;
	});
	return () => {
		stopNotices();
		stopActivity();
		removeEventListener("pagehide", hide);
		removeEventListener("pageshow", restore);
		document.removeEventListener("visibilitychange", onVisibility);
	};
});

$effect(() => {
	// Prompt revocation takes effect immediately, even while a history read is pending.
	// Use the same refresh queue so its replacement cannot supersede a pending history read.
	if (refreshing || (!revalidate && (!visible || !snapshot))) return;
	// Keep any Activity received during a history read until its snapshot has been applied.
	const activity = snapshot;
	snapshot = undefined;
	const changes =
		activity && historyDelay > historyPollMs
			? historyChanges(activity, data.activityStates)
			: new Set<string>();
	const shouldRefresh =
		revalidate || retryOnPoll || [...changes].some((change) => !requested.has(change));
	revalidate = false;
	if (activity) requested = changes;
	if (shouldRefresh) void refreshHistory();
});

let previousUpdates: Map<string, JobUpdate> | undefined;
let updates = $state.raw<string[]>([]);
$effect(() => {
	if (!visible) return;
	const next = new Map<string, JobUpdate>();
	const messages: string[] = [];
	for (const id of data.announcementIds) {
		const { label, update } = data.views[id];
		next.set(id, update);
		// The initial history is the baseline. Subsequent reads can include new attempts.
		if (!previousUpdates) continue;
		const message = jobAnnouncement(label, update, previousUpdates.get(id));
		if (message) messages.push(message);
	}
	previousUpdates = next;
	if (messages.length) updates = messages;
});

const historyDelay = $derived(data.historyDelay);
$effect(() => {
	if (!visible || refreshing || !Number.isFinite(historyDelay)) return;
	const timer = window.setTimeout(refreshHistory, Math.min(historyDelay, 2_147_483_647));
	return () => window.clearTimeout(timer);
});

function submit(id: string, action: Action): SubmitFunction {
	return ({ cancel }) => {
		if (pending[id]) {
			cancel();
			return;
		}
		pending[id] = action;
		return async ({ update, result, action: target }) => {
			// A lost reply can follow a committed check. Keep controls locked until
			// the current detail page reloads, even at a fragment URL.
			if (action === "retryPair" && result.type === "error") {
				if (location.pathname === target.pathname) location.reload();
				else delete pending[id];
				return;
			}
			try {
				await update({ navigate: false, refreshAll: true });
			} finally {
				delete pending[id];
			}
			// The download button is gone once the job is armed; keep keyboard focus on its status.
			if (action === "download" || action === "preview") {
				await tick();
				document.getElementById(`job-${id}-library`)?.focus();
			} else if (action === "leave" || action === "remove" || action === "retryPair") {
				await tick();
				document.getElementById(`job-${id}`)?.focus();
			}
		};
	};
}
</script>

<svelte:head><title>{data.selected ? "Jobs" : data.title} · Siluet</title></svelte:head>

{#snippet jobAction(
	id: string,
	action: Action,
	label: string,
	held = false,
	revision?: string,
	position?: number,
	signature?: string,
)}
	<form method="POST" action={`?/${action}`} use:enhance={submit(id, action)}>
		<input type="hidden" name="id" value={id}>
		{#if position}
			<input type="hidden" name="position" value={position}>
		{/if}
		{#if signature}
			<input type="hidden" name="signature" value={signature}>
		{:else if revision}
			<input type="hidden" name="revision" value={revision}>
		{/if}
		<button
			class={styles.button}
			disabled={!!pending[id] || held}
			type="submit"
			name={action === "remove" ? "confirm" : undefined}
			value={action === "remove" ? "retry" : undefined}
		>
			{label}
		</button>
	</form>
{/snippet}

{#snippet prompt(id: string)}
	{#if prompts}
		{#key prompts.revision}
			<JobPrompt {id} view={prompts} onmissing={promptGone} />
		{/key}
	{/if}
{/snippet}

{#snippet reportLink(id: string)}
	<a
		class={styles.link}
		href="/settings/diagnostics?job={encodeURIComponent(id)}&report=latest"
		data-sveltekit-preload-data="off"
		>Report problem</a
	>
{/snippet}

{#snippet runAgain(id: string, title: string, eligible: boolean, slot?: number)}
	{@const studio = prompts?.studios && Object.hasOwn(prompts.studios, id) && prompts.studios[id]}
	{#if studio && !unavailableClaims.has(id) && eligible}
		<a
			class={styles.link}
			aria-describedby={title}
			href={`/${studio}?from=${encodeURIComponent(id)}${slot === undefined ? "" : `&slot=${slot}`}`}
			data-sveltekit-preload-data="off"
			>Run again</a
		>
	{/if}
{/snippet}

{#snippet thumbnails(images: (typeof data)["rows"][number]["thumbnails"])}
	{#if images?.length}
		<div class={styles.thumbnails}>
			{#each images as { jobId, mime, caption, revision } (revision ? jobId + revision : jobId)}
				{@const href = `/gallery/${encodeURIComponent(jobId)}`}
				{@const notice = previewNotice[jobId]}
				{@const events = {
					failed: (missing: boolean) =>
						(previewNotice[jobId] =
							missing && mime !== "video/mp4"
								? caption
									? "File missing"
									: "File unavailable"
								: "Preview unavailable"),
					deferred: (value: boolean) =>
						(previewNotice[jobId] = value ? "Focus or hover to preview" : ""),
				}}
				<a
					{href}
					title={notice}
					aria-label={`View saved result ${shortJobId(jobId)}${notice ? ` · ${notice}` : ""}`}
				>
					{#if mime === "video/mp4"}
						<VideoTile {href} poster={data.posters.includes(jobId)} {events} />
					{:else}
						<img
							alt=""
							decoding="async"
							{@attach privateSource(`${href}/thumbnail`, "image/webp", "thumbnail", events)}
						>
						{#if notice}
							<span aria-hidden="true">…</span>
						{/if}
					{/if}
				</a>
				{#if caption}
					<span class={styles.meta}>{notice || caption}</span>
				{/if}
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet links(items: (typeof data)["links"])}
	{#if items.length}
		<div class={styles.actions}>
			{#each items as item (item.href)}
				<a class={styles.link} href={item.href}>{item.label}</a>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet jobRow(id: string, row?: (typeof data)["rows"][number])}
	{#if data.views[id]}
		{@const view = data.views[id]}
		{@const saved = view.saved}
		{@const originals = view.pairOriginals ?? view.originals}
		{@const hasReport = data.reports?.includes(id)}

		{@const upload =
			view.jobState === "submitting"
				? (uploads.get(view.file?.slots[0]?.assignment?.batch ?? id) ??
					(overflow ? data.uploads?.[id] : undefined))
				: undefined}
		<article class={styles.job} aria-labelledby={`job-${id}-title`} id={`job-${id}`} tabindex="-1">
			<header>
				<div class={styles.header}>
					<svelte:element
						this={view.batchId ? "h4" : "h2"}
						class={styles.heading}
						id={`job-${id}-title`}
					>
						{#if row?.href && row.title}
							<a href={row.href}>{row.title} · {view.title}</a>
						{:else}
							{view.title}
						{/if}
					</svelte:element>
					<span class={styles.state} data-state={view.jobState}>{view.state}</span>
				</div>
				<p class={styles.meta}>{view.meta}</p>
				{#if row?.description}
					<p class={styles.meta}>{row.description}</p>
				{/if}
			</header>
			{@render thumbnails(row?.thumbnails)}
			{#if !view.batchId}
				{#if row?.showPrompt}
					{@render prompt(id)}
				{/if}
				{@render runAgain(id, `job-${id}-title`, view.canRunAgain)}
			{/if}
			{#if view.continuation === "available"}
				<a
					class={styles.link}
					aria-describedby={`job-${id}-title`}
					href={`/image?continue=${encodeURIComponent(id)}`}
					data-sveltekit-preload-data="off"
					>Continue</a
				>
			{:else if view.continuation === "pending"}
				<p class={styles.note}>
					A follow-up check is pending or was interrupted. Continue is unavailable.
				</p>
			{/if}
			{#each view.inputLines as line}
				<p class={styles.meta}>{line}</p>
			{/each}
			{#each view.notes as note}
				<p class={styles.note}>{note}</p>
			{/each}
			{#if view.file}
				<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit role when list markers are hidden. -->
				<ul class={styles.slots} role="list" aria-label="File uploads">
					{#each view.file.slots as slot (slot.position)}
						{@const progress = fileSlotProgress(slot, upload, data.now)}
						{@const label = fileSlotLabel(slot, view.provider, progress)}
						<li>
							{label}
							{#if slot.assignment}
								{@const c = slot.assignment}
								<a
									class={styles.link}
									href={`/jobs/batch/${encodeURIComponent(c.batch)}?copies=${c.file}.${c.copy - 1}&uses=${c.file}.${c.copy}#copy-${c.file}.${c.copy}`}
								>
									Copy {c.copy} · {c.used ? "used" : "assigned"} · Shared attempts
								</a>
							{/if}
							{#if progress}
								<ActivityProgress item={progress} {label} />
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if view.filePhase === "waiting"}
				{@render jobAction(id, "leave", "Leave the line")}
			{/if}
			<dl class={styles.billing} aria-label="Billing">
				{#each view.billing as entry}
					<div>
						<dt>{entry.label}</dt>
						<dd>
							{entry.value}
							{#each entry.notes ?? [] as note}
								<p class={styles.meta}>{note}</p>
							{/each}
						</dd>
					</div>
				{/each}
			</dl>
			{#if view.library}
				<p
					class={styles.library}
					id={`job-${id}-library`}
					tabindex="-1"
					data-library={view.libraryState}
				>
					{view.library}
				</p>
			{/if}
			{#if originals && data.fileCopy}
				<JobOriginals
					copy={data.fileCopy}
					{id}
					files={originals}
					pending={!!pending[id]}
					remove={view.originals && submit(id, "remove")}
					{refreshHistory}
				/>
			{/if}
			{#if view.resultLinks && data.fileCopy}
				<JobResultLinks
					disclosure={data.fileCopy.link}
					{id}
					files={view.resultLinks}
					now={data.now}
				/>
			{/if}
			{#if view.setCounts}
				<p class={styles.meta}>{view.setCounts}</p>
			{/if}
			{#if view.positions}
				<ol class={styles.positions} aria-label="Images by position">
					{#each Object.entries(view.positions) as [position, label] (position)}
						<li>Image {position}: {label}</li>
					{/each}
				</ol>
			{/if}
			{#if (row?.href && !row.title) || hasReport || saved || view.actions.length || view.review}
				<div class={styles.actions}>
					{#if hasReport}
						{@render reportLink(id)}
					{/if}
					{#if saved}
						<a class={styles.link} href={`/gallery/${encodeURIComponent(id)}`}
							>Open saved {saved}</a
						>
						{#if data.retrying[id]}
							<p class={styles.note}>Retrying the missing images.</p>
						{/if}
					{/if}
					{#each view.actions as button (button.position ?? button.action)}
						{@render jobAction(
							id,
							button.action,
							button.action === "refresh" && pending[id] === button.action
								? "Checking…"
								: button.label,
							button.held,
							button.revision,
							button.position,
							button.signature,
						)}
					{/each}
					{#if view.review}
						<a class={styles.link} href={view.review}>Review a new request</a>
					{/if}
					{#if row?.href && !row.title}
						<a class={styles.link} href={row.href} aria-describedby={`job-${id}-title`}>View job</a>
					{/if}
				</div>
			{/if}
			{#if form && form.id === id && form.message}
				<p role="status" class={styles.note}>{form.message}</p>
			{/if}
		</article>
	{/if}
{/snippet}

<div>
	<h1>{data.selected ? "Jobs" : data.title}</h1>
	<div
		class={shell.screenReaderText}
		role="log"
		aria-label="Job updates"
		aria-live="polite"
		aria-relevant="additions"
	>
		{#key updates}
			{#if updates.length}
				<span>{updates.join(" ")}</span>
			{/if}
		{/key}
	</div>
	{#if data.selected}
		<p class={styles.intro}>
			Track image and video requests. Siluet saves completed results to Gallery automatically.
		</p>
		<nav class={styles.filters} aria-label="Filter jobs">
			{#each filters as [value, label] (value)}
				<a
					class={styles.filter}
					href={value === "all" ? "/jobs" : `/jobs?filter=${value}`}
					aria-current={value === data.selected ? "true" : undefined}
				>
					{label}
				</a>
			{/each}
		</nav>
	{/if}
	{#if data.selected || data.summary}
		<p class={styles.meta}>{data.selected ? data.title : data.summary}</p>
	{/if}
	{@render links(data.links)}
	<div class={styles.list}>
		{#each data.rows as row (row.id)}
			{#if row.batch}
				{@const batch = row.batch}
				<section class={styles.job} id={`job-${batch.id}`} aria-label="Image batch" tabindex="-1">
					<h2 class={styles.heading} id={`job-${batch.id}-title`}>
						{batch.title}
					</h2>
					<p class={styles.meta}>{row.description}</p>
					{@render thumbnails(row.thumbnails)}
					{@render prompt(batch.id)}
					{#each batch.lines as line}
						<p>{line}</p>
					{/each}
					{#if data.reports?.includes(batch.id)}
						<div class={styles.actions}>{@render reportLink(batch.id)}</div>
					{/if}
					{#each batch.requests as request (request.slot)}
						<section aria-label={`Request ${request.slot}`}>
							<h3 id={`job-${batch.id}-request-${request.slot}`}>
								{request.title}
							</h3>
							<p>{request.usage}</p>
							{@render runAgain(
								batch.id,
								`job-${batch.id}-title job-${batch.id}-request-${request.slot}`,
								request.canRunAgain,
								request.slot,
							)}
							{#each request.attempts as id (id)}
								{@render jobRow(id)}
							{/each}
						</section>
					{/each}
				</section>
			{:else if row.job}
				{@render jobRow(row.job, row)}
			{:else}
				<article class={styles.job} id={`job-${row.id}`} tabindex="-1">
					<h2 class={styles.heading}><a href={row.href}>{row.title}</a></h2>
					<p class={styles.meta}>{row.description}</p>
					{@render thumbnails(row.thumbnails)}
				</article>
			{/if}
		{/each}
		{#if !data.rows.length && data.selected === "all" && !data.links.length}
			<div class={styles.job}>
				<h2 class={styles.heading}>No jobs yet</h2>
				<p class={styles.note}>Queue a reviewed image or video to follow its progress here.</p>
				<div class={styles.actions}>
					<a class={styles.link} href="/image">Open Image Studio</a>
					<a class={styles.link} href="/video">Open Video Studio</a>
				</div>
			</div>
		{:else if !data.rows.length && data.selected}
			<p class={styles.job}>No jobs match this filter.</p>
		{/if}
	</div>
	{#if data.copies.length}
		<h2 class={styles.uploads} id="uploads">Shared uploads</h2>
		<div class={styles.list}>
			{#each data.copies as copy (copy.id)}
				<section id={copy.id} class={styles.job} tabindex="-1">
					<h3 class={styles.heading}>{copy.title}</h3>
					<p class={styles.meta}>{copy.description}</p>
					{@render links(copy.links)}
				</section>
			{/each}
		</div>
	{/if}
</div>
