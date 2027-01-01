import type { JobSummary } from "#lib/core/contract.ts";
import type { MediaItem } from "#lib/core/media.ts";
import { amountText, priceText } from "#lib/core/price-text.ts";

const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export const timeText = (at: number) => moment.format(at);

const units = ["bytes", "KB", "MB", "GB"];
export function sizeText(bytes: number) {
	const step = Math.min(units.length - 1, bytes > 0 ? Math.floor(Math.log10(bytes) / 3) : 0);
	const value = bytes / 1000 ** step;
	return `${value.toLocaleString("en-US", { maximumFractionDigits: value < 10 && step ? 1 : 0 })} ${units[step]}`;
}

/** How long ago something happened, in its largest whole unit. */
export function ageText(from: number, now: number) {
	const minutes = Math.max(0, Math.floor((now - from) / 60_000));
	for (const [size, unit] of [
		[1440, "day"],
		[60, "hour"],
		[1, "minute"],
	] as const) {
		const count = Math.floor(minutes / size);
		if (count) return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
	}
	return "just now";
}

/** What a job, or a file of one, is called: its prompt if that was saved, or else its model. */
export const nameOf = ({ promptLine, title }: Pick<JobSummary, "promptLine" | "title">) =>
	promptLine ?? title;
/** When a job was sent, and its place among those sent with it. */
export const sentText = ({ createdAt, batch }: Pick<JobSummary, "createdAt" | "batch">) =>
	`${timeText(createdAt)}${batch.jobs > 1 ? `, job ${batch.position} of ${batch.jobs}` : ""}`;
/** Tells jobs with the same name apart, in a line of text. */
export const jobLabel = (job: Pick<JobSummary, "promptLine" | "title" | "createdAt" | "batch">) =>
	[...(job.promptLine ? [job.promptLine] : []), job.title, sentText(job)].join(", ");
/** Tells files with the same prompt apart. */
export const fileLabel = ({ promptLine }: Pick<JobSummary, "promptLine">, { name }: MediaItem) =>
	promptLine ? `${promptLine}, ${name}` : name;

/** The jobs that Siluet finishes before it locks. */
export function leavingText({ running, waiting }: { running: number; waiting: number }) {
	const jobs = (count: number) => `${count} ${count === 1 ? "job is" : "jobs are"}`;
	const wait = "waiting to be sent.";
	if (!running) return `${jobs(waiting)} ${wait}`;
	if (!waiting) return `${jobs(running)} running.`;
	return `${jobs(running)} running and ${waiting} ${waiting === 1 ? "is" : "are"} ${wait}`;
}

/** The estimate beside what the provider charged. */
export function costText({ estimate, charge, state, continues }: JobSummary) {
	const expected = estimate.known ? priceText(estimate, 1).toLowerCase() : "unknown";
	const actual = {
		settled:
			charge?.state === "settled" &&
			`Charged${continues ? " for the whole task" : ""}: ${amountText(charge.amount, charge.currency)}`,
		pending: "Charge not reported yet",
		unavailable: "The provider did not report the charge",
		none: state === "not-sent" ? "Nothing was charged" : "",
	}[charge?.state ?? "none"];
	return [`Estimate${continues ? " for this step" : ""}: ${expected}`, actual]
		.filter(Boolean)
		.join(". ");
}

/** What removing the job gives up that the user may still want. Then Siluet asks first. */
export function removalWarning({ state, provider }: JobSummary) {
	switch (state) {
		case "running":
			return `It may still finish at ${provider} and be charged. Siluet stops following it and does not save its files.`;
		case "not-saved":
			return "Siluet gives up any files that are not saved yet, and the links to its files.";
		case "uncertain":
			return "Siluet forgets that this job may have run and may have been charged.";
		case "needs-input":
			return "You can then not continue the task from here.";
	}
}

/** What the state means for the user, beyond its name and the provider's message. */
export function stateHelp({
	state,
	provider,
	files,
	message,
	paused,
}: Pick<JobSummary, "state" | "provider" | "message" | "paused"> &
	Partial<Pick<JobSummary, "files">>) {
	switch (state) {
		case "uncertain":
			return `The answer from ${provider} was lost, so this job may have run and may have been charged. Siluet will not send it again. Check your ${provider} account. If the job is not there, open this one and choose Edit draft.`;
		case "not-saved":
			return paused ? "" : "Some files are not saved yet. Siluet keeps trying.";
		case "not-sent":
			return message ? "" : "It stopped before anything reached the provider.";
		case "continued":
			return "Another job went on with this task.";
		case "done":
			return files?.length || message ? "" : `${provider} returned no file.`;
		case "needs-input":
			return message ? "" : `${provider} waits for something from you.`;
		default:
			return "";
	}
}
