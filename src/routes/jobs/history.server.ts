import { error, type RequestEvent, redirect } from "@sveltejs/kit";
import { nanoOfficial } from "#lib/server/providers/toapis/image.ts";
import type { UploadActivity } from "#lib/shared/activity/activity.ts";
import {
	type HistoryCursor,
	type HistoryFilter,
	jobsDataHeader,
	jobsDataVersion,
} from "#lib/shared/jobs/history.ts";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import { listsFiles } from "./file-state";
import { historyPollMs } from "./history-refresh";
import { active, filters, type Job } from "./presentation";
import {
	batchSummary,
	copyDetails,
	dispatchView,
	fileCopy,
	groupDescription,
	jobDetails,
	jobView,
	type Link,
} from "./rows.server";

type Studio = App.Locals["studio"];
type Group = Awaited<ReturnType<Studio["jobs"]["overview"]>>["items"][number];
type Row = {
	id: string;
	href?: string;
	title?: string;
	description?: string;
	thumbnails?: (Group["thumbnails"][number] & { caption?: string; revision?: string | number })[];
	job?: Job;
	batch?: Extract<Group, { type: "dispatch" }>["dispatch"];
};
const jobUrl = (id: string) => `/jobs/${encodeURIComponent(id)}`;
const batchUrl = (id: string) => `/jobs/batch/${encodeURIComponent(id)}`;
function number(text: string | null, min = 0) {
	if (!text || !/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < min)
		error(400, "Invalid Jobs cursor.");
	return Number(text);
}
function pair(value: string, min = 0) {
	const parts = value.split(".");
	if (parts.length !== 2) error(400, "Invalid upload cursor.");
	return { file: number(parts[0], 1), copy: number(parts[1], min) };
}
function overviewUrl(
	filter: HistoryFilter,
	cursor?: HistoryCursor,
	position: "after" | "at" = "after",
) {
	const query = new URLSearchParams();
	if (filter !== "all") query.set("filter", filter);
	if (cursor) {
		query.set("started", String(cursor.started));
		query.set(position, cursor.id);
	}
	return query.size ? `/jobs?${query}` : "/jobs";
}
async function readPage(studio: Studio, params: RequestEvent["params"], search: URLSearchParams) {
	const { jobs } = studio;
	const rows: Row[] = [];
	const links: Link[] = [];
	const copies: ReturnType<typeof copyDetails>[] = [];
	let selected: HistoryFilter | null = null;
	let title = "";
	let summary = "";
	let polling = false;
	let nextRefresh: number | null = null;
	function schedule({
		counts,
		verifying,
		checksResumeAt,
		pausedSaveExpiresAt,
	}: Pick<Group, "counts" | "verifying" | "checksResumeAt" | "pausedSaveExpiresAt">) {
		const { queued, uploading, submitting, saving, tracking } = counts;
		polling ||= !!(verifying || queued || uploading || submitting || saving || tracking);
		for (const at of [checksResumeAt, pausedSaveExpiresAt])
			if (at != null) nextRefresh = Math.min(nextRefresh ?? at, at);
	}
	if (params.jobId) {
		const detail = await jobs.detail(params.jobId);
		if (!detail) {
			const anchor = await jobs.dispatchAnchor(params.jobId);
			if (!anchor) error(404, "Job not found.");
			redirect(307, `${overviewUrl("all", anchor, "at")}#job-${encodeURIComponent(params.jobId)}`);
		}
		const { job, draft } = detail;
		links.push({ href: "/jobs", label: "All jobs" });
		title = "Job";
		if (draft) {
			title = `Job ${draft.position} of ${draft.total}`;
			links.push({ href: batchUrl(draft.batch), label: "View batch" });
			if (draft.previous) links.push({ href: jobUrl(draft.previous), label: "Previous job" });
			if (draft.next) links.push({ href: jobUrl(draft.next), label: "Next job" });
		}
		rows.push({ id: job.id, job });
	} else if (params.batchId) {
		const id = params.batchId;
		const url = batchUrl(id);
		const uses = search.get("uses");
		const target = uses === null ? null : pair(uses, 1);
		const membersAfter = number(search.get("members") ?? "0");
		const copiesAfter = search.has("copies") ? pair(search.get("copies") ?? "") : undefined;
		const afterUse = number(search.get("afterUse") ?? "0");
		const batch = await jobs.batch(id, { membersAfter, copiesAfter });
		if (!batch) error(404, "Batch not found.");
		title = `Batch · ${batch.total} ${batch.total === 1 ? "job" : "jobs"}`;
		summary = batchSummary(batch);
		schedule(batch);
		links.push({ href: "/jobs", label: "All jobs" });
		const page = (member: number, copy: typeof copiesAfter | null = copiesAfter) => {
			const query = new URLSearchParams();
			if (member) query.set("members", String(member));
			if (copy) query.set("copies", `${copy.file}.${copy.copy}`);
			return query.size ? `${url}?${query}` : url;
		};
		if (membersAfter) links.push({ href: page(0), label: "First jobs" });
		if (batch.nextMember) links.push({ href: page(batch.nextMember), label: "Next jobs" });
		for (const { job, position } of batch.members)
			rows.push({ id: job.id, job, title: `Job ${position}`, href: jobUrl(job.id) });
		if (batch.totalCopies) {
			if (copiesAfter)
				links.push({ href: `${page(membersAfter, null)}#uploads`, label: "First uploads" });
			if (batch.nextCopy)
				links.push({
					href: `${page(membersAfter, batch.nextCopy)}#uploads`,
					label: "Next uploads",
				});
			for (const record of batch.copies) {
				const { file, copy } = record;
				const key = `${file}.${copy}`;
				const href = `${page(membersAfter)}${membersAfter || copiesAfter ? "&" : "?"}uses=${key}`;
				const anchor = `#copy-${key}`;
				const listing =
					target?.file === file && target.copy === copy
						? await jobs.copyUses({ batch: id, file, copy }, afterUse)
						: null;
				const usesLinks: Link[] = [];
				if (listing) {
					for (const member of listing.members)
						usesLinks.push({
							href: jobUrl(member.job),
							label: `Job ${member.position} · ${member.used ? "used" : "assigned"}`,
						});
					if (afterUse) usesLinks.push({ href: href + anchor, label: "First assignments" });
					if (listing.next)
						usesLinks.push({
							href: `${href}&afterUse=${listing.next}${anchor}`,
							label: "More assignments",
						});
				} else usesLinks.push({ href: href + anchor, label: "Show jobs" });
				copies.push(copyDetails(record, key, usesLinks));
			}
		}
	} else {
		selected = filters.find(([value]) => value === search.get("filter"))?.[0] ?? "all";
		const at = search.has("at");
		const id = search.get(at ? "at" : "after");
		if (
			(at && search.has("after")) ||
			(search.has("started") && !id) ||
			(id !== null && (!id || id.length > 128))
		)
			error(400, "Invalid Jobs cursor.");
		const cursor = id ? { started: number(search.get("started")), id } : null;
		const overview = await jobs.overview({
			filter: selected,
			...(at && cursor ? { at: cursor } : { after: cursor }),
		});
		title = `${overview.total} ${overview.total === 1 ? "result" : "results"}`;
		if (cursor) links.push({ href: overviewUrl(selected), label: "Newest jobs" });
		if (overview.next)
			links.push({ href: overviewUrl(selected, overview.next), label: "Older jobs" });
		for (const group of overview.items) {
			const { id, thumbnails } = group;
			const description = groupDescription(group);
			if (group.type === "dispatch") {
				rows.push({ id, batch: group.dispatch, description, thumbnails });
			} else if (group.total === 1) {
				const job = group.anchor;
				if (group.timedPairs) schedule(group);
				rows.push({ id: job.id, job, href: group.href, description, thumbnails });
			} else {
				schedule(group);
				rows.push({
					id,
					title: `${group.anchor.modelDisplay.name} · ${group.total} jobs`,
					href: group.href,
					description,
					thumbnails,
				});
			}
		}
	}
	return { rows, links, copies, title, summary, selected, polling, checksResumeAt: nextRefresh };
}

export async function loadJobs({
	locals: { studio, session },
	params = {},
	url,
	request,
	isDataRequest,
	depends,
}: Pick<RequestEvent, "locals" | "params" | "url" | "request" | "isDataRequest"> & {
	depends: (key: "studio:jobs") => void;
}) {
	depends("studio:jobs");
	const before = await studio.autoSave.missingRetries();
	const read = () => readPage(studio, params, (url ?? new URL(request.url)).searchParams);
	let page = await read();
	// Verify only media shown on this page. Re-read if Gallery recorded a missing file.
	const saved = new Set(
		page.rows.flatMap(
			(row) =>
				row.thumbnails?.map((t) => t.jobId) ?? (row.job?.library === "saved" ? [row.job.id] : []),
		),
	);
	let changed = false;
	const posters: string[] = [];
	const detail = params.jobId ? page.rows[0] : undefined;
	let layerCount: number | undefined;
	for (const id of saved) {
		const media = await studio.gallery.get(id, "tile");
		if (!media?.available) changed = true;
		else {
			if (media.poster) posters.push(id);
			if (detail?.job?.state === "completed" && detail.job.taskId && media.jobId === id) {
				// A set's cover can change when a missing position is repaired. Keep it
				// attached to the whole job, never to the first provider link.
				layerCount = media.layerCount;
				detail.thumbnails = [
					{
						jobId: id,
						mime: media.mime,
						revision: detail.job.activityEnding ?? media.savedAt,
						caption:
							media.mime === "video/mp4"
								? media.poster
									? "Video preview"
									: "Preview unavailable"
								: "Gallery cover",
					},
				];
			}
		}
	}
	if (changed) page = await read();
	const after = await studio.autoSave.missingRetries();
	const jobs = page.rows.flatMap((row) => (row.job ? [row.job] : []));
	const batches = page.rows.flatMap((row) => (row.batch ? [row.batch] : []));
	const all = [...jobs, ...batches.flatMap((batch) => batch.requests.flatMap((r) => r.attempts))];
	// Single page query, including dispatch attempts that have no separate detail page.
	const ids = all
		.filter(
			(job) =>
				job.state === "completed" &&
				job.library !== "removed" &&
				(job.library !== "saved" || (job.set && job.set.saved < job.set.requested)),
		)
		.map((job) => job.id);
	// Only detail pages and dispatch attempts expose file actions. Their data
	// contains positions and deadlines. A separate owner request reveals one URL.
	const completed = all.filter(
		(job) => (params.jobId || job.batchId) && job.taskId && job.state === "completed",
	);
	const results = completed.length
		? await studio.jobs.resultMetadata(completed.map((job) => job.id))
		: undefined;
	const originals = ids.length ? await studio.gallery.originals(ids) : [];
	const removed = all.filter((job) => job.library === "removed").map((job) => job.id);
	const pending = new Set(removed.length ? await studio.gallery.pendingRemovals(removed) : []);
	const byJob = Map.groupBy(originals, (file) => file.jobId);
	page.polling ||= originals.some((file) => file.available && file.classification === "pending");
	const retrying: Record<string, true> = {};
	const uploads: Record<string, UploadActivity> = {};
	const now = Date.now();
	let pairAction: { id: string; kind: "again" | "retry" } | undefined;
	const details: Record<string, ReturnType<typeof jobDetails>> = {};
	for (const job of all) {
		if (before.has(job.id) || after.has(job.id)) retrying[job.id] = true;
		const upload = job.state === "submitting" && studio.activity.uploadFor(job);
		if (upload) uploads[job.id] = upload;
		const pair =
			job.id === params.jobId && job.video && job.state === "completed"
				? await studio.gallery.pairDetail?.(job.id, request.signal)
				: null;
		if (pair) {
			pairAction = { id: job.id, kind: "retry" };
			page.polling ||= pair.jobs.some(
				(member) =>
					member.status === "queued" ||
					member.status === "active" ||
					member.status === "verifying" ||
					(member.status === "damaged" && !!member.replacement),
			);
		} else if (
			job.id === params.jobId &&
			job.video &&
			job.library === "removed" &&
			!pending.has(job.id)
		)
			pairAction = { id: job.id, kind: "again" };
		details[job.id] = jobDetails(job, {
			members: pair?.jobs,
			pairSaved: !!pair?.gallery,
			now,
			saving: studio.autoSave.progress(job.id) ?? undefined,
			originals: byJob.get(job.id),
			links: results?.get(job.id),
			layerCount,
			detail: !!params.jobId || !!job.batchId,
			retryRemoval: pending.has(job.id),
		});
	}
	const failures = all
		.filter(
			(job) =>
				["failed", "rejected", "unknown", "unsent"].includes(job.state) || job.library === "failed",
		)
		.map((j) => j.id);
	const candidates = failures.concat(batches.map((b) => b.id));
	let reports: string[] = [];
	if (candidates.length) {
		await studio.diagnostics.ready;
		reports = await studio.diagnostics.jobsWithReports(candidates).catch(() => []);
	}
	const claimIds = [...jobs, ...batches].map((j) => j.id);
	const prompts = await studio.prompts.previews(claimIds).catch(() => ({
		revision: null,
		state: "unavailable" as const,
		previews: {},
		studios: {} as Record<string, "image" | "video">,
	}));
	const again =
		session && pairAction?.kind === "again"
			? await studio.jobs.pairAgainOption?.(pairAction.id, session.digest)
			: undefined;
	const pairOptions =
		session && pairAction?.kind === "retry"
			? await studio.jobs.pairRetryOptions?.(pairAction.id, session.digest)
			: again
				? [again]
				: undefined;
	const pairRetries = pairOptions?.map((option) => {
		const { signature, delay, until } = option;
		const position = "position" in option ? option.position : undefined;
		const next =
			until && until <= 8640000000000000 ? ` Check again at ${new Date(until).toUTCString()}.` : "";
		const why =
			delay === "pending"
				? "Wait for the current check or download to finish."
				: delay === "clock"
					? "The studio clock moved back."
					: delay === "cooldown"
						? "The next task check is on hold."
						: "";
		return {
			position,
			signature,
			label: !position
				? "Download again"
				: position === 1
					? "Retry video download"
					: "Retry last frame download",
			note: [
				"positions" in option
					? option.positions.length === 2
						? "Check for the video and last frame."
						: option.positions[0] === 1
							? "Only the video is still in time."
							: "Only the last frame is still in time."
					: {
							disk: "Free disk space before retrying.",
							read: "The last task check failed.",
							destination: "The file could not be saved here.",
							"invalid-link": "The provider returned an unusable link.",
							"not-returned": "Check the existing task for a new link.",
							download: "The download failed.",
							damaged: "The damaged original stays available until a replacement is verified.",
						}[option.reason],
				why + next,
			]
				.filter(Boolean)
				.join(" "),
		};
	});
	const common = {
		posters,
		uploads,
		retrying,
		reports,
		now,
		prompts,
		promptRead: Number(request.headers.get(promptReadHeader)),
	};
	// A tab can invalidate studio:jobs across an upgrade. It still builds its own rows.
	if (isDataRequest && request.headers.get(jobsDataHeader) !== jobsDataVersion)
		return { ...page, ...common, jobs, batches, views: details };

	const activityStates = new Map<string, string | null>();
	let historyDelay = page.polling ? historyPollMs : Infinity;
	for (const option of pairOptions ?? []) {
		historyDelay = Math.min(historyDelay, Math.max(0, option.expiresAt - now) + 50);
		if (option.delay === "pending") historyDelay = Math.min(historyDelay, historyPollMs);
		if (option.until && option.until > now)
			historyDelay = Math.min(historyDelay, option.until - now + 50);
	}
	if (page.checksResumeAt !== null)
		historyDelay = Math.min(historyDelay, Math.max(0, page.checksResumeAt - now) + 50);
	for (const { id, reason } of batches) {
		activityStates.set(id, reason ? "stopped" : null);
		if (!reason) historyDelay = Math.min(historyDelay, historyPollMs);
	}
	const nanoIds = all
		.filter(
			(job) => job.state === "completed" && job.provider === "toapis" && job.model === nanoOfficial,
		)
		.map((job) => job.id);
	const targets = nanoIds.length
		? await studio.jobs.nanoTargets(nanoIds).catch(() => undefined)
		: undefined;
	const announcementIds: string[] = [];
	const views: Record<string, ReturnType<typeof jobView>> = {};
	for (const job of all) {
		activityStates.set(job.id, job.activityEnding);
		if (active(job, !!retrying[job.id])) historyDelay = Math.min(historyDelay, historyPollMs);
		// Refresh local history when a hold expires or automatic status checks resume.
		if (job.extensionClosed && job.library === "paused" && job.expiresAt !== null)
			historyDelay = Math.min(historyDelay, Math.max(0, job.expiresAt - now) + 50);
		for (const at of [job.nextReadAt, job.checksResumeAt, job.submitAfter])
			if (at && at > now) historyDelay = Math.min(historyDelay, at - now + 50);
		const target = targets?.get(job.id);
		if (target) historyDelay = Math.min(historyDelay, Math.max(0, target.cutoff - now) + 50);
		if (target?.checking) historyDelay = Math.min(historyDelay, historyPollMs);
		views[job.id] = jobView(
			job,
			details[job.id],
			now,
			!!retrying[job.id],
			target && (target.pending ? "pending" : "available"),
		);
		if (job.id === pairAction?.id)
			for (const { note, ...button } of pairRetries ?? []) {
				const view = views[job.id];
				view.actions.push({ ...button, action: "retryPair", held: !button.signature });
				view.notes.push(`${button.label} · ${note}`);
			}
		for (const file of views[job.id].resultLinks ?? [])
			if (file.state === "available")
				historyDelay = Math.min(historyDelay, Math.max(0, file.deadline - now) + 50);
		if (views[job.id].update.text || job.set) announcementIds.push(job.id);
	}
	// Rows reference the same job views that drive announcements, in the original poll order.
	const { rows, polling, checksResumeAt, ...navigation } = page;
	return {
		...navigation,
		rows: rows.map(({ job, batch, ...row }) => ({
			...row,
			job: job?.id,
			showPrompt:
				!!job &&
				job.operation !== "image-translation" &&
				(job.operation !== "image-background-removal" || Object.hasOwn(prompts.previews, job.id)),
			batch: batch && dispatchView(batch),
		})),
		activityStates,
		historyDelay,
		announcementIds,
		views,
		// A job's own page and the overview's inline attempts can list files.
		fileCopy: listsFiles(views) ? fileCopy : undefined,
		...common,
	};
}
