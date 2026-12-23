import type { QueueReferences } from "../../../../shared/media-catalog/queue-row";
import type { CleaningSetting } from "../../../../shared/media-staging/cleaning";
import type { StagedMediaDescriptor } from "../../../../shared/media-staging/descriptor";
import type { PriceEstimate } from "../../../../shared/pricing/estimate";
import type { PricingFeeds } from "../../../../shared/pricing/feeds";
import type { ModelAccess } from "../../../../shared/providers/inventory";
import type { InstallationTransaction } from "../../../db/installation";
import type { InventorySnapshot } from "../../../db/inventory-store";
import type { extensionEvidence } from "../../../providers/toapis/video/extension-evidence";
import type { StageMode } from "../../media-staging/stages";
import type { PoyoVideoAccess } from "../../providers/video-access";
import type { Sign, SigningKeyRefusal } from "../../queue/contracts/sealed-input";
import type { FileIntent } from "../draft-review";
import type { FileDispatch, FileRequest } from "../request";
import type { StagedFiles } from "../staged-files";
import type { ExtensionRequest } from "../video/toapis/extension";
import type { Answer } from "./answer";

type Provider = FileRequest["input"]["provider"];

type CurrentTerms = {
	terms: string;
	quote: PriceEstimate;
	requiresConsent: boolean;
	statements?: string[];
	blockers?: string[];
	extension?: {
		send: FileDispatch;
		key: ExtensionRequest["key"];
		evidence: ReturnType<typeof extensionEvidence>;
		valid: () => boolean;
	};
};
/** What one kind of file request admits: its claim, its terms now and what it dispatches. */
export type Admission = FileIntent & {
	proof?: { deadline: number };
	id: string;
	terms: string;
	binding: string;
	live: StagedFiles & { input: { provider: Provider; model: string }; acceptUnknown: boolean };
	lookup: () => Promise<{ binding: string; active: number } | undefined>;
	replay: (previous: { binding: string; active: number }) => Answer;
	/** The signer that seals this claim, or the refusal when the current signing key cannot. */
	signer?: (trx: InstallationTransaction) => Promise<Sign | SigningKeyRefusal>;
	termsNow: (
		revision: number,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
		access: ModelAccess | null,
		snapshot: InventorySnapshot | null,
	) => CurrentTerms | null;

	/** A derived edit's page-specific file constraints. */
	references?: QueueReferences;
	/** Extension dispatch is constructed under the final claim fence. */
	send: FileDispatch | ExtensionRequest;

	/**
	 * The distinct stages the claim reads, each with every slot it fills, and the slots whose
	 * uploads the job stores. An image edit claims each file once at its own slot.
	 */
	claimed: readonly { stage: StagedMediaDescriptor; positions: readonly number[] }[];
	uploads: readonly number[];
	/**
	 * A frame job's video (G8c): its credential check, its claim guard inside the transaction
	 * (after the setting, before the terms), and what the job row stores beside the claim.
	 */
	video?: {
		acceptTerms: boolean;
		save: number | null;
		poyo?: {
			currentEvidence?: () => boolean;
			check: (
				trx: InstallationTransaction,
				modes: readonly StageMode[],
				revision: number,
			) => Promise<{ refused: Answer } | { record: PoyoVideoAccess }>;
			termsNow: (
				revision: number,
				feeds: PricingFeeds,
				setting: CleaningSetting,
				modes: readonly StageMode[],
				record: PoyoVideoAccess,
			) => CurrentTerms | null;
		};
	};
};
