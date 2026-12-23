import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import { extensionMp4Profile } from "../../../../../shared/media-staging/descriptor";
import { isFresh, resolveAccess } from "../../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../../shared/providers/toapis-origin";
import type { ImageJob } from "../../../../db/image-job-store";
import { currentSnapshot } from "../../../../db/inventory-store";
import { readCleaningIn } from "../../../../db/media-cleaning";
import { extensionEnabled } from "../../../../db/runtime-installation";
import { toapisVideoUploadUrl } from "../../../../providers/toapis/upload";
import type { extensionEvidence } from "../../../../providers/toapis/video/extension-evidence";
import { measuredExtension, reviewExtensionSource } from "../../../media-staging/extension-stage";
import { bodySnapshot } from "../../../prompts/snapshot";
import { claimSigner } from "../../../queue/contracts/sealed-input";
import {
	authenticExtensionMember,
	extensionBindingPrefix,
	extensionContract,
} from "../../../queue/contracts/seedance-extension";
import { parseReviewToken } from "../../acceptance";
import { derivedFileBinding } from "../../accepted-binding";
import { type Answer, closing, invalid, stale } from "../../admission/answer";
import { authenticated } from "../../admission/replay";
import { type FileScope, parseComposer } from "../../draft-review";
import type { FileQueueContext } from "../../queue";
import { videoReviewTokens } from "../review-token";
import {
	type ExtensionRequest,
	extensionDispatch,
	extensionReviewTerms,
	parseExtensionRequest,
} from "./extension";
import { extensionRefusal, reviewPendingExtension } from "./extension-pending";

export type ExtensionFixture = typeof extensionEvidence;
function intent(live: { key: ExtensionRequest["key"]; body: Parameters<typeof bodySnapshot>[2] }) {
	return {
		key: live.key,
		contract: JSON.stringify(extensionContract(live.key.model)),
		snapshot: () => bodySnapshot("video", live.key, live.body),
		roles: ["reference_video"],
		mp4Profile: extensionMp4Profile,
	};
}

// Only a numbered, fully staged Review in the offline draft harness can grant this operation.
export function createExtensionQueue(
	{
		db,
		credential,
		now,
		stages,
		loadFeeds,
		readCleaning,
		mac,
		batches,
		admission,
		reviews,
	}: FileQueueContext,
	evidenceFor?: ExtensionFixture,
) {
	const { videoSignature, videoToken } = videoReviewTokens(mac);
	function ready(scope: FileScope) {
		return extensionEnabled(db) && batches && scope.whenReady === undefined;
	}
	async function review(scope: FileScope, value: unknown) {
		if (!evidenceFor || !ready(scope)) return invalid;
		if (admission.isClosed()) return closing;
		if (scope.pending)
			return reviewPendingExtension(
				{ db, credential, now, loadFeeds, reviews, intent, evidenceFor },
				scope,
				value,
			);
		const live = parseExtensionRequest(value, "review");
		const batch = parseComposer(scope.batch, "review");
		if (!live || !batch) return invalid;
		const stage = live.files[0].stage;
		const source = await reviewExtensionSource(
			stages,
			readCleaning,
			{ owner: scope.owner, session: scope.session, draft: stage.draft },
			live.key,
			stage,
			live.draft.duration,
		);
		if (!source) return stale([1]);
		const [saved, feeds] = await Promise.all([
			credential("toapis", undefined, "toapis-video"),
			loadFeeds(now()),
		]);
		const revision = saved?.revision ?? null;
		let snapshot = saved && (await db.use((tx) => currentSnapshot(tx, toapisOrigin, "video")));
		// Review stays offline. A blocked model can offer Check again without a signed batch.
		const refusal = () => {
			const access = resolveAccess(live.key, "video", { revision, snapshot }, now());
			return extensionRefusal(access, live.key.model);
		};
		if (revision === null || !snapshot) return refusal();
		const terms = extensionReviewTerms(mac, live, source, {
			now: now(),
			revision,
			feeds,
			snapshot,
			evidence: evidenceFor(live.key.model),
		});
		if (!terms) return refusal();
		const mode = stages.inspectExtension(source.scope, source.stage);
		if (!mode) return stale([1]);
		const { reviewed } = terms;
		const editor = { owner: scope.owner, session: scope.session, batch };
		const answer = await reviews.issue(
			editor,
			reviewed,
			intent(reviewed),
			revision,
			source.cleaning,
			[{ ...mode, descriptor: source.stage }],
			terms,
			{
				files: reviewed.files,
				blockers: [],
				frames: [],
				token: videoToken(crypto.randomUUID(), terms.terms, editor, reviewed),
				quote: terms.quote,
				uploadEndpoint: toapisVideoUploadUrl,
				uploadDisclosure: terms.disclosure,
				disclosures: terms.statements,
				...terms.consent,
				preview: terms.preview,
				access: terms.access,
				requiresConsent: true,
				requiresAcknowledgement: false,
			},
			async (tx) => {
				snapshot = await currentSnapshot(tx, toapisOrigin, "video");
				const cleaning = await readCleaningIn(tx);
				return (
					!!(await tx.get(sql`SELECT 1 WHERE ${authenticated(editor, now())}`)) &&
					cleaning.revision === source.cleaning.revision &&
					cleaning.enabled === source.cleaning.enabled &&
					extensionReviewTerms(mac, live, source, {
						now: now(),
						revision,
						feeds,
						snapshot,
						evidence: evidenceFor(live.key.model),
					})?.terms === terms.terms
				);
			},
		);
		if ("error" in answer) return answer.error === "stale" ? refusal() : answer;
		if (!snapshot || !isFresh(snapshot.checkedAt, now())) return refusal();
		return source.stage.deadline > now() ? answer : stale();
	}
	async function submit(scope: FileScope, value: unknown): Promise<Answer> {
		if (!evidenceFor || !ready(scope) || scope.pending) return invalid;
		const live = parseExtensionRequest(value, "submit");
		const batch = parseComposer(scope.batch, "submit");
		const match = live && parseReviewToken(live.token, "extension-mp41");
		if (!live || !batch || batch.terms.slots.length !== 1 || !match?.categories) return invalid;
		const { id, terms, token, signed, categories } = match;
		const { owner, session } = scope;
		const editor = { owner, session, batch };
		const binding = reviews.boundFor(
			editor,
			mac(
				"extension-mp4-accepted-v1",
				derivedFileBinding(mac, owner, token, live),
				session,
				live.acceptTerms,
			),
		);
		const lookup = () =>
			db.use(async (tx) => {
				const row = await tx.get<ImageJob & { binding: string; active: number }>(
					sql`SELECT j.*, (${authenticated(editor, now())} AND EXISTS(
						SELECT 1 FROM draft_member m JOIN draft_slot s ON s.batch_id=m.batch_id AND s.member=m.position
						WHERE m.job_id=j.id AND m.owner=j.file_owner AND m.batch_id=${batch.terms.batch}
						AND s.position=1 AND s.file=1 AND s.copy=${batch.terms.slots[0].copy}
						AND s.authorized=${Number(batch.terms.requiresUploadConsent)}
					)) AS active FROM image_job j WHERE j.id=${id}`,
				);
				if (!row) return;
				return {
					binding: row.binding,
					active: Number(row.active && authenticExtensionMember(mac, row, "replay")),
				};
			});
		const replay = (row: { binding: string; active: number }): Answer =>
			row.active && row.binding === extensionBindingPrefix + binding ? { jobId: id } : invalid;
		const previous = await lookup();
		if (previous) return replay(previous);
		const signedFor = (original: string, categories?: string) =>
			reviews.signedFor(editor, original, categories);
		const expected = signedFor(videoSignature(id, terms, editor, live), categories);
		if (!timingSafeEqual(Buffer.from(signed), Buffer.from(expected))) return invalid;
		return admission.admit(editor, {
			...intent(live),
			id,
			binding,
			terms,
			live,
			lookup,
			replay,
			signer: (trx) =>
				claimSigner(trx, mac, true, (sign) =>
					videoReviewTokens(sign).videoSignature(id, terms, editor, live),
				),
			send: live,
			claimed: live.handles,
			uploads: [1],
			video: { acceptTerms: live.acceptTerms, save: 30 },
			termsNow(revision, feeds, cleaning, modes, _access, snapshot) {
				const mode = modes[0];
				const mp4 = measuredExtension(mode?.mp4, live.key.model, live.draft.duration);
				if (
					!mp4 ||
					mode.rotated ||
					mode.wav ||
					mode.width !== mp4.width ||
					mode.height !== mp4.height
				)
					return null;
				const stage = live.files[0].stage;
				const source = {
					scope: { owner, session, draft: stage.draft },
					key: live.key,
					role: "reference_video",
					stage,
					mp4,
					cleaning,
					total: live.draft.duration,
				} as const;
				const evidence = evidenceFor(live.key.model);
				const context = { now: now(), revision, feeds, snapshot, evidence };
				const send = extensionDispatch(mac, live, source, context, signedFor);
				if (!send) return null;
				const current = extensionReviewTerms(mac, live, source, context);
				const approved = canonicalJson(evidence);
				const valid = () =>
					extensionEnabled(db) && canonicalJson(evidenceFor(live.key.model)) === approved;
				return current && { ...current, extension: { send, key: live.key, evidence, valid } };
			},
		});
	}
	return {
		review,
		submit: (scope: FileScope, value: unknown) =>
			admission.isClosed() ? Promise.resolve(closing) : admission.supervise(submit(scope, value)),
	};
}
