import { sql } from "drizzle-orm";
import { extensionMp4Profile } from "../../../../../shared/media-staging/descriptor";
import {
	accessBinding,
	accessLine,
	type ModelAccess,
	modelAccessAt,
	resolveAccess,
} from "../../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../../shared/providers/toapis-origin";
import { currentSnapshot } from "../../../../db/inventory-store";
import { readCleaningIn } from "../../../../db/media-cleaning";
import { toapisVideoUploadUrl } from "../../../../providers/toapis/upload";
import { extensionBody, pendingExtensionDraft } from "../../../../providers/toapis/video/extension";
import {
	extensionCountNote,
	type extensionEvidence,
} from "../../../../providers/toapis/video/extension-evidence";
import { invalid, stale } from "../../admission/answer";
import { authenticated } from "../../admission/replay";
import { type FileIntent, type FileScope, parseComposer } from "../../draft-review";
import { clipDisclosure, mp4Slots } from "../../local-mp4";
import type { FileQueueContext } from "../../queue";
import { type ExtensionRequest, extensionInput, extensionQuote as quote } from "./extension";

type PendingContext = Pick<
	FileQueueContext,
	"db" | "credential" | "now" | "loadFeeds" | "reviews"
> & {
	evidenceFor: typeof extensionEvidence;
	intent: (live: {
		key: ExtensionRequest["key"];
		body: NonNullable<ReturnType<typeof pendingExtensionDraft>>;
	}) => FileIntent;
};

export function extensionRefusal(access: ModelAccess, model: string) {
	return access.state === "listed"
		? stale()
		: ({ error: "access", access: accessLine(access, model) } as const);
}

// A replacement may carry a previous choice. Bind it as a draft option only.
// Until measurement there is no stage preview or spending decision.
export async function reviewPendingExtension(
	{ db, credential, now, loadFeeds, reviews, evidenceFor, intent }: PendingContext,
	scope: FileScope,
	value: unknown,
) {
	const input = extensionInput(value, "review");
	const batch = parseComposer(scope.batch, "review");
	const pending = scope.pending;
	if (!input || !batch || !pending) return invalid;
	const { key, stage, options } = input;
	const draft = pendingExtensionDraft(options);
	if (!draft || stage.deadline !== 0 || !pending.handles.has(stage.handle)) return invalid;
	const editor = { owner: scope.owner, session: scope.session, batch, pending };
	const [saved, feeds] = await Promise.all([
		credential("toapis", undefined, "toapis-video"),
		loadFeeds(now()),
	]);
	const revision = saved?.revision ?? null;
	return db.use(async (tx) => {
		const snapshot = await currentSnapshot(tx, toapisOrigin, "video");
		const setting = await readCleaningIn(tx);
		if (!(await tx.get(sql`SELECT 1 WHERE ${authenticated(editor, now())}`))) return stale();
		const evidence = evidenceFor(key.model);
		const note = extensionCountNote(key.model, evidence);
		const access = resolveAccess(key, "video", { revision, snapshot }, now());

		if (access.state !== "listed") return extensionRefusal(access, key.model);
		if (!note || revision === null || !Number.isSafeInteger(revision) || revision < 1)
			return stale();
		const live = mp4Slots({ ...stage, transform: setting.enabled ? "none" : "original" });
		const uploadDisclosure = clipDisclosure(stage);
		pending.unresolved.push("video properties", "total length");
		const result = reviews.issuePending(
			editor,
			live,
			// Include the fixed options when matching a previous total to an open batch.
			intent({ key, body: extensionBody(key.model, draft) ?? draft }),
			revision,
			setting,
			{
				quote,
				requiresConsent: false,
				disclosure: uploadDisclosure,
				acceptance: {
					feeds,
					nonImage: true,
					uploads: 1,
					wording: {
						access: accessBinding(access),
						evidence,
						note,
						profile: extensionMp4Profile,
						endpoint: toapisVideoUploadUrl,
					},
				},
			},
		);
		if ("error" in result) return result;
		const current = modelAccessAt(access, now());
		if (current.state !== "listed") return extensionRefusal(current, key.model);
		return {
			...result,
			files: [],
			frames: [],
			blockers: [],
			disclosures: [],
			access: accessLine(access, key.model),
			uploadEndpoint: toapisVideoUploadUrl,
			uploadDisclosure,
			quote,
		};
	});
}
