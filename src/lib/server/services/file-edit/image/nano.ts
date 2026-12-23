import { sql } from "drizzle-orm";
import { fileDispatchLimit } from "../../../../shared/activity/activity";
import { toapisImageUrl } from "../../../../shared/image-studio/toapis-derived";
import { accessQueues, isFresh } from "../../../../shared/providers/inventory";
import type { InstallationTransaction } from "../../../db/installation";
import { nanoBindingPrefix } from "../../../db/nano-continuation";
import { availableReviewSignerIn } from "../../../db/review-signature";
import { submitTimeoutMs } from "../../../providers/image-job";
import { nanoOfficial } from "../../../providers/toapis/image";
import { currentNanoEvidence } from "../../../providers/toapis/nano-evidence";
import { type NanoContext, nanoAccessIn } from "../../queue/nano-continuation";
import {
	continuedRequest,
	type NanoPreflight,
	nanoReadWindow,
	pendingNanoRead,
} from "../../queue/nano-dispatch";
import type { FileQueueContext } from "../queue";
import type { DerivedFileRequest } from "../request";
import type { ResolvedImage } from "./resolution";
import { derivedIntent, derivedSend } from "./submission";

type Reader = Pick<InstallationTransaction, "get">;
export type Relationship = { continues: string; parentDigest: string };

export function nanoFileAdmission(
	{ now, credential, mac }: Pick<FileQueueContext, "now" | "credential" | "mac">,
	check: NanoPreflight,
) {
	const context: Pick<NanoContext, "credential" | "now" | "pins"> = {
		now,
		credential,
		pins: () => currentNanoEvidence(),
	};
	async function local(tx: Reader, live: DerivedFileRequest) {
		if (!live.continues || live.key.operation !== "reference-image-edit") return;
		const grant = await nanoAccessIn(tx, context, live.key, live.continues);
		if (!grant) return;
		// A restarted or replaced Review signer cannot inherit this queue's approvals.
		const sign = await availableReviewSignerIn(tx);
		if (
			!sign ||
			sign("nano-file-signer", live.continues) !== mac("nano-file-signer", live.continues)
		)
			return;
		return grant;
	}
	async function relationship(tx: Reader, live: DerivedFileRequest, revision?: number) {
		const grant = await local(tx, live);
		if (
			!grant ||
			!live.continues ||
			grant.parent.reservation ||
			(revision !== undefined && grant.revision !== revision)
		)
			return;
		return { continues: live.continues, parentDigest: grant.parent.digest };
	}
	/** Kept only in this runtime. Receipts and retry authority never establish a new parent binding. */
	function dispatch(
		live: DerivedFileRequest,
		relation: Relationship,
		id: string,
		binding: string,
		resolve: () => ResolvedImage | null,
		approved: ResolvedImage,
	) {
		const template = JSON.stringify(approved.template);
		const contract = derivedIntent(live, approved, relation).contract;
		let owner: string | undefined;
		let currentKey: string | undefined;
		let deadline = 0;
		let listedAt: number | undefined;
		// Settings can refresh the listing while a transfer waits. Check the
		// current listing in the transaction, then guard it through the POST.
		const canWait = (time = now()) => time < deadline && !!currentNanoEvidence();
		const valid = (time = now()) =>
			listedAt !== undefined && isFresh(listedAt, time) && canWait(time);
		async function eligible(tx: InstallationTransaction) {
			const grant = await local(tx, live);
			if (
				!grant ||
				grant.parent.digest !== relation.parentDigest ||
				!accessQueues(grant.access) ||
				grant.access.checkedAt === null
			)
				return;
			const current = resolve();
			if (
				!current ||
				current.template.url !== toapisImageUrl ||
				current.template.body.n !== 1 ||
				Object.hasOwn(current.template.body, "previous_task_id") ||
				JSON.stringify(current.template) !== template ||
				derivedIntent(live, current, relation).contract !== contract
			)
				return;
			deadline = grant.parent.cutoff;
			listedAt = grant.access.checkedAt;
			if (valid())
				return {
					...grant,
					listedAt,
					current,
					reader: pendingNanoRead(grant.parent),
				};
		}
		async function active(tx: InstallationTransaction, purpose?: "granted-upload") {
			const grant = await eligible(tx);
			if (
				!owner ||
				!grant ||
				grant.credential.key !== currentKey ||
				!(await tx.get(sql`SELECT 1 FROM image_job j JOIN draft_member m ON m.job_id=j.id
				 WHERE j.id=${id} AND j.binding=${binding} AND j.contract=${contract} AND j.provider='toapis' AND j.model=${nanoOfficial}
				 AND j.revision=${grant.revision} AND j.operation='reference-image-edit' AND j.accepted_unknown=1
				 AND j.file_owner=${owner} AND m.owner=${owner} AND m.live=1 AND m.handoff_at IS NULL
				 AND j.task_id IS NULL AND (
				   (j.state='submitting' AND j.submission_recorded_at IS NULL)
				   OR (${purpose === "granted-upload" ? 1 : 0} AND j.state='rejected'
				     AND j.submission_recorded_at IS NOT NULL AND j.file_phase='unsent'
				     AND j.file_stop IN ('expired-link','unusable')))`))
			)
				return;
			return grant;
		}
		return {
			id,
			canWait,
			valid,
			async claim(
				tx: InstallationTransaction,
				nonce: string,
				saved: { key: string; revision: number },
				terms: string | null,
			) {
				if (!binding.startsWith(nanoBindingPrefix) || !contract || terms !== contract) return false;
				const grant = await eligible(tx);
				if (
					!grant ||
					grant.parent.reservation ||
					grant.revision !== saved.revision ||
					grant.credential.key !== saved.key
				)
					return false;
				owner = nonce;
				currentKey = saved.key;
				return true;
			},
			async preflight(signal: AbortSignal, receiptDeadline?: number) {
				// Bound the first check at the head of the provider line to 30 s.
				// A shared upload may release every dispatch place at once. Allow one
				// ordinary read interval per sibling before starting the model timeout.
				const until = now() + submitTimeoutMs;
				const limit =
					receiptDeadline === undefined
						? until
						: Math.min(receiptDeadline, until + (fileDispatchLimit - 1) * nanoReadWindow);
				const answer = await check(active, limit, signal).catch(
					() => ({ kind: "continuation-unconfirmed" }) as const,
				);
				if (answer.kind === "cooldown") return { reason: answer.kind, until: answer.until };
				if (signal.aborted && answer.kind !== "continuation-refused")
					return { reason: "interrupted" } as const;
				if (answer.kind !== "available") return { reason: answer.kind };
			},
			async allowed(tx: InstallationTransaction, purpose?: "granted-upload") {
				const grant = await active(tx, purpose);
				if (!grant || !valid()) return false;
				return grant.parent.reservation ? (grant.reader ?? false) : true;
			},
			async request(
				tx: InstallationTransaction,
				urls: readonly string[],
				ordinary: unknown,
				key: string,
			) {
				const grant = await active(tx);
				if (!grant || key !== currentKey || !valid()) return;
				if (grant.parent.reservation) return grant.reader;
				const expected = derivedSend(live, grant.current).build(urls);
				if (
					!expected ||
					expected.url !== toapisImageUrl ||
					JSON.stringify(expected) !== JSON.stringify(ordinary) ||
					JSON.stringify(expected.body.image_urls) !== JSON.stringify(urls)
				)
					return;
				return continuedRequest(expected, grant.parent.job.task_id);
			},
		};
	}
	return { relationship, dispatch };
}
export type NanoFileDispatch = ReturnType<ReturnType<typeof nanoFileAdmission>["dispatch"]>;
