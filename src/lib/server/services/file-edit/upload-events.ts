import { sentAttemptLimit } from "../../../shared/activity/activity";
import type { DetailValue } from "../../../shared/diagnostics/event";
import type { ProviderId } from "../../../shared/providers/connections";
import type { UploadFile } from "../../providers/file-upload";
import type { UploadFacts } from "../../providers/upload-post";
import { unsafeUploadText } from "../diagnostics/links";
import type { RecordInput } from "../diagnostics/redaction";
import { fileProviders } from "./file-providers";

export type UploadEventContext = {
	readonly id: string;
	readonly provider: ProviderId;
	readonly key: string;
	readonly model: string | null;
	readonly operation: string | null;
	readonly files: number;
	readonly record: (event: RecordInput) => void;
	/** Every URL the call holds, so diagnostics can hide it. */
	readonly urls: () => string[];
};

/** Response headers arrived, so the attempt has provider-derived fields to judge. */
const responded = (facts: UploadFacts) => facts.status !== null || facts.headers.has("cf-ray");

/** Redact the documented URL even from a receipt the job cannot use. */
function receiptUrls(provider: ProviderId, bytes: Uint8Array | null | undefined): string[] {
	if (!bytes?.length) return [];
	try {
		const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
		const value = fileProviders[provider].uploadPolicy.receiptUrl(body);
		if (typeof value !== "string") return [];
		new URL(value);
		return [value];
	} catch {
		return [];
	}
}

/** One recorder per file, shared across every attempt and the final dispatch verdict. */
export function createUploadEvents(
	ctx: UploadEventContext,
	file: { position: number; stage: UploadFile; endpoint: string | null; copy?: number },
	counts: () => { sent: number; retries: number },
) {
	const { id, provider, record } = ctx;
	const { position, stage, endpoint, copy } = file;
	const base = {
		position,
		...(copy !== undefined && { copy }),
		files: ctx.files,
		mime: stage.mime,
		bytes: stage.size,
	};
	// A provider can echo GIF metadata in any response field. Keep only the upload facts
	// Siluet records or classifies itself, in either preparation mode.
	const withholdGifResponse = stage.mime === "image/gif";

	/**
	 * SPEC-upload-activity §6: once a response for this file held a link or an escape, or was not
	 * read whole, every later event for the file withholds its provider fields and header request
	 * IDs too, and marks `providerTextWithheld`, whether or not it has a response of its own.
	 */
	let unsafe = false;
	/** Judge an attempt's response: a read that failed or stopped short may have cut a link. */
	const judge = (facts: UploadFacts) => {
		if (!unsafe && responded(facts))
			unsafe =
				withholdGifResponse ||
				!facts.body ||
				unsafeUploadText(new TextDecoder().decode(facts.body));
		return unsafe;
	};

	const event = (
		type: string,
		facts: UploadFacts | null,
		attempt: number | null,
		detail: Record<string, DetailValue | undefined>,
	) => {
		const { sent, retries } = counts();
		const kept: Record<string, DetailValue> = { ...base };
		for (const [name, value] of Object.entries({
			...(facts && {
				resolveMs: facts.resolveMs,
				firstPullMs: facts.firstPullMs,
				sendMs: facts.sendMs,
				receiptMs: facts.receiptMs,
				requestStartedAt: facts.requestStartedAt,
				timeoutKind: facts.timeoutKind,
				timeoutMs: facts.timeoutMs,
			}),
			...detail,
			// A terminal event counts the retries this file used.
			...((type === "upload.failed" || type === "upload.succeeded") && { retriesUsed: retries }),
		}))
			if (value !== undefined && value !== null) kept[name] = value;
		if (unsafe) kept.providerTextWithheld = true;
		const response = facts !== null && responded(facts);
		// A local read failure belongs in a support report only if a send remains uncertain.
		const local =
			(detail.reason === "body-read" || detail.reason === "stage-changed") &&
			detail.sent === false &&
			!sent;
		record({
			type,
			...(!local && { provider }),
			model: ctx.model,
			operation: ctx.operation,
			ids: { job: id, request: crypto.randomUUID() },
			attempt: attempt === null ? null : { n: attempt, of: sentAttemptLimit },
			http:
				endpoint && facts && facts.ms !== null && attempt !== null
					? { method: "POST", endpoint, status: facts.status, ms: facts.ms }
					: null,
			detail: kept,
			...(response && {
				response: withholdGifResponse
					? { withhold: true }
					: {
							headers: Object.fromEntries(facts.headers),
							contentType: facts.headers.get("content-type"),
							body: facts.body,
							...(unsafe && { withhold: true }),
						},
			}),
			// The attempt's own receipt URL is a known value too, whether or not the job can use it.
			sensitive: {
				credential: ctx.key,
				urls: [...ctx.urls(), ...(withholdGifResponse ? [] : receiptUrls(provider, facts?.body))],
			},
		});
	};

	return { judge, event };
}
