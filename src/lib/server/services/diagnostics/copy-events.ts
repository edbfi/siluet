import type { DiagnosticProvider } from "../../../shared/diagnostics/event";
import type { CopyKey } from "../../db/draft-batch";
import { uploadRole } from "../queue/contract";
import { unsafeUploadText } from "./links";
import type { RecordEvent } from "./recorder";
import { limits, type ProviderResponse } from "./redaction";

type Actor = {
	id: string;
	provider: DiagnosticProvider;
	model?: string | null;
	operation?: string | null;
	files?: number;
	contract?: string | null;
};

type Copy = Pick<CopyKey, "file" | "copy">;

/** Call once per committed reservation or cancellation, including cascades. */
export function recordCopyLine(
	record: RecordEvent,
	{ id, provider, model, operation, files, contract }: Actor,
	{ file, copy }: Copy,
	type: "upload.waiting" | "upload.failed",
) {
	record({
		type,
		provider,
		model,
		operation,
		ids: { job: id },
		attempt: null,
		http: null,
		detail: {
			...uploadRole(contract, file, null, operation),
			position: file,
			copy,
			...(files && { files }),
			...(type === "upload.waiting"
				? { wait: "line" }
				: { reason: "cancelled", outcome: "unsent", sent: false, retriesUsed: 0 }),
		},
	});
}

function unsafeResponse({ body, withhold }: ProviderResponse) {
	if (withhold || body == null || Buffer.byteLength(body) > limits.body) return true;
	return unsafeUploadText(typeof body === "string" ? body : new TextDecoder().decode(body));
}

/** Bind once at grant. Keep this sink for the copy through retries and
 * expiry, even if the initiating member stops. A replacement gets a new sink. */
export function copyRecorder(
	record: RecordEvent,
	{ id, provider, model, operation, files, contract }: Actor,
	{ file, copy }: Copy,
): RecordEvent {
	let withheld = false;
	return (event) => {
		const { detail, response } = event;
		if (
			detail?.providerTextWithheld ||
			(response && (detail?.mime === "image/gif" || unsafeResponse(response)))
		)
			withheld = true;
		record({
			...event,
			ids: { job: id, request: event.ids?.request },
			provider:
				(detail?.reason === "stage-changed" || detail?.reason === "body-read") && !event.provider
					? null
					: provider,
			model: model ?? event.model,
			operation: operation ?? event.operation,
			detail: {
				...detail,
				...uploadRole(contract, file, null, operation ?? event.operation),
				position: file,
				copy,
				...(files && { files }),
				...(withheld && { providerTextWithheld: true }),
			},
			response: withheld && response ? { withhold: true } : response,
		});
	};
}
