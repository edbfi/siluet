import { sql } from "drizzle-orm";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { continuationNotice } from "../../../shared/image-studio/continued";
import { editDisclosure } from "../../../shared/image-studio/edit-disclosure";
import { toapisImageUrl } from "../../../shared/image-studio/toapis-derived";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import {
	accessLine,
	accessQueues,
	isFresh,
	modelAccessAt,
} from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import { nanoBindingPrefix, nanoParentIn } from "../../db/nano-continuation";
import { imagePollWindowMs } from "../../db/poll-windows";
import { nextProviderStart } from "../../db/provider-gate";
import type { providerStore } from "../../db/provider-store";
import { availableReviewSignerIn } from "../../db/review-signature";
import { nanoOfficial } from "../../providers/toapis/image";
import {
	isNanoContinuationKey,
	type NanoPins,
	nanoEvidence,
	nanoEvidenceCurrent,
} from "../../providers/toapis/nano-evidence";
import { fieldSnapshot } from "../prompts/snapshot";
import { acceptedBinding, acknowledgementMatches, d4Blocked } from "./acknowledgement";
import { derivedImageOutput, imageJobTerms } from "./contract";
import type { Sign } from "./contracts/sealed-input";
import {
	type DerivedLiveRequest,
	type DerivedRows,
	type ImageContracts,
	resolveDerived,
} from "./derived";
import { pendingNanoRead } from "./nano-reads";
import { reviewBinding } from "./review-binding";
import { reviewIdV4, sameContract, tokenFormat } from "./review-signature";

type Reader = Pick<InstallationTransaction, "get">;

export type NanoContext = {
	installation: Installation;
	rows?: DerivedRows;
	contracts?: ImageContracts;
	verify?: (signed: string, expected: string, accepted: string) => string | null;

	owner: string;
	now: () => number;
	credential: ReturnType<typeof providerStore>["credential"];
	feeds: PricingFeeds;
	pins: () => NanoPins | null;
};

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

export async function nanoAccessIn(
	tx: Reader,
	context: Pick<NanoContext, "credential" | "now" | "pins">,
	key: QueueKey,
	continues: string,
) {
	if (
		!reviewIdV4.test(continues) ||
		!isNanoContinuationKey(key) ||
		!nanoEvidenceCurrent(context.pins())
	)
		return;
	const parent = await nanoParentIn(tx, continues, context.now());
	if (!parent) return;
	const revision = parent.job.revision;
	const credential = await context.credential("toapis", revision, "toapis-image", "job", tx);
	if (credential?.origin !== toapisOrigin || credential.revision !== revision) return;
	const snapshot = await inventoryAccess(
		tx,
		{ origin: toapisOrigin, scope: "image", key, readable: revision },
		context.now(),
	);
	const now = context.now();
	if (now >= parent.cutoff) return;
	const access = modelAccessAt(snapshot, now);
	return { parent, credential, access, revision, now };
}

async function resolve(
	tx: Reader,
	context: NanoContext,
	live: DerivedLiveRequest,
	continues: string,
	sign: Sign,
) {
	const { key, draft } = live;
	if (live.count !== 1 || live.retryLimit !== 0 || draft.references?.some((r) => r.kind !== "url"))
		return;
	const local = await nanoAccessIn(tx, context, key, continues);
	if (!local) return;
	const { parent, credential, access, revision, now } = local;
	const resolved = resolveDerived(live, context.rows, context.contracts);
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
	const notice = continuationNotice(continues);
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
	// Include the sealed parent relationship in editor identity without disclosing its task.
	const batchDraft = { ...row.key, contract, credentialRevision: revision, body: request.body };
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
		batchDraft,
		access,
		listedAt: accessQueues(access) ? access.checkedAt : null,
		snapshot: () => fieldSnapshot("image", row.key, request.body, resolved.options, row.fields),
	};
}

/** This local check reads the current listing without refreshing it. */
export async function reviewNanoIn(
	tx: Reader,
	context: NanoContext,
	live: DerivedLiveRequest,
	continues: string,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	const offer = await resolve(tx, context, live, continues, sign);
	if (
		!offer ||
		(offer.parent.reservation &&
			!pendingNanoRead(context.installation, context.now(), offer.parent))
	)
		return;
	const { terms, notice, reviewed } = offer;
	const line = accessLine(offer.access, nanoOfficial);
	const id = crypto.randomUUID();
	const token = [id, terms, signature(sign, id, terms, context.owner, live, continues)].join(".");
	return {
		token,
		batchDraft: offer.batchDraft,
		access: { state: line.state, text: line.text },
		blockers: line.queues ? [] : [line.text],
		requiresAcknowledgement: false,
		acceptUnknown: false,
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

// Only the accepted editor (or standalone click) can replay or hand off this exact child.
function bindingFor(
	sign: Sign,
	context: Pick<NanoContext, "owner" | "verify">,
	live: DerivedLiveRequest,
	continues: string,
) {
	const match = typeof live.token === "string" && tokenFormat.exec(live.token);
	if (!match) return;
	const [, id, terms, signed] = match;
	const expected = signature(sign, id, terms, context.owner, live, continues);
	const accepted = acceptedBinding(sign, signed, live.acceptUnknown, live.acknowledgeD4);
	const binding = context.verify
		? context.verify(signed, expected, accepted)
		: sameContract(expected, signed) && accepted;
	if (binding) return { binding: nanoBindingPrefix + binding, id, terms };
}

/** Authenticate before loading today’s prices, checking authority or admitting a new claim. */
export async function nanoAcceptanceIn(
	tx: Reader,
	context: Pick<NanoContext, "owner" | "verify">,
	live: DerivedLiveRequest,
	continues: string,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	const verified = bindingFor(sign, context, live, continues);
	if (!verified) return;
	const { id, binding, terms } = verified;
	const prior = await tx.get<{ binding: string }>(
		sql`SELECT binding FROM image_job WHERE id=${id}`,
	);
	if (prior && prior.binding !== binding) return;
	return { id, binding, terms, sign, replay: !!prior };
}

/** Called under the first claim's immediate transaction. A replay grants no dispatch rights. */
export async function claimNanoIn(
	tx: InstallationTransaction,
	context: NanoContext,
	input: DerivedLiveRequest,
	continues: string,
) {
	const live = structuredClone(input);
	const accepted = await nanoAcceptanceIn(tx, context, live, continues);
	if (!accepted) return;
	const { id, binding, terms, sign, replay } = accepted;
	if (replay) return { id };
	const offer = await resolve(tx, context, live, continues, sign);
	if (
		!offer ||
		offer.listedAt === null ||
		offer.terms !== terms ||
		(offer.reviewed.requiresConsent && !live.acceptUnknown) ||
		!acknowledgementMatches(live.acknowledgeD4, offer.row.d4)
	)
		return;
	const { revision, contract } = offer;
	const created = context.now();
	if (!isFresh(offer.listedAt, created) || created >= offer.parent.cutoff) return;
	const reader = pendingNanoRead(context.installation, created, offer.parent);
	if (offer.parent.reservation && !reader) return;
	const until = await nextProviderStart(tx, "toapis", "submit", created);
	if (until > created) return { id, until };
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
		batchDraft: offer.batchDraft,
		snapshot: offer.snapshot,
		listedAt: offer.listedAt,
		cutoff: reader?.until ?? offer.parent.cutoff,
		reader: reader?.settled,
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
	const verified = bindingFor(sign, context, live, continues);
	if (!verified || verified.binding !== binding || verified.id !== id || verified.terms !== terms)
		return;
	const offer = await resolve(tx, context, live, continues, sign);
	if (
		!offer ||
		offer.listedAt === null ||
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
	const { parent, credential, request, listedAt } = offer;
	return { parent, credential, request, listedAt };
}
