<script lang="ts">
import { onMount, tick } from "svelte";
import JobPrompt from "#lib/components/jobs/JobPrompt.svelte";
import ActivityProgress from "#lib/components/workspace/ActivityProgress.svelte";
import { shell } from "#lib/components/workspace/studio-shell-styles.ts";
import {
	type Activity,
	recentJobEndingKey,
	type UploadActivity,
} from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { memberReasonText } from "#lib/shared/gallery/image-set.ts";
import { quotedCredits, reviewPriceReason } from "#lib/shared/image-studio/review-price.ts";
import { seedreamProviderNames } from "#lib/shared/image-studio/seedream-options.ts";
import { pickerToken } from "#lib/shared/media-catalog/picker-row.ts";
import { advancePromptRead, promptReadGeneration } from "#lib/shared/prompts/jobs-read.ts";
import { subscribePromptNotices } from "#lib/shared/prompts/notices.ts";
import { canRunAgain } from "#lib/shared/prompts/run-again.ts";
import { toapisWanFrame } from "#lib/shared/video-studio/wan-frames.ts";
import { enhance, type SubmitFunction } from "$app/forms";
import { invalidate } from "$app/navigation";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import { fileCountLabel, fileSlotLabel, fileSlotProgress } from "./file-state.ts";
import { styles } from "./jobs-styles.ts";
import {
	active,
	filters,
	type Job,
	type JobUpdate,
	jobAnnouncement,
	jobUpdate,
	libraryText,
	matchesFilter,
	outcomeLabels,
	stateText,
	stopReasons,
} from "./presentation.ts";

// A Jobs response from a server predating support reports omits reports for both jobs and batches.
let { data, form }: PageProps = $props();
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
const selected = $derived(
	filters.find(([value]) => value === page.url.searchParams.get("filter"))?.[0] ?? "all",
);
const rows = $derived(
	[
		...data.batches.map((batch) => ({ id: batch.id, createdAt: batch.createdAt, batch })),
		...data.jobs.map((job) => ({ id: job.id, createdAt: job.createdAt, job })),
	].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)),
);
const visibleRows = $derived(rows.filter((row) => matchesFilter(row, selected, data.retrying)));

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
		for (const item of activity.items) if ("files" in item) files.set(item.job, item);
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
			for (const job of "dispatch" in item ? item.members : [item])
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
		const text = jobUpdate(job);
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

const walletReasons = {
	missing: "A balance reading is missing.",
	overlap: "Other jobs may have overlapped this attempt.",
	uncertain: "The submission outcome is uncertain.",
	"upload-uncertain": "An upload attempt had an uncertain outcome.",
};
const clock = new Intl.DateTimeFormat("en", {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	timeZone: "UTC",
});

// This reloads local history. Only the server schedules provider status reads.
const historyDelay = $derived.by(() => {
	const { now } = data;
	let delay = data.batches.some((batch) => !batch.reason) ? historyPollMs : Infinity;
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

<svelte:head><title>Jobs · Siluet</title></svelte:head>

{#snippet date(time: number)}
	<time datetime={new Date(time).toISOString()}>{clock.format(time)} UTC</time>
{/snippet}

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
		href="/settings/diagnostics?job={id}&report=latest"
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

{#snippet jobRow(job: Job)}
	{#if job}
		{@const operation = job.modelDisplay.operation}
		{@const fallback = job.provider === "toapis" && !toapisWanFrame(job)}
		{@const provider = seedreamProviderNames[job.provider]}
		{@const saved = job.library === "saved"}
		{@const hasReport = data.reports?.includes(job.id)}
		{@const unsaved = ["waiting", "saving", "failed", "needs-key", "paused"].includes(job.library)}
		{@const cooldown = job.nextReadAt && job.nextReadAt > data.now ? job.nextReadAt : null}
		{@const upload =
			job.state === "submitting"
				? (uploads.get(job.id) ?? (overflow ? data.uploads?.[job.id] : undefined))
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
						{job.batchId ? `Attempt ${job.attempt}` : `${job.modelDisplay.name} · ${provider}`}
					</svelte:element>
					<span class={styles.state} data-state={job.state}>{stateText(job)}</span>
				</div>
				<p class={styles.meta}>
					{#if job.operation && (operation || job.operationLabel)}
						{operation ?? job.operationLabel} ·
					{/if}
					Created {@render date(job.createdAt)}
					{job.taskId && (job.batchId || job.file) ? ` · Task ${job.taskId}` : ""}
				</p>
			</header>
			{#if !job.batchId &&
				(job.operation !== "image-background-removal" ||
					(prompts && Object.hasOwn(prompts.previews, job.id)))}
				{@render prompt(job.id)}
			{/if}
			{#if !job.batchId}
				{@render runAgain(job.id, `job-${job.id}-title`, job.state)}
			{/if}
			{#if job.frames && !job.file}
				<!-- A link-frame job names its frames by role; their links never return (G8). A local-frame
				job names them in its file count instead (G8c). -->
				<p class={styles.meta}>{job.frames.join(" · ")}</p>
			{:else if job.references}
				<!-- A reference job names its references by position; their links never return (G8b). -->
				<p class={styles.meta}>{job.references.join(" · ")}</p>
			{/if}
			{#if job.progress != null}
				<p class={styles.meta}>{job.progress}% complete</p>
			{/if}
			{#if job.message}
				<p class={styles.note}>
					{job.tracking === "paused" ? "Tracking paused. " : ""}{job.message}
				</p>
			{/if}
			{#if job.file}
				<p class={styles.meta}>{fileCountLabel(job.file)}</p>
				<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit role when list markers are hidden. -->
				<ul class={styles.slots} role="list" aria-label="File uploads">
					{#each job.file.slots as slot (slot.position)}
						{@const progress = fileSlotProgress(slot, upload, data.now)}
						{@const label = fileSlotLabel(slot, job.provider, progress)}
						<li>
							{label}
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
			{#if job.filePhase &&
				(job.state === "unknown" ||
					job.state === "rejected" ||
					job.state === "failed" ||
					job.state === "unsent")}
				{@const oneFile = job.file?.slots.length === 1}
				<p class={styles.note}>
					To try again, attach the {oneFile ? "file" : "files"} and review a new request. Queue will
					upload {oneFile ? "it" : "them"} and can incur
					{job.provider === "toapis" ? "upload and " : ""}{job.video ? "video" : "edit"}
					charges.
				</p>
			{/if}
			{#if job.tracking === "resting" && job.checksResumeAt}
				<p class={styles.note}>
					Not finished yet. Checking again at
					{@render date(job.checksResumeAt)}.{#if job.canRefresh && !cooldown}
						{" "}Refresh status to check now.
					{/if}
				</p>
			{:else if job.tracking === "manual"}
				<p class={styles.note}>
					{#if job.trackingEnd === "retention"}
						Automatic checks stopped because the provider’s result window ended.
					{:else if job.trackingEnd === "expiry" && job.expiresAt !== null}
						Automatic checks stopped at the provider-reported expiry
						{@render date(job.expiresAt)}.
					{:else}
						Automatic checks have ended.
					{/if}
					{#if job.canRefresh}
						Refresh status to check the same task.
					{/if}
				</p>
			{/if}
			<dl class={styles.billing} aria-label="Billing">
				<div>
					<dt>
						{job.filePhase
							? job.video
								? "Accepted video estimate"
								: "Accepted edit estimate"
							: "Accepted estimate"}{fallback ? " · standard route" : ""}
					</dt>
					<dd>
						{#if job.quote.status === "known" || job.quote.status === "maximum"}
							{quotedCredits(job.quote, provider)}
							<span class={styles.meta}>(rates dated {job.quote.sourceDate.slice(0, 10)})</span>
						{:else}
							Unknown. {reviewPriceReason(job.quote)}
						{/if}
						{#if job.filePhase && job.provider === "toapis"}
							<p class={styles.meta}>Upload cost unknown. Upload settlement timing is unknown.</p>
						{/if}
						{#if fallback}
							<p class={styles.meta}>Fallback pricing unknown.</p>
						{/if}
					</dd>
				</div>
				<div>
					{#if job.billing?.status === "reported"}
						<dt>Provider-reported task credits</dt>
						<dd>{job.billing.credits} {provider} credits. Settlement unverified.</dd>
					{:else if job.billing?.status === "pending"}
						<dt>Provider billing</dt>
						<dd>Pending</dd>
					{:else if job.billing?.status === "settled" || job.billing?.status === "refunded"}
						<dt>{job.billing.status === "refunded" ? "Confirmed refund" : "Settled charge"}</dt>
						<dd>
							{#if job.billing.credits != null}
								{job.billing.credits} {provider} credits
							{/if}
							{#if job.billing.credits != null && job.billing.usd != null}
								·
							{/if}
							{#if job.billing.usd != null}
								${job.billing.usd} USD
							{/if}
							{#if job.billing.credits == null && job.billing.usd == null}
								Amount unknown
							{/if}
						</dd>
					{:else}
						<dt>
							{job.provider === "poyo" ? "Provider-reported task credits" : "Settled charge"}
						</dt>
						<dd>Unknown</dd>
					{/if}
				</div>
				{#if job.billing?.totalTokens !== undefined}
					<div>
						<dt>Provider-reported usage</dt>
						<dd>{job.billing.totalTokens.toLocaleString("en-US")} total tokens</dd>
					</div>
				{/if}
				{#if job.wallet && !job.batchId}
					<div>
						<dt>Account-wide wallet change</dt>
						<dd>
							{#if job.wallet.status === "observed"}
								{job.wallet.delta} credits ({job.wallet.before} before, {job.wallet.after} after).
								<p class={styles.meta}>
									Top-ups, reservations and other account activity can affect this balance.
								</p>
							{:else}
								Unavailable. {walletReasons[job.wallet.reason]}
							{/if}
						</dd>
					</div>
				{/if}
			</dl>
			{#if job.library !== "none"}
				<p
					class={styles.library}
					id={`job-${job.id}-library`}
					tabindex="-1"
					data-library={job.library}
				>
					{libraryText(job, data.saving[job.id])}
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
			{#if unsaved && job.expiresAt !== null}
				<p class={styles.note}>Provider result expires {@render date(job.expiresAt)}.</p>
			{:else if job.library === "failed" && job.retryable}
				<p class={styles.note}>
					{job.provider === "poyo"
						? "Poyo.ai documents a 3-day result window after creation."
						: "ToAPIs documents a 30-day result window."}
					Retry download while the result is available.
				</p>
			{/if}
			{#if job.submitAfter !== null && job.submitAfter > data.now}
				<p class={styles.meta}>Next submission available after {@render date(job.submitAfter)}.</p>
			{/if}
			{#if cooldown && (job.canRefresh || job.canLookup || job.tracking === "automatic")}
				<p class={styles.meta}>
					{job.canLookup && !job.canRefresh ? "Check submission" : "Refresh status"} available
					{@render date(cooldown)}.
				</p>
			{/if}
			{#if hasReport ||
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
						<a
							class={styles.link}
							href={job.video
								? `/video?model=${encodeURIComponent(operation ? job.model : pickerToken(job))}`
								: "/image"}
							>Review a new request</a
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
	<h1>Jobs</h1>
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
	<p class={styles.intro}>
		Track image and video requests. Siluet saves completed results to Gallery automatically.
	</p>
	<nav class={styles.filters} aria-label="Filter jobs">
		{#each filters as [value, label] (value)}
			<a
				class={styles.filter}
				href={value === "all" ? "/jobs" : `/jobs?filter=${value}`}
				aria-current={value === selected ? "true" : undefined}
			>
				{label}
			</a>
		{/each}
	</nav>
	<div class={styles.list}>
		{#each visibleRows as row (row.id)}
			{#if "batch" in row}
				{@const batch = row.batch}
				<section class={styles.job} id={`job-${batch.id}`} aria-label="Image batch" tabindex="-1">
					<h2 class={styles.heading} id={`job-${batch.id}-title`}>
						Seedream 5.5 batch · {seedreamProviderNames[batch.provider]}
					</h2>
					{@render prompt(batch.id)}
					<p>{batch.requests.length} requests · {batch.retryLimit} extra attempts per request</p>
					<p>
						{batch.reason ? stopReasons[batch.reason] : "Dispatch authorized until"}
						{#if !batch.reason}
							{@render date(batch.deadline)}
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
								{@render date(batch.wallet.beforeAt)}, {batch.wallet.after} at
								{@render date(batch.wallet.afterAt)}). Top-ups, reservations and other account
								activity can affect this balance.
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
			{:else}
				{@render jobRow(row.job)}
			{/if}
		{/each}
		{#if !rows.length}
			<div class={styles.job}>
				<h2 class={styles.heading}>No jobs yet</h2>
				<p class={styles.note}>Queue a reviewed image or video to follow its progress here.</p>
				<div class={styles.actions}>
					<a class={styles.link} href="/image">Open Image Studio</a>
					<a class={styles.link} href="/video">Open Video Studio</a>
				</div>
			</div>
		{:else if !visibleRows.length}
			<p class={styles.job}>No jobs match this filter.</p>
		{/if}
	</div>
</div>
