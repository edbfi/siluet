import { sql } from "drizzle-orm";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { editDisclosure } from "../../../shared/image-studio/edit-disclosure";
import { toapisImageUrl } from "../../../shared/image-studio/toapis-derived";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { accessQueues, isFresh } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import type { InstallationTransaction } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import { nanoBindingPrefix, nanoParentIn } from "../../db/nano-continuation";
import { imagePollWindowMs } from "../../db/poll-windows";
import type { providerStore } from "../../db/provider-store";
import { availableReviewSignerIn } from "../../db/review-signature";
import { nanoOfficial } from "../../providers/toapis/image";
import { acceptedBinding, acknowledgementMatches, d4Blocked } from "./acknowledgement";
import { derivedImageOutput, imageJobTerms } from "./contract";
import type { Sign } from "./contracts/sealed-input";
import { type DerivedLiveRequest, resolveDerived } from "./derived";
import { reviewBinding } from "./review-binding";
import { reviewIdV4, sameContract, tokenFormat } from "./review-signature";

// Reviewed 2026-12-23. Generation 74–101 and 341–357, image status 317–385,
// 447–455 and 518–530, catalog 149. Earlier-turn pricing and lifetime are unknown.
// Keep these independent of ordinary contracts so withdrawing one pin only holds new follow-ups.
export const nanoEvidence = {
	generation: "0c3ea44e12d130484c9970d174178580fc6354153af44f074d663b47a3b0657f",
	imageStatus: "6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f",
	catalog: "d8d9ce3063377198778c00a60863c0fea6dbfc43d367d4f94ade7b33f7193111",
} as const;

export type NanoContext = {
	owner: string;
	now: () => number;
	credential: ReturnType<typeof providerStore>["credential"];
	feeds: PricingFeeds;
	pins: () => Record<keyof typeof nanoEvidence, string> | null;
};

function evidenceCurrent({ pins }: NanoContext) {
	const current = pins();
	return (
		current?.generation === nanoEvidence.generation &&
		current.catalog === nanoEvidence.catalog &&
		current.imageStatus === nanoEvidence.imageStatus
	);
}

function signature(
	sign: Sign,
	id: string,
	terms: string,
	owner: string,
	live: DerivedLiveRequest,
	continues: string,
) {
	return sign(
		"nano-continuation-review-v1",
		id,
		terms,
		owner,
		live.key,
		live.draft,
		continues,
		1,
		0,
	);
}

async function resolve(
	tx: InstallationTransaction,
	context: NanoContext,
	live: DerivedLiveRequest,
	continues: string,
	sign: Sign,
) {
	const { key, draft } = live;
	if (
		!reviewIdV4.test(continues) ||
		key.provider !== "toapis" ||
		key.model !== nanoOfficial ||
		(key.operation !== "text-to-image" && key.operation !== "reference-image-edit") ||
		live.count !== 1 ||
		live.retryLimit !== 0 ||
		draft.references?.some((r) => r.kind !== "url") ||
		!evidenceCurrent(context)
	)
		return;
	const parent = await nanoParentIn(tx, continues, context.now());
	if (!parent) return;
	const revision = parent.job.revision;
	const credential = await context.credential("toapis", revision, "toapis-image", "job", tx);
	if (credential?.origin !== toapisOrigin || credential.revision !== revision) return;
	const now = context.now();
	const access = await inventoryAccess(
		tx,
		{ origin: toapisOrigin, scope: "image", key, readable: revision },
		now,
	);
	if (!accessQueues(access) || access.checkedAt === null || now >= parent.cutoff) return;
	const resolved = resolveDerived(live);
	if (!resolved) return;
	const { request, row } = resolved;
	if (
		request.url !== toapisImageUrl ||
		request.body.n !== 1 ||
		Object.hasOwn(request.body, "previous_task_id")
	)
		return;
	const wording = derivedWording(row, draft.options, draft.references?.length ?? 0);
	if (d4Blocked(row.d4, wording.d4, "toapis")) return;
	const ordinary = reviewBinding(sign, editDisclosure).derivedTerms(
		{ ...live, row },
		request,
		wording,
		context.feeds,
		revision,
		now,
		access,
	);
	// Even a fresh rate for one image cannot price the earlier conversation.
	const reviewed = {
		...ordinary,
		quote:
			ordinary.quote.status === "unknown"
				? ordinary.quote
				: ({ status: "unknown", reason: "unsupported-input", maxAttempts: 1 } as const),
		requiresConsent: true,
	};
	const notice = `Continues job ${continues}. After Queue, Siluet checks whether ToAPIs still allows a follow-up. ToAPIs uses earlier conversation context even if you removed local copies. Earlier settings may carry over. This request may incur a new charge. How ToAPIs bills earlier turns is unknown.`;
	const terms = sign(
		"nano-continuation-terms-v1",
		reviewed.terms,
		reviewed.quote,
		reviewed.requiresConsent,
		continues,
		parent.digest,
		notice,
		nanoEvidence,
	);
	const { format } = derivedImageOutput(request);
	const contract = JSON.stringify({
		...imageJobTerms(key, row.contract, format),
		continues,
		parentDigest: parent.digest,
	});
	return {
		notice,
		terms,
		reviewed,
		request,
		row,
		parent,
		credential,
		contract,
		revision,
		listedAt: access.checkedAt,
	};
}

/** Internal only. The public draft parser and both admission paths still hold previous_task_id. */
export async function reviewNanoIn(
	tx: InstallationTransaction,
	context: NanoContext,
	live: DerivedLiveRequest,
	continues: string,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	const offer = await resolve(tx, context, live, continues, sign);
	if (!offer || offer.parent.reservation) return;
	const { terms, notice, reviewed } = offer;
	const id = crypto.randomUUID();
	const token = [id, terms, signature(sign, id, terms, context.owner, live, continues)].join(".");
	return {
		token,
		notice,
		quote: reviewed.quote,
		requiresConsent: reviewed.requiresConsent,
		wording: reviewed.wording,
	};
}

// Price and listing timestamps bind an unused Review. Once claimed, check current
// eligibility and the exact ordered request independently of those timestamps.
function handoff(sign: Sign, id: string, contract: string, body: unknown) {
	return sign("nano-continuation-handoff-v1", id, contract, JSON.stringify(body));
}

export type NanoClaim = {
	handoff: string;
	id: string;
	binding: string;
	continues: string;
	contract: string;
	live: DerivedLiveRequest;
	terms: string;
	created: number;
};

/** Called under the first claim's immediate transaction. A replay grants no dispatch rights. */
export async function claimNanoIn(
	tx: InstallationTransaction,
	context: NanoContext,
	input: DerivedLiveRequest,
	continues: string,
): Promise<{ id: string; dispatch?: NanoClaim } | undefined> {
	const live = structuredClone(input);
	const match = typeof live.token === "string" && tokenFormat.exec(live.token);
	if (!match) return;
	const [, id, terms, signed] = match;
	const sign = await availableReviewSignerIn(tx);
	if (!sign || !sameContract(signature(sign, id, terms, context.owner, live, continues), signed))
		return;
	const binding = `${nanoBindingPrefix}${acceptedBinding(sign, signed, live.acceptUnknown, live.acknowledgeD4)}`;
	const prior = await tx.get<{ binding: string }>(
		sql`SELECT binding FROM image_job WHERE id=${id}`,
	);
	if (prior) return prior.binding === binding ? { id } : undefined;
	const offer = await resolve(tx, context, live, continues, sign);
	if (
		!offer ||
		offer.parent.reservation ||
		offer.terms !== terms ||
		(offer.reviewed.requiresConsent && !live.acceptUnknown) ||
		!acknowledgementMatches(live.acknowledgeD4, offer.row.d4)
	)
		return;
	const { revision, contract } = offer;
	const created = context.now();
	if (!isFresh(offer.listedAt, created) || created >= offer.parent.cutoff) return;
	await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,created_at,model,operation,poll_deadline,contract)
		VALUES(${id},${binding},'toapis',${revision},${JSON.stringify(offer.reviewed.quote)},${Number(live.acceptUnknown)},'submitting',${created},${nanoOfficial},${live.key.operation},${created + imagePollWindowMs.toapis},${contract})`);
	return {
		id,
		dispatch: {
			id,
			binding,
			continues,
			contract,
			live,
			terms,
			created,
			handoff: handoff(sign, id, contract, offer.request.body),
		},
	};
}

export async function nanoGrantIn(
	tx: InstallationTransaction,
	context: NanoContext,
	claim: NanoClaim,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	const { id, binding, continues, contract, live, terms, created } = claim;
	const signed = signature(sign, id, terms, context.owner, live, continues);
	if (
		binding !==
		`${nanoBindingPrefix}${acceptedBinding(sign, signed, live.acceptUnknown, live.acknowledgeD4)}`
	)
		return;
	const offer = await resolve(tx, context, live, continues, sign);
	if (
		!offer ||
		offer.contract !== contract ||
		claim.handoff !== handoff(sign, id, contract, offer.request.body)
	)
		return;
	if (
		!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND binding=${binding} AND contract=${contract} AND created_at=${created}
		AND provider='toapis' AND revision=${offer.revision} AND model=${nanoOfficial} AND operation=${live.key.operation}
		AND accepted_unknown=${Number(live.acceptUnknown)} AND state='submitting' AND submission_recorded_at IS NULL AND task_id IS NULL`))
	)
		return;
	return offer;
}
