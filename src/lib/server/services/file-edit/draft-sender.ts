import { type CopyKey, draftAssignments } from "../../db/draft-batch";
import type { Installation } from "../../db/installation";
import { extensionEnabled } from "../../db/runtime-installation";
import type { PinnedClaim } from "../media-staging/stages";
import { isExtensionClaim } from "../queue/contracts/seedance-extension";
import { pinPost } from "./dispatch";
import { draftAttempts } from "./draft-attempts";
import type { createDraftBatches } from "./draft-batches";
import type { createDraftDispatch } from "./draft-dispatch";
import { type DraftHandoff, matchesDraft } from "./draft-handoff";
import { draftIdentity } from "./draft-identity";
import { receiptUse } from "./receipt";
import { uploadFile } from "./transfer";
import {
	type Upload,
	type UploadContext,
	uploadWithRetries,
	sleep as wait,
} from "./upload-attempts";

type Options = { upload?: Upload; onFirstGrant?: () => Promise<void> } & Pick<
	UploadContext,
	"record" | "progress"
> &
	Partial<Pick<UploadContext, "pin" | "now" | "random" | "sleep" | "signal">>;

/** The line reserves the shared buffer and captures the grant owner's key.
 * Each numbered copy owns a single transport, including all of its retries. */
export function createDraftSender(
	db: Installation,
	owner: string,
	dispatch: ReturnType<typeof createDraftDispatch>,
	batches: ReturnType<typeof createDraftBatches>,
	{
		record,
		progress,
		pin = pinPost,
		upload = uploadFile,
		onFirstGrant,
		now = Date.now,
		random = Math.random,
		sleep = wait,
		signal,
	}: Options,
) {
	return async (
		member: DraftHandoff,
		key: CopyKey,
		{ held, index }: { held: PinnedClaim; index: number },
	) => {
		const { job: id, draft, live } = member;
		const { provider, model, operation } = draft;
		const closing = () => !!signal?.aborted || (isExtensionClaim(draft) && !extensionEnabled(db));
		const copy = draftAttempts(db, owner, key, id, dispatch, live.nano);
		const { files, fingerprint } = draftIdentity(draft);
		const position = key.file;
		const count = files.filter((f) => f.first === f.position).length;
		const targets = files.filter((f) => f.first === position);
		const slot = draft.slots[position - 1];
		const reject = (reason: "stage-changed" | "unusable", slot = position) => {
			record({
				type: "upload.failed",
				ids: { job: id },
				attempt: null,
				http: null,
				detail: {
					position,
					copy: key.copy,
					files: count,
					outcome: "unsent",
					reason,
					sent: false,
					retriesUsed: 0,
				},
			});
			return copy.finish({ kind: "stop", end: { stop: reason, slot } });
		};
		try {
			const assigned = await db.use((tx) => draftAssignments(tx, id));
			const grant = assigned.find((s) => s.position === position);
			if (
				!grant ||
				grant.batch_id !== key.batch ||
				grant.copy !== key.copy ||
				grant.granted_to !== id ||
				grant.outcome !== "granted"
			)
				return;
			if (
				member.batch !== key.batch ||
				member.fingerprint !== fingerprint ||
				live.input.provider !== provider ||
				!matchesDraft(live, draft) ||
				slot?.kind !== "file" ||
				targets[0]?.position !== position ||
				!member.key ||
				(live.video === true && live.referenceFiles && !live.validateTemplate?.())
			)
				return await reject("unusable");
			const { stage } = slot;
			// The reservation pins every newly authorized stage. A later changed
			// file must stop the entry before any bytes of the first one leave.
			const started = assigned.some(
				(s) => s.reserved_by === grant.reserved_by && s.file < position && s.outcome === "stored",
			);
			const changed = await held.check?.(started ? index : undefined);
			if (changed != null) return await reject("stage-changed", files[changed]?.position);
			const openStream = held.stream?.(index);
			if (stage.mime === "video/mp4" && (!held.check || !openStream))
				return await reject("stage-changed");
			const source = openStream ?? (await held.next(index).catch(() => undefined));
			if (!source) return await reject("stage-changed");
			if (!signal?.aborted && !assigned.some((s) => s.file !== position && s.granted_to === id))
				await onFirstGrant?.();
			const urls = new Map<string, number>();
			for (const [i, s] of draft.slots.entries())
				if (s.kind === "url") urls.set(s.url.trim(), i + 1);
			for (const other of assigned) {
				if (other.file === position || other.file !== other.position) continue;
				const receipt = batches.read(id, {
					batch: other.batch_id,
					file: other.file,
					copy: other.copy,
				});
				if (receipt) urls.set(receipt.url, other.file);
			}
			const result = await uploadWithRetries(
				{
					db,
					owner,
					id,
					provider,
					key: member.key,
					model,
					operation,
					files: count,
					pin,
					progress,
					record,
					now,
					random,
					sleep,
					signal,
					closing,
					copy,
					expired: () => undefined,
					expiredLink: () => {},
					urls: () => [...urls.keys()],
					upload,
				},
				{ position, stage, source },
			);
			if (result.kind === "stop") return await copy.finish(result);
			const use = receiptUse(provider, result, now());
			const collision = live.elements && use !== "expired" ? urls.get(result.url) : undefined;
			if (
				use === "expired" ||
				(live.video === true && live.referenceFiles && use === "first-use-only") ||
				urls.has(result.url) ||
				batches.hasReceiptUrl(id, result.url) ||
				targets.some((t) => live.accepts && !live.accepts(t.position, result.url))
			) {
				result.verdict.failed(use === "expired" ? "expired" : "unusable");
				return await copy.finish({
					kind: "stop",
					end: {
						outcome: "unusable",
						stop:
							collision !== undefined
								? "duplicate"
								: use === "expired"
									? "expired-link"
									: "unusable",
						other: collision,
						pendingHold: result.pendingHold,
					},
				});
			}
			// A local settlement failure cannot erase the provider's receipt
			// from diagnostics. Recovery still treats the durable marker as uncertain.
			result.verdict.succeeded();
			return await copy.finish(result);
		} finally {
			progress.clear(id);
		}
	};
}
