<script lang="ts">
import { onMount, tick } from "svelte";
import VideoTile from "#lib/components/gallery/VideoTile.svelte";
import JobPrompt from "#lib/components/jobs/JobPrompt.svelte";
import { privateSource } from "#lib/components/media/private-media.ts";
import ActivityProgress from "#lib/components/workspace/ActivityProgress.svelte";
import { shell } from "#lib/components/workspace/studio-shell-styles.ts";
import {
	type Activity,
	recentJobEndingKey,
	type UploadActivity,
} from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { memberReasonText } from "#lib/shared/gallery/image-set.ts";
import { advancePromptRead, promptReadGeneration } from "#lib/shared/prompts/jobs-read.ts";
import { subscribePromptNotices } from "#lib/shared/prompts/notices.ts";
import { canRunAgain } from "#lib/shared/prompts/run-again.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { enhance, type SubmitFunction } from "$app/forms";
import { invalidate } from "$app/navigation";
import type { PageProps } from "./$types";
import { fileSlotLabel, fileSlotProgress } from "./file-state.ts";
import { styles } from "./jobs-styles.ts";
import {
	active,
	filters,
	type Job,
	type JobUpdate,
	jobAnnouncement,
	outcomeLabels,
	stopReasons,
	walletReasons,
} from "./presentation.ts";

// A Jobs response from a server predating support reports omits reports for both jobs and batches.
let { data, form }: Pick<PageProps, "data" | "form"> = $props();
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

type Action = "refresh" | "download" | "lookup" | "missing" | "leave";
let pending = $state<Record<string, Action | undefined>>({});
const jobs = $derived([
	...data.jobs,
	...data.batches.flatMap((batch) => batch.requests.flatMap((request) => request.attempts)),
]);
const activityStates = $derived(
	new Map<string, string | null>([
		...data.batches.map(({ id, reason }) => [id, reason ? "stopped" : null] as const),
		...jobs.map(({ id, activityEnding }) => [id, activityEnding] as const),
	]),
);
const historyPollMs = 2000;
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
	const changes = new Set<string>();
	if (activity && historyDelay > historyPollMs) {
		function compare(id: string, state: string) {
			const previous = activityStates.get(id);
			if (previous !== state) changes.add(`${id}:${previous}:${state}`);
		}
		for (const item of activity.items) {
			if ("dispatch" in item && !activityStates.has(item.dispatch)) compare(item.dispatch, "open");
			for (const job of "members" in item ? item.members : [item])
				compare(job.job, `${job.phase}:${job.since}`);
		}
		for (const ending of activity.recent) {
			if (ending.phase === "stopped") compare(ending.dispatch, ending.phase);
			else compare(ending.job, recentJobEndingKey(ending));
		}
	}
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
	for (const job of jobs) {
		const text = data.views[job.id].update;
		if (!text) continue;
		const update = { text, set: job.library === "saved" ? job.set : undefined };
		next.set(job.id, update);
		// The initial history is the baseline. Subsequent reads can include new attempts.
		if (!previousUpdates) continue;
		const message = jobAnnouncement(job, update, previousUpdates.get(job.id));
		if (message) messages.push(message);
	}
	previousUpdates = next;
	if (messages.length) updates = messages;
});

// This reloads local history. Only the server schedules provider status reads.
const historyDelay = $derived.by(() => {
	const { now } = data;
	let delay =
		data.polling || data.batches.some((batch) => !batch.reason) ? historyPollMs : Infinity;
	if (data.checksResumeAt !== null)
		delay = Math.min(delay, Math.max(0, data.checksResumeAt - now) + 50);
	for (const job of jobs) {
		// Automatic Save has no read schedule of its own here; check its local progress.
		if (active(job, !!data.retrying[job.id])) delay = Math.min(delay, historyPollMs);
		// A provider hold and the next span's start each reload when they arrive.
		for (const at of [job.nextReadAt, job.checksResumeAt])
			if (at && at > now) delay = Math.min(delay, at - now + 50);
		// Reload when a cooldown ends so its line disappears.
		if (job.submitAfter && job.submitAfter > now)
			delay = Math.min(delay, job.submitAfter - now + 50);
	}
	return delay;
});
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
		return async ({ update }) => {
			try {
				await update({ navigate: false, refreshAll: true });
			} finally {
				delete pending[id];
			}
			// The download button is gone once the job is armed; keep keyboard focus on its status.
			if (action === "download") {
				await tick();
				document.getElementById(`job-${id}-library`)?.focus();
			} else if (action === "leave") {
				await tick();
				document.getElementById(`job-${id}`)?.focus();
			}
		};
	};
}
</script>

<svelte:head><title>{data.selected ? "Jobs" : data.title} · Siluet</title></svelte:head>

{#snippet jobAction(id: string, action: Action, label: string, held = false)}
	<form method="POST" action={`?/${action}`} use:enhance={submit(id, action)}>
		<input type="hidden" name="id" value={id}>
		<button class={styles.button} disabled={!!pending[id] || held} type="submit">{label}</button>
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

{#snippet runAgain(id: string, title: string, state: string, slot?: number)}
	{@const studio = prompts?.studios && Object.hasOwn(prompts.studios, id) && prompts.studios[id]}
	{#if studio && !unavailableClaims.has(id) && canRunAgain(state)}
		<a
			class={styles.link}
			aria-describedby={title}
			href={`/${studio}?from=${encodeURIComponent(id)}${slot === undefined ? "" : `&slot=${slot}`}`}
			data-sveltekit-preload-data="off"
			>Run again</a
		>
	{/if}
{/snippet}

{#snippet thumbnails(images: PageProps["data"]["rows"][number]["thumbnails"])}
	{#if images?.length}
		<div class={styles.thumbnails}>
			{#each images as { jobId, mime } (jobId)}
				{@const href = `/gallery/${encodeURIComponent(jobId)}`}
				{@const notice = previewNotice[jobId]}
				<a
					{href}
					title={notice}
					aria-label={`View saved result ${jobId.slice(0, 8)}${notice ? ` · ${notice}` : ""}`}
				>
					{#if mime === "video/mp4"}
						<VideoTile {href} poster={data.posters.includes(jobId)} />
					{:else}
						<img
							alt=""
							decoding="async"
							{@attach privateSource(`${href}/thumbnail`, "image/webp", "thumbnail", {
								failed: (missing) =>
									(previewNotice[jobId] = missing ? "File unavailable" : "Preview unavailable"),
								deferred: (value) =>
									(previewNotice[jobId] = value ? "Focus or hover to preview" : ""),
							})}
						>
						{#if notice}
							<span aria-hidden="true">…</span>
						{/if}
					{/if}
				</a>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet links(items: PageProps["data"]["links"])}
	{#if items.length}
		<div class={styles.actions}>
			{#each items as item (item.href)}
				<a class={styles.link} href={item.href}>{item.label}</a>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet jobRow(job: Job, row?: PageProps["data"]["rows"][number])}
	{#if job}
		{@const view = data.views[job.id]}
		{@const saved = job.library === "saved"}
		{@const hasReport = data.reports?.includes(job.id)}

		{@const cooldown = job.nextReadAt && job.nextReadAt > data.now ? job.nextReadAt : null}
		{@const upload =
			job.state === "submitting"
				? (uploads.get(job.file?.slots[0]?.assignment?.batch ?? job.id) ??
					(overflow ? data.uploads?.[job.id] : undefined))
				: undefined}
		<article
			class={styles.job}
			aria-labelledby={`job-${job.id}-title`}
			id={`job-${job.id}`}
			tabindex="-1"
		>
			<header>
				<div class={styles.header}>
					<svelte:element
						this={job.batchId ? "h4" : "h2"}
						class={styles.heading}
						id={`job-${job.id}-title`}
					>
						{#if row?.href && row.title}
							<a href={row.href}>{row.title} · {view.title}</a>
						{:else}
							{view.title}
						{/if}
					</svelte:element>
					<span class={styles.state} data-state={job.state}>{view.state}</span>
				</div>
				<p class={styles.meta}>{view.meta}</p>
				{#if row?.description}
					<p class={styles.meta}>{row.description}</p>
				{/if}
			</header>
			{@render thumbnails(row?.thumbnails)}
			{#if !job.batchId &&
				(job.operation !== "image-background-removal" ||
					(prompts && Object.hasOwn(prompts.previews, job.id)))}
				{@render prompt(job.id)}
			{/if}
			{#if !job.batchId}
				{@render runAgain(job.id, `job-${job.id}-title`, job.state)}
			{/if}
			{#if view.inputs}
				<p class={styles.meta}>{view.inputs}</p>
			{/if}
			{#if job.progress != null}
				<p class={styles.meta}>{job.progress}% complete</p>
			{/if}
			{#each view.notes as note}
				<p class={styles.note}>{note}</p>
			{/each}
			{#if job.file}
				<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit role when list markers are hidden. -->
				<ul class={styles.slots} role="list" aria-label="File uploads">
					{#each job.file.slots as slot (slot.position)}
						{@const progress = fileSlotProgress(slot, upload, data.now)}
						{@const label = fileSlotLabel(slot, job.provider, progress)}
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
			{#if job.filePhase === "waiting"}
				{@render jobAction(job.id, "leave", "Leave the line")}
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
			{#if job.library !== "none"}
				<p
					class={styles.library}
					id={`job-${job.id}-library`}
					tabindex="-1"
					data-library={job.library}
				>
					{view.library}
				</p>
			{/if}
			{#if job.set}
				<p class={styles.meta}>
					Requested {job.set.requested} · delivered {job.set.delivered} · saved {job.set.saved}
				</p>
				{#if job.set.members.some((member) => member.state !== "saved")}
					<ol class={styles.positions} aria-label="Images by position">
						{#each job.set.members as member (member.position)}
							<li>
								Image {member.position}:
								{member.state === "saved"
									? "saved"
									: `${member.state} · ${memberReasonText[member.reason]}`}
							</li>
						{/each}
					</ol>
				{/if}
			{/if}
			{#if (row?.href && !row.title) ||
				hasReport ||
				saved ||
				job.retryable ||
				job.canRefresh ||
				job.state === "unknown" ||
				(job.video && job.state === "unsent")}
				<div class={styles.actions}>
					{#if hasReport}
						{@render reportLink(job.id)}
					{/if}
					{#if saved}
						<a class={styles.link} href={`/gallery/${encodeURIComponent(job.id)}`}
							>Open saved {job.video ? "video" : job.set ? "images" : "image"}</a
						>
						{#if data.retrying[job.id]}
							<p class={styles.note}>Retrying the missing images.</p>
						{:else if job.missingRetryable}
							{@render jobAction(job.id, "missing", "Retry missing positions")}
						{/if}
					{:else if job.retryable}
						{@render jobAction(
							job.id,
							"download",
							job.library === "failed" ? "Retry download" : "Download again",
							job.library === "paused" && cooldown !== null,
						)}
					{/if}
					{#if job.canRefresh}
						{@render jobAction(
							job.id,
							"refresh",
							pending[job.id] === "refresh" ? "Checking…" : "Refresh status",
							cooldown !== null,
						)}
					{/if}
					{#if job.state === "unknown" || (job.video && job.state === "unsent")}
						{#if job.canLookup}
							{@render jobAction(job.id, "lookup", "Check submission", cooldown !== null)}
						{/if}
						<a class={styles.link} href={view.review ?? "/image"}>Review a new request</a>
					{/if}
					{#if row?.href && !row.title}
						<a class={styles.link} href={row.href} aria-describedby={`job-${job.id}-title`}
							>View job</a
						>
					{/if}
				</div>
			{/if}
			{#if form && form.id === job.id && form.message}
				<p role="status" class={styles.note}>{form.message}</p>
			{/if}
		</article>
	{/if}
{/snippet}

<div class={styles.page}>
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
						Seedream 5.5 batch · {providerNames[batch.provider]}
					</h2>
					<p class={styles.meta}>{row.description}</p>
					{@render thumbnails(row.thumbnails)}
					{@render prompt(batch.id)}
					<p>{batch.requests.length} requests · {batch.retryLimit} extra attempts per request</p>
					<p>
						{batch.reason ? stopReasons[batch.reason] : "Dispatch authorized until"}
						{#if !batch.reason}
							{new Date(batch.deadline).toUTCString()}
						{/if}
					</p>
					<p>
						Accepted initial estimate ·
						{batch.quote.status === "known" ? `${batch.quote.batch} credits` : "Unknown"}
					</p>
					{#if batch.reason}
						<p>
							{batch.counts.successful} successful · {batch.counts.failed} failed ·
							{batch.counts.rejected} rejected · {batch.counts.uncertain} uncertain ·
							{batch.counts.unsent} unsent · {batch.counts.pending} pending ·
							{batch.counts.paused} paused
						</p>
					{/if}
					{#if batch.wallet}
						<p>
							Account balance movement ·
							{#if batch.wallet.status === "observed"}
								{batch.wallet.delta} credits ({batch.wallet.before} at
								{new Date(batch.wallet.beforeAt).toUTCString()}, {batch.wallet.after} at
								{new Date(batch.wallet.afterAt).toUTCString()}). Top-ups, reservations and other
								account activity can affect this balance.
							{:else}
								Unavailable. {walletReasons[batch.wallet.reason]}
							{/if}
						</p>
					{/if}
					{#if batch.settlement}
						<p>
							{#if batch.settlement.credits === null}
								Total unknown
							{:else}
								{batch.settlement.complete ? "Confirmed total" : "Total unknown · known subtotal"} ·
								{batch.settlement.credits} credits · ${batch.settlement.usd} USD
							{/if}
						</p>
					{/if}
					{#if data.reports?.includes(batch.id)}
						<div class={styles.actions}>{@render reportLink(batch.id)}</div>
					{/if}
					{#each batch.requests as request (request.slot)}
						<section aria-label={`Request ${request.slot}`}>
							<h3 id={`job-${batch.id}-request-${request.slot}`}>
								Request {request.slot} · {outcomeLabels[request.outcome]}
							</h3>
							<p>
								{request.used} of {1 + batch.retryLimit} attempts used{batch.reason &&
								request.used < 1 + batch.retryLimit
									? " · remaining attempts skipped"
									: ""}
							</p>
							{@render runAgain(
								batch.id,
								`job-${batch.id}-title job-${batch.id}-request-${request.slot}`,
								request.outcome,
								request.slot,
							)}
							{#each request.attempts as job (job.id)}
								{@render jobRow(job)}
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
