import {
	excludedLinkOutcome,
	type ImageJob,
	returnedInputOutcome,
	type SaveHold,
	unverifiedLinkOutcome,
} from "../../db/image-job-store";
import {
	blockWanRedirects,
	comparesFiles,
	redirectExclusions,
	tracksRedirects,
} from "../../db/job-result-links";
import type { RuntimeInstallation } from "../../db/runtime-installation";

/** Save ends here: the result is, or leads to, one of the job's inputs. */
export class WithheldLink extends Error {
	constructor(
		/** `failed` leaves Retry download, because the provider may still offer another link. */
		readonly hold: Extract<SaveHold, "failed" | "unsupported">,
		readonly outcome: string,
	) {
		super("withheld-link");
	}
}

type Compare = (url: string) => boolean;

// Why a redirect was refused, while its exclusion could not be stored. Jobs then closes every link
// of the job, and the next try can still explain itself. Every Save path on this storage shares it.
const reasons = new WeakMap<RuntimeInstallation["use"], Map<string, WithheldLink>>();

/**
 * What Save may request for a job that records redirect exclusions. Jobs hides an address that led
 * to an input, by the operation's own comparison. The primary, its backup and every hop answer to
 * the same record, whether the link came from the first read, a recovery read or Retry download.
 */
export function guardedLinks(installation: RuntimeInstallation) {
	const unstored = reasons.get(installation.use) ?? new Map<string, WithheldLink>();
	reasons.set(installation.use, unstored);

	async function guard(job: ImageJob, output: Compare, submittedFile?: Compare, primary?: string) {
		const exclusions = await redirectExclusions(installation, job);
		if (!exclusions)
			throw unstored.get(job.id) ?? new WithheldLink("unsupported", unverifiedLinkOutcome);
		// A confirmed match ends Save where a clip or sound could come back as the result.
		const final = comparesFiles(job);
		let returned = false;
		let ended: WithheldLink | undefined;
		const withheld = () =>
			new WithheldLink(
				final ? "unsupported" : "failed",
				returned ? returnedInputOutcome : excludedLinkOutcome,
			);
		const distinctOutput = (url: string) => {
			const excluded = exclusions.excludes(url);
			returned = !!submittedFile?.(url) || exclusions.returned(url);
			return !excluded && output(url);
		};
		return {
			distinctOutput,
			async onInputRedirect(chain: readonly string[], role: "primary" | "alternate" = "primary") {
				const refusal = withheld();
				const closed = new WithheldLink("unsupported", refusal.outcome);
				unstored.set(job.id, closed);
				await blockWanRedirects(
					installation,
					job,
					chain,
					role,
					returned,
					role === "alternate" ? primary : undefined,
				);
				unstored.delete(job.id);
				// Once stored, a primary that leads to an input ends this Save. A backup leaves the
				// primary to be tried again. Nothing is left if storing it closed the job's links.
				const open = await redirectExclusions(installation, job);
				if (!open) ended = closed;
				else if (role === "primary") ended = refusal;
			},
			/** Why the primary cannot be requested, or null. A plain echo keeps its own refusal. */
			refuses(url: string) {
				const allowed = distinctOutput(url);
				return !allowed && (returned || exclusions.excludes(url)) ? withheld() : null;
			},
			/** The reason a finished transfer attempt ended Save, over the transport's own error. */
			ended: () => ended,
		};
	}

	/**
	 * Why nothing was left to save on a job whose links led to an input. Any other keeps no reason. A
	 * returned file explains the failure only of the delivery it came with.
	 */
	async function failureReason(job: ImageJob, delivery?: { url: string; fallback: string | null }) {
		if (!tracksRedirects(job)) return;
		// The record can still be unwritable. Then this process knows why.
		const exclusions = await redirectExclusions(installation, job).catch(() => undefined);
		if (!exclusions) return unstored.get(job.id)?.outcome;
		// A backup in this delivery speaks for itself. Without one, the primary's earlier backup does.
		if (
			delivery &&
			(delivery.fallback
				? exclusions.returned(delivery.fallback)
				: exclusions.returnedBackup(delivery.url))
		)
			return returnedInputOutcome;
		return exclusions.recorded ? excludedLinkOutcome : undefined;
	}
	return { guard, failureReason };
}
