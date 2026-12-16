import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { Installation } from "../../db/installation";
import { mediaCleaning } from "../../db/media-cleaning";
import type { providerStore } from "../../db/provider-store";
import type { ReviewManualPins } from "../../providers/poyo/review-manuals";
import type { RecordInput } from "../diagnostics/redaction";
import type { FileStages } from "../media-staging/stages";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import { reviewSigner } from "../queue/review-signature";
import { createFileAdmission, type DraftDispatch } from "./admission/coordinator";
import { createFileReplayer } from "./admission/replay";
import type { fileDispatcher } from "./dispatch";
import { createImageFileQueue, type ImageFileOptions } from "./image/queue";
import { fileReviewIssuer } from "./review-issuer";
import { createVideoFileQueue, type VideoFileOptions } from "./video/queue";

export type FileQueueOptions = ImageFileOptions &
	VideoFileOptions & {
		loadFeeds?: typeof loadStudioPricingFeeds;
		now?: () => number;
		readCleaning?: () => Promise<CleaningSetting>;
		/** The runtime's `siluet:stopping` signal: admission closes before storage does. */
		shutdown?: AbortSignal;
		manualPins?: ReviewManualPins;
		/** Saves each new claim's prompt, and stops admission at shutdown. */
		prompts?: PromptClaims;
		/** Diagnostics' synchronous and nonthrowing event sink. */
		record?: (event: RecordInput) => void;
	};

/** Both media share one admission lifecycle and the same authority for Review and replay. */
export type FileQueueContext = {
	db: Installation;
	stages: FileStages;
	credential: ReturnType<typeof providerStore>["credential"];
	loadFeeds: typeof loadStudioPricingFeeds;
	now: () => number;
	readCleaning: () => Promise<CleaningSetting>;
	manualPins?: ReviewManualPins;
	mac: Awaited<ReturnType<typeof reviewSigner>>;
	replayer: ReturnType<typeof createFileReplayer>;
	reviews: ReturnType<typeof fileReviewIssuer>;
	batches: boolean;
	admission: Pick<ReturnType<typeof createFileAdmission>, "admit" | "supervise" | "isClosed">;
};

export async function createFileQueue(
	db: Installation,
	nonce: string,
	stages: FileStages,
	credential: ReturnType<typeof providerStore>["credential"],
	dispatch: ReturnType<typeof fileDispatcher> | DraftDispatch,
	{
		loadFeeds = loadStudioPricingFeeds,
		now = Date.now,
		readCleaning = mediaCleaning(db).read,
		shutdown,
		manualPins,
		prompts,
		record = () => {},
		...options
	}: FileQueueOptions = {},
) {
	const mac = await reviewSigner(db);
	const admission = createFileAdmission({
		db,
		nonce,
		stages,
		credential,
		dispatch,
		now,
		loadFeeds,
		readCleaning,
		shutdown,
		prompts,
		record,
	});
	const context = {
		db,
		stages,
		credential,
		loadFeeds,
		now,
		readCleaning,
		manualPins,
		mac,
		replayer: createFileReplayer(db, now),
		reviews: fileReviewIssuer(db, mac, now, admission.drafts?.batches),
		batches: !!admission.drafts,
		admission,
	};
	return {
		...createImageFileQueue(context, options),
		...createVideoFileQueue(context, {
			...options,
			testOnlyExtension: admission.drafts?.options?.pin ? options.testOnlyExtension : undefined,
		}),
		...admission.lifecycle,
	};
}
export type FileQueue = Awaited<ReturnType<typeof createFileQueue>>;
