import type { ResultMetadata } from "#lib/server/db/job-result-links.ts";
import { exportNote } from "#lib/server/services/gallery/export-note.ts";
import {
	capturedPositions,
	type Original,
	originalStatus,
	verifiedOriginal,
} from "#lib/server/services/gallery/original-status.ts";
import { sentAttemptLimit } from "#lib/shared/activity/activity.ts";
import { memberReasonText } from "#lib/shared/gallery/image-set.ts";
import { layerOperation } from "#lib/shared/gallery/positioned-layers.ts";
import { priceCopy } from "#lib/shared/image-studio/price-copy.ts";
import { sentNoun } from "#lib/shared/image-studio/references.ts";
import { quotedCredits, reviewPriceReason } from "#lib/shared/image-studio/review-price.ts";
import type { CopySummary, GroupTotals } from "#lib/shared/jobs/history.ts";
import { jobSuffix } from "#lib/shared/jobs/short-id.ts";
import { isHailuoModel } from "#lib/shared/media-catalog/hailuo.ts";
import { pickerToken } from "#lib/shared/media-catalog/picker-row.ts";
import { isViduFrameJob } from "#lib/shared/media-catalog/vidu-frames.ts";
import { toapisPriceScope } from "#lib/shared/pricing/toapis-estimate.ts";
import { canRunAgain } from "#lib/shared/prompts/run-again.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { toapisWanFrame } from "#lib/shared/video-studio/wan-frames.ts";
import { fileCountLabel } from "./file-state";
import {
	announcementLabel,
	announcementUpdate,
	type Job,
	jobUpdate,
	libraryText,
	outcomeLabels,
	stateText,
	stopReasons,
	walletReasons,
} from "./presentation";

export type Link = { href: string; label: string };
type Group = Awaited<ReturnType<App.Locals["studio"]["jobs"]["overview"]>>["items"][number];

const clock = new Intl.DateTimeFormat("en", {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	timeZone: "UTC",
});
const date = (time: number) => `${clock.format(time)} UTC`;
const join = (parts: (string | undefined | false | null)[]) => parts.filter(Boolean).join(" · ");

/** Dispatch facts change only when Jobs reloads, like each attempt's billing lines. */
export function dispatchView(batch: Extract<Group, { type: "dispatch" }>["dispatch"]) {
	const { id, provider, reason, requests, retryLimit, quote, counts, wallet, settlement } = batch;
	const lines = [
		`${requests.length} requests · ${retryLimit} extra attempts per request`,
		reason
			? stopReasons[reason]
			: `Dispatch authorized until ${new Date(batch.deadline).toUTCString()}`,
		`Accepted initial estimate · ${quote.status === "known" ? `${quote.batch} credits` : "Unknown"}`,
	];
	if (reason)
		lines.push(
			`${counts.successful} successful · ${counts.failed} failed · ${counts.rejected} rejected · ${counts.uncertain} uncertain · ${counts.unsent} unsent · ${counts.pending} pending · ${counts.paused} paused`,
		);
	if (wallet) {
		const movement =
			wallet.status === "observed"
				? `${wallet.delta} credits (${wallet.before} at ${new Date(wallet.beforeAt).toUTCString()}, ${wallet.after} at ${new Date(wallet.afterAt).toUTCString()}). Top-ups, reservations and other account activity can affect this balance.`
				: `Unavailable. ${walletReasons[wallet.reason]}`;
		lines.push(`Account balance movement · ${movement}`);
	}
	if (settlement)
		lines.push(
			settlement.credits === null
				? "Total unknown"
				: `${settlement.complete ? "Confirmed total" : "Total unknown · known subtotal"} · ${settlement.credits} credits · $${settlement.usd} USD`,
		);
	const limit = 1 + retryLimit;
	return {
		id,
		title: `Seedream 5.5 batch · ${providerNames[provider]}`,
		lines,
		requests: requests.map(({ slot, attempts, outcome, used }) => ({
			slot,
			attempts: attempts.map((job) => job.id),
			canRunAgain: canRunAgain(outcome),
			title: `Request ${slot} · ${outcomeLabels[outcome]}`,
			usage: `${used} of ${limit} attempts used${reason && used < limit ? " · remaining attempts skipped" : ""}`,
		})),
	};
}

export function batchSummary({ counts, cost }: GroupTotals) {
	const { credits, subtotal, maximum, unknownUploads, basis } = cost;
	const amount =
		credits === null
			? subtotal
				? "Cost unknown"
				: "No recorded charge"
			: join([
					subtotal && "Total unknown · known subtotal",
					`${maximum ? "at most " : ""}${credits} credits`,
					basis === "part-estimate" ? "part estimate" : basis,
				]);
	return join([
		...Object.entries(counts)
			.filter(([, n]) => n)
			.map(([phase, n]) => `${n} ${phase}`),
		amount,
		!!unknownUploads &&
			`${unknownUploads} upload${unknownUploads === 1 ? "" : "s"} at unknown cost`,
	]);
}

// Link-only edits store the operation but may have no count or slot labels.
function inputSummary(job: Job) {
	if (job.file || job.frames || job.references)
		return join([
			!job.file && job.frames?.join(" · "),
			job.references?.join(" · "),
			job.file && fileCountLabel(job.file),
		]);
	switch (job.operation) {
		case "reference-image-edit":
			return "Image references";
		case "image-translation":
		case "image-background-removal":
		case "image-layer-decomposition":
			return "Source image";
		case "video-edit":
			return "Source clip";
		case "first-frame-to-video":
			return "Starting frame";
		case "first-and-last-frame-to-video":
			return "Starting frame · Ending frame";
		case "sequential-image-set":
			// A series can include optional links whose presence was not recorded.
			return "Prompt";
	}
}

export function groupDescription(group: Group) {
	if (group.type !== "dispatch" && group.total === 1) return batchSummary(group);
	const parts = [date(group.started), batchSummary(group)];
	if (group.type !== "dispatch" && group.total > 1) {
		const job = group.anchor;
		parts.unshift(
			providerNames[job.provider],
			job.modelDisplay.operation ?? (job.video ? "video" : "image"),
			job.file ? fileCountLabel(job.file) : (inputSummary(job) ?? "Text"),
		);
	}
	return join(parts);
}
const reasons = {
	expired: "the previous copy expired",
	unreadable: "the provider could not read the previous copy",
	"first-use": "the previous copy was for one job only",
	failed: "the previous upload failed",
	cancelled: "the previous upload was cancelled",
};
export function copyDetails(
	record: CopySummary & { positions: number[]; assigned: number; used: number },
	key: string,
	links: Link[],
) {
	const {
		file,
		copy,
		positions,
		outcome,
		attempts,
		uncertain,
		retriesUsed,
		replacement,
		retired,
		assigned,
		used,
	} = record;
	return {
		id: `copy-${key}`,
		title: `File ${file} · Copy ${copy}`,
		links,
		description: join([
			`Staged in Siluet for ${positions.length === 1 ? "position" : "positions"} ${positions.join(", ")}`,
			`Provider upload ${outcome}`,
			`${attempts} of ${sentAttemptLimit} attempts sent`,
			`${retriesUsed} ${retriesUsed === 1 ? "retry" : "retries"} used`,
			record.firstTryAt != null && `First attempt ${date(record.firstTryAt)}`,
			record.settledAt != null && `Ended ${date(record.settledAt)}`,
			record.expiresAt != null && `Provider expiry ${date(record.expiresAt)}`,
			replacement && `Replaced copy ${copy - 1} because ${reasons[replacement]}`,
			retired && `Retired (${retired === "first-use" ? "one job only" : retired})`,
			!!uncertain &&
				`${uncertain} uncertain attempt${uncertain === 1 ? " may have left a copy" : "s may each have left a copy"}`,
			`Assigned to ${assigned}, used by ${used}`,
		]),
	};
}

function billing(job: Job, provider: string) {
	const { quote, billing, wallet } = job;
	const fallback =
		job.provider === "toapis" &&
		!toapisWanFrame(job) &&
		!isViduFrameJob(job) &&
		!isHailuoModel(job.model);
	const rows: { label: string; value: string; notes?: string[] }[] = [];
	const notes = [];
	if (job.filePhase && job.provider === "toapis")
		notes.push("Upload cost unknown. Upload settlement timing is unknown.");
	if (fallback) notes.push("Fallback pricing unknown.");
	const rate = quote.status === "unknown" ? quote.advertisedUnitRate : undefined;
	const delivered = rate?.unit === "delivered-image";
	if (delivered)
		notes.push(
			`ToAPIs guide · ${rate.source.url} · Feed collected ${rate.sourceDate.slice(0, 10)} · Expires ${date(Date.parse(rate.expiresAt))}`,
			...toapisPriceScope(job.model),
		);
	rows.push({
		label: join([
			job.filePhase
				? `Accepted ${sentNoun(job.file?.sources, job.video)} estimate`
				: "Accepted estimate",
			fallback && "standard route",
		]),
		value:
			quote.status === "known" || quote.status === "maximum"
				? `${quotedCredits(quote, provider)} (rates dated ${quote.sourceDate.slice(0, 10)})`
				: `${delivered ? "Total unknown." : "Unknown."} ${reviewPriceReason(quote, priceCopy) ?? ""}`,
		notes,
	});
	const reported = "Provider-reported task credits";
	if (billing?.status === "reported")
		rows.push({
			label: reported,
			value: `${billing.credits} ${provider} credits. Settlement unverified.`,
		});
	else if (billing?.status === "pending")
		rows.push({ label: "Provider billing", value: "Pending" });
	else if (billing?.status === "settled" || billing?.status === "refunded")
		rows.push({
			label: billing.status === "refunded" ? "Confirmed refund" : "Settled charge",
			value:
				join([
					billing.credits != null && `${billing.credits} ${provider} credits`,
					billing.usd != null && `$${billing.usd} USD`,
				]) || "Amount unknown",
		});
	else
		rows.push({ label: job.provider === "poyo" ? reported : "Settled charge", value: "Unknown" });
	if (billing?.totalTokens !== undefined)
		rows.push({
			label: "Provider-reported usage",
			value: `${billing.totalTokens.toLocaleString("en-US")} total tokens`,
		});
	if (wallet && !job.batchId)
		rows.push({
			label: "Account-wide wallet change",
			value:
				wallet.status === "observed"
					? `${wallet.delta} credits (${wallet.before} before, ${wallet.after} after).`
					: `Unavailable. ${walletReasons[wallet.reason]}`,
			notes:
				wallet.status === "observed"
					? ["Top-ups, reservations and other account activity can affect this balance."]
					: [],
		});
	return rows;
}

type PairJobs = NonNullable<
	Awaited<ReturnType<NonNullable<App.Locals["studio"]["gallery"]["pairDetail"]>>>
>["jobs"];

function pairFiles(members: PairJobs, notes: string[]) {
	const files: ReturnType<typeof originalFile>[] = [];
	for (const member of members) {
		const { position } = member;
		const label = position === 1 ? "Video" : "Last frame";
		if ("revision" in member) {
			const result = originalStatus({
				available: true,
				classification: member.status === "verifying" ? "pending" : member.status,
				reason: "reason" in member ? (member.reason ?? null) : null,
			});
			const replacement = member.status === "damaged" && member.replacement;
			files.push({
				position,
				revision: member.revision,
				kind: position === 1 ? "video" : "image",
				size: member.size,
				available: true,
				status: join([
					label,
					result,
					replacement &&
						(replacement === "active" ? "Replacement in progress" : "Replacement queued"),
				]),
			});
			continue;
		}
		if (member.status === "missing") {
			notes.push(position === 2 ? "Last frame not returned." : "Video not returned.");
			continue;
		}
		const message = {
			queued: "Waiting to download",
			active: "Downloading",
			unavailable: "File missing",
			changed: "Local file changed",
			unchecked: "Could not check the local file",
			failed:
				member.status === "failed" && member.reason === "expired"
					? "Download window expired"
					: member.status === "failed" && member.reason === "disk"
						? "Insufficient disk space"
						: "Download failed",
			"result-unsupported": "Unsupported provider result",
		}[member.status];
		notes.push(join([label, message]));
	}
	return files.length ? files : undefined;
}

function originalFile(file: Original) {
	const { position, revision, kind, size, available } = file;
	return { position, revision, kind, size, available, status: originalStatus(file) };
}

type JobButton = {
	position?: 1 | 2;
	signature?: string;
	action: "retryPair" | "download" | "lookup" | "missing" | "preview" | "refresh" | "remove";
	label: string;
	held?: boolean;
	revision?: string;
};

// Recovery and status use the same snapshot as the notes above the buttons.
function jobActions(job: Job, cooldown: boolean, retryRemoval: boolean, retrying: boolean) {
	const actions: JobButton[] = [];
	if (job.library === "saved") {
		if (!retrying && job.missingRetryable)
			actions.push({ action: "missing", label: "Retry missing positions" });
	} else if (retryRemoval) actions.push({ action: "remove", label: "Retry removal" });
	else if (job.retryPreview)
		actions.push({ action: "preview", label: "Retry preview", revision: job.previewRevision });
	else if (job.retryable)
		actions.push({
			action: "download",
			label:
				job.library === "failed" || job.library === "paused" ? "Retry download" : "Download again",
			held: job.library === "paused" && cooldown,
		});
	if (job.canRefresh) actions.push({ action: "refresh", label: "Refresh status", held: cooldown });
	if (job.canLookup && (job.state === "unknown" || (job.video && job.state === "unsent")))
		actions.push({ action: "lookup", label: "Check submission", held: cooldown });
	return actions;
}

function readCooldown(job: Job, now: number) {
	return job.nextReadAt && job.nextReadAt > now ? job.nextReadAt : null;
}

/** The fixed words beside a job's originals and provider links. */
export const fileCopy = {
	warning: `Unverified or damaged files may be unsafe to open. Export only files you trust. ${exportNote}`,
	removal:
		"This deletes every original and preview for this job and stops saving. The job and any provider links remain. You may not be able to download the files again.",
	link: "Anyone with this link may get the file. Paste it into a browser to view it. The destination sees your visit. Your clipboard and browser history may keep the link.",
};

export function jobDetails(
	job: Job,
	{
		now,
		saving,
		originals = [],
		links,
		members,
		pairSaved,
		layerCount,
		detail,
		retryRemoval,
	}: {
		now: number;
		saving?: { saved: number; requested: number };
		originals?: Original[];
		links?: ResultMetadata[];
		members?: PairJobs;
		pairSaved?: boolean;
		layerCount?: number;
		detail: boolean;
		retryRemoval: boolean;
	},
) {
	const {
		modelDisplay,
		operationLabel,
		createdAt,
		taskId,
		batchId,
		file,
		video,
		expiresAt,
		tracking,
		checksResumeAt,
		submitAfter,
	} = job;
	const provider = providerNames[job.provider];
	const cooldown = readCooldown(job, now);
	const notes: string[] = [];
	const layers = job.operation === layerOperation;
	const completed = detail && taskId && job.state === "completed";
	const files: ResultMetadata[] = links?.length
		? links
		: [{ position: 1, role: "primary", state: "unavailable", deadline: 0, kind: "retention" }];
	const closed = files[0].windowClosed;
	const multiple = !!job.set || files.some((file) => file.position > 1);
	// The only second position on an authorized video result is its last frame.
	const pair = !!members || (video && files.some((file) => file.position === 2));
	if (pair && files.some((file) => file.role === "alternate" && file.state === "available"))
		notes.push("Use an alternate link only if the primary link is missing or does not work.");
	function localStatus(position: number) {
		if (job.library === "removed") return "Removed";
		const original = originals.find((file) => file.position === position);
		if (original && !original.available) return "File missing";
		if (job.library === "saved") {
			const published = layers
				? layerCount !== undefined && position <= layerCount + 1
				: job.set
					? job.set.members.some(
							(member) => member.position === position && member.state === "saved",
						)
					: position === 1;
			if (published) return "Saved";
		}
		if (original) return originalStatus(original);
		return job.library === "unavailable" ? "File missing" : "Preview unavailable";
	}
	const resultLinks = completed
		? files
				.map(({ position, role, state, deadline, kind, revision }) => ({
					revision,
					position,
					role,
					state,
					deadline,
					kind,
					local: role === "primary" && !closed && !pair ? localStatus(position) : undefined,
					label: closed
						? "All files"
						: layers
							? position === 1
								? "Base image"
								: `Layer ${position - 1}`
							: video
								? position === 2
									? "Last frame"
									: "Video"
								: multiple
									? `Image ${position}`
									: "Image",
				}))
				.sort(
					(a, b) =>
						a.position - b.position ||
						Number(a.role === "alternate") - Number(b.role === "alternate"),
				)
		: undefined;
	if (job.inputUnverified)
		notes.push(
			`Siluet cannot verify the submitted addresses, so provider links and downloads are unavailable. Check ${provider} history with task ID ${taskId}.`,
		);
	else if (resultLinks?.some((file) => file.state !== "available"))
		notes.push(
			`${job.canRefresh && !job.extensionClosed && !closed ? "Refresh status checks for a new link without downloading the file. " : ""}If a link is unavailable, check ${provider} history with task ID ${taskId}.`,
		);
	const available = originals.filter((file) => file.available).length;
	const summary =
		originals.length === 1 && !layers
			? originalStatus(originals[0])
			: available
				? `${available} original${available === 1 ? "" : "s"} saved`
				: "Files unavailable";
	// A lone capture may be the first member of a set whose manifest is still pending.
	const captured = layers || video ? undefined : capturedPositions(originals);
	// Detail already lists the captured files. Show a separate list there only
	// when the published set also has gaps to explain.
	let positions = detail || originals.length === 1 ? undefined : captured;
	if (job.set?.members.some((member) => member.state !== "saved")) {
		positions = Object.fromEntries(
			job.set.members.map((member) => [
				member.position,
				captured?.[member.position] ??
					(member.state === "saved"
						? "saved"
						: `${member.state} · ${memberReasonText[member.reason]}`),
			]),
		);
	}
	const library = members
		? job.library === "expired"
			? "Provider link expired"
			: ""
		: retryRemoval
			? "File removal incomplete"
			: originals.length && job.library !== "saved"
				? summary
				: (job.inputUnverified || job.withheldLink) && job.library === "unsupported"
					? "Not saved"
					: libraryText(job, saving);
	if (job.previewRevision)
		notes.push("Retry the preview from the saved original. No download is needed.");
	else if (job.retryPreview)
		notes.push("Free space and retry the preview from the saved original. No download is needed.");
	else if (job.diskFull)
		notes.push(
			job.retryable || job.missingRetryable
				? "Free space and retry while the provider still has the result."
				: "Insufficient disk space.",
		);
	if (
		job.message &&
		!(originals.length && job.library === "unsupported" && (layers || job.unsupportedImageResult))
	)
		notes.push(
			(!job.extensionClosed && tracking === "paused" && job.library !== "paused"
				? "Tracking paused. "
				: "") + job.message,
		);
	if (job.library === "paused" && job.retryable)
		notes.push("Retry download checks the task again and resumes saving if possible.");
	if (originals.length) {
		// A partial set can keep more originals than it has Gallery previews.
		if (job.library === "saved") notes.push(summary);
		if (layers)
			notes.push("Individual files only. Gallery needs the complete verified composition.");
		if (originals.some((file) => file.available && file.classification === "damaged"))
			notes.push(
				"Siluet keeps the damaged file until a verified replacement is saved or you remove it.",
			);
		if (job.library === "failed" && !job.diskFull) notes.push("Download failed.");
		if (job.library === "expired" || job.linksExpired || (expiresAt !== null && expiresAt <= now))
			notes.push(
				layers
					? "The Gallery download window has expired. You can still export available originals."
					: "The provider result has expired. You can still export available originals.",
			);
		if (!detail) notes.push("Open the job to manage its originals.");
	}
	if (
		!job.extensionClosed &&
		job.filePhase &&
		["unknown", "rejected", "failed", "unsent"].includes(job.state)
	) {
		const one = file?.slots.length === 1;
		notes.push(
			file?.slots.some((slot) => slot.assignment)
				? "Review a new request to try again. Review shows which uploads it can reuse and which may incur new charges."
				: `To try again, attach the ${one ? "file" : "files"} and review a new request. Queue will upload ${one ? "it" : "them"} and can incur ${job.provider === "toapis" ? "upload and " : ""}${sentNoun(file?.sources, video)} charges.`,
		);
	}
	if (tracking === "resting" && checksResumeAt)
		notes.push(
			`Not finished yet. Checking again at ${date(checksResumeAt)}.${job.canRefresh && !cooldown ? " Refresh status to check now." : ""}`,
		);
	else if (tracking === "manual")
		notes.push(
			(job.trackingEnd === "retention"
				? "Automatic checks stopped because the provider’s result window ended."
				: job.trackingEnd === "expiry" && expiresAt !== null
					? `Automatic checks stopped at the provider-reported expiry ${date(expiresAt)}.`
					: "Automatic checks have ended.") +
				(job.canRefresh ? " Refresh status to check the same task." : ""),
		);
	if (
		["waiting", "saving", "failed", "needs-key", "paused"].includes(job.library) &&
		expiresAt !== null &&
		(!originals.length || expiresAt > now)
	)
		notes.push(
			layers
				? `Gallery download window ends ${date(expiresAt)}.`
				: `Provider result expires ${date(expiresAt)}.`,
		);
	else if (job.library === "failed" && job.retryable)
		notes.push(
			(job.provider === "poyo"
				? "Poyo.ai documents a 3-day result window after creation."
				: "ToAPIs documents a 30-day result window.") +
				" Retry download while the result is available.",
		);
	if (submitAfter && submitAfter > now)
		notes.push(`Next submission available after ${date(submitAfter)}.`);
	if (cooldown && (job.canRefresh || job.canLookup || tracking === "automatic"))
		notes.push(
			`${job.canLookup && !job.canRefresh ? "Check submission" : "Refresh status"} available ${date(cooldown)}.`,
		);
	return {
		title: batchId
			? `Attempt ${job.attempt}`
			: join([modelDisplay.name, provider, jobSuffix(job.id)]),
		state: stateText(job),
		update: members || originals.length || retryRemoval ? library : jobUpdate(job),
		retryRemoval,
		resultLinks,
		library,
		captured,
		// Complete sets omit the originals lookup. Their saved members already passed verification.
		published:
			job.library === "saved" && job.set && job.set.saved === job.set.requested
				? verifiedOriginal
				: undefined,
		positions,
		setCounts:
			job.set &&
			`Requested ${job.set.requested} · delivered ${job.set.delivered} · ${captured ? "in Gallery" : "saved"} ${job.set.saved}`,
		originals: detail && !members && originals.length ? originals.map(originalFile) : undefined,
		saved: members
			? pairSaved
				? "result"
				: null
			: job.library === "saved"
				? video
					? "video"
					: job.set
						? "images"
						: "image"
				: null,
		pairOriginals: detail && members ? pairFiles(members, notes) : undefined,
		billing: billing(job, provider),
		notes,
		meta: join([
			job.operation && (modelDisplay.operation ?? operationLabel),
			`Created ${date(createdAt)}`,
			taskId && !job.inputUnverified && (batchId || file) && `Task ${taskId}`,
		]),
		inputs: inputSummary(job) ?? "",
		review:
			!job.extensionClosed && (job.state === "unknown" || (video && job.state === "unsent"))
				? video
					? `/video?model=${encodeURIComponent(modelDisplay.operation ? job.model : pickerToken(job))}`
					: "/image"
				: null,
	};
}

export function jobView(
	job: Job,
	{ inputs, retryRemoval, update, captured, published, ...details }: ReturnType<typeof jobDetails>,
	now: number,
	retrying: boolean,
	continuation?: "available" | "pending",
) {
	const { batchId, file } = job;
	const inputLines = inputs ? [inputs] : [];
	if (job.progress != null) inputLines.push(`${job.progress}% complete`);
	return {
		...details,
		label: announcementLabel(job),
		batchId,
		jobState: job.state,
		canRunAgain: !job.extensionClosed && canRunAgain(job.state),
		...(continuation && { continuation }),
		libraryState: job.library,
		file,
		provider: job.provider,
		filePhase: job.extensionClosed && job.filePhase === "waiting" ? undefined : job.filePhase,
		update: announcementUpdate(job, { update, captured, published }),
		actions: jobActions(job, readCooldown(job, now) !== null, retryRemoval, retrying),
		inputLines,
	};
}
