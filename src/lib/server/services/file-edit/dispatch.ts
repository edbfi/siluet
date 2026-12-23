import { elementLabel } from "../../../shared/image-studio/references";
import {
	type FileStop,
	fileAttemptStore,
	type StopFileJob,
	startFileEdit,
	undoFileEdit,
} from "../../db/file-attempt";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { handoffSigner, sealInputHandoff } from "../../db/input-handoff";
import type { Installation } from "../../db/installation";
import { guardFilePost, pinFilePost } from "../../providers/file-post";
import type { Submission } from "../../providers/image-job";
import { createPoyoImage } from "../../providers/poyo/image";
import { pinUploadPost } from "../../providers/upload-post";
import type { RecordInput } from "../diagnostics/redaction";
import { pollCadence } from "../jobs/providers/cadence";
import type { ClaimHandle } from "../media-staging/stages";
import { isExtensionClaim } from "../queue/contracts/seedance-extension";
import { sharedClosed } from "../queue/contracts/shared-video-binding";
import { submitRetryAt } from "../queue/submit-gate";
import { receiptUse } from "./receipt";
import type { FileDispatch } from "./request";
import { fileSendBoundary, recordEditCooldown } from "./send-boundary";
import { matchesSourceUpload } from "./source-upload";
import { buildFileSubmission, type FileSenders } from "./submission";
import { uploadFile } from "./transfer";
import {
	type PinPost,
	type Sleep,
	type Upload,
	UploadHoldWriteError,
	uploadWithRetries,
	sleep as waitFor,
} from "./upload-attempts";
import { createUploadProgress, type UploadProgressMap } from "./upload-progress";

export type FileDispatchHandle = ClaimHandle & {
	/** Only a settled transfer may hand its provider slot to the next job. */
	transferSettled?(): void;
};

/** An edit's pin takes its deadline; an upload's, its bounds, facts and shutdown. */
export const pinPost: PinPost = (endpoint, bound) =>
	typeof bound === "number"
		? pinFilePost(endpoint, bound)
		: pinUploadPost(endpoint, bound.bounds, {
				facts: bound.facts,
				now: bound.now,
				signal: bound.signal,
			});

type SendStop =
	| { reason: "interrupted" }
	| { reason: "expired-link"; slot: number }
	| { reason: "cooldown"; until: number };
/** A stored receipt; `unsafe` when a response for its file was (SPEC-upload-activity §6). */
type Hosted = { url: string; expiresAt?: number; unsafe: boolean };

/**
 * Send one claimed file job: each file slot's upload in reference order, then one edit that
 * the request builds with every hosted URL in its slot. Each send boundary checks shutdown, the
 * provider cooldown and, on Poyo.ai, the upload window. A receipt the slot cannot carry, or a
 * filled request that no longer validates, sends nothing more. Any failure stops later uploads
 * and the edit. A frame job (G8c) uploads each distinct file once, reading its claimed stage by
 * handle, fills every slot that file fills, and submits one video. Each upload in flight is
 * reported to the progress map from its transport handoff until the uploads end.
 */
export function fileDispatcher(
	db: Installation,
	owner: string,
	schedule: (job: ImageJob) => void,
	{
		upload = uploadFile,
		balance = createPoyoImage().balance,
		now = Date.now,
		random = Math.random,
		pin = pinPost,
		progress = createUploadProgress(),
		record: write = (_event: RecordInput) => {},
		sleep = waitFor,
		shutdown,
		...senders
	}: FileSenders & {
		upload?: Upload;
		balance?: (key: string) => Promise<string | null>;
		now?: () => number;
		random?: () => number;
		pin?: PinPost;
		progress?: UploadProgressMap;
		/** Diagnostics' `record`: synchronous, never throws. */
		record?: (event: RecordInput) => void;
		sleep?: Sleep;
		/** The runtime's shutdown: wakes every wait and aborts an upload in flight. */
		shutdown?: AbortSignal;
	} = {},
) {
	const phases = fileAttemptStore(db, owner);
	const jobs = imageJobStore(db);
	return async (
		id: string,
		key: string,
		live: FileDispatch,
		held: FileDispatchHandle,
		closingQueue: () => boolean = () => false,
		queueSignal?: AbortSignal,
	) => {
		const signal =
			shutdown && queueSignal
				? AbortSignal.any([shutdown, queueSignal])
				: (shutdown ?? queueSignal);
		const closing = () => closingQueue() || signal?.aborted === true;
		const provider = live.input.provider;
		const record = (event: RecordInput) => {
			const role = live.elements && elementLabel(Number(event.detail?.position), live.elements);
			write(role ? { ...event, detail: { ...event.detail, role } } : event);
		};
		const finishWallet = async (job: ImageJob | undefined) => {
			if (!job?.wallet_open || job.state === "unknown") return;
			const readable = await jobs.canReadFileWallet(id, owner, now());
			const after = readable ? await balance(key).catch(() => null) : null;
			await jobs.finishWallet(id, after, now(), owner);
		};
		const stop = async (end: StopFileJob) => finishWallet(await phases.stop(id, end, now()));
		const interrupted = () => (closing() ? { reason: "interrupted" as const } : undefined);
		const hosted = new Map<number, Hosted>();
		const referenceFiles = live.video === true && live.referenceFiles === true;
		/** The first hosted link expired by `time`: now, or the end of a wait. */
		const expired = (time = now()): Extract<SendStop, { reason: "expired-link" }> | undefined => {
			for (const [slot, link] of hosted)
				if (link.expiresAt !== undefined && time >= link.expiresAt)
					return { reason: "expired-link", slot };
		};
		// Every exact URL the edit will carry so far, by its 1-based position.
		const sent = new Map<string, number>();
		for (const [index, slot] of live.slots.entries())
			if (slot.kind === "url" && (!referenceFiles || !sent.has(slot.url)))
				sent.set(slot.url, index + 1);
		// A stop inside the upload loop records its phase there; its closing wallet read
		// waits until the buffer and the Poyo.ai upload slot are free.
		let stopped: { job: ImageJob | undefined } | undefined;
		const halt = async (end: StopFileJob) => {
			try {
				stopped = { job: await phases.stop(id, end, now()) };
			} catch (error) {
				if (end.pendingHold !== undefined) throw new UploadHoldWriteError(end, error);
				throw error;
			}
			// Keep the provider slot fenced until the waiting line restores the durable deadline.
			if (end.pendingHold !== undefined) throw new Error("Upload hold pending recovery.");
		};
		// Image edits upload each file from its own stage; a frame job once per distinct file.
		const planned =
			live.uploads ??
			live.files.map(({ position }, handle) => ({ position, positions: [position], handle }));
		let model: string | null = null;
		let operation: string | null = null;
		/** SPEC-upload-activity §6: a receipt expired before the submission ends its file's record. */
		const expiredLink = (slot: number) => {
			const position = planned.find((upload) => upload.positions.includes(slot))?.position ?? slot;
			const stage = live.files.find((file) => file.position === position)?.stage;
			record({
				type: "upload.failed",
				provider,
				model,
				operation,
				ids: { job: id, request: crypto.randomUUID() },
				attempt: null,
				http: null,
				detail: {
					position,
					files: planned.length,
					...(stage && { mime: stage.mime, bytes: stage.size }),
					reason: "expired",
					// No response of its own, but its file's responses were withheld.
					...(hosted.get(slot)?.unsafe && { providerTextWithheld: true }),
				},
				sensitive: { credential: key, urls: [...sent.keys()] },
			});
		};
		const stageChanged = (position: number) => {
			// A local stop has no provider request or support report.
			record({
				type: "upload.failed",
				ids: { job: id },
				attempt: null,
				http: null,
				detail: {
					position,
					files: planned.length,
					outcome: "unsent",
					reason: "stage-changed",
					sent: false,
					retriesUsed: 0,
				},
			});
			return halt({ stop: "stage-changed", slot: position });
		};
		const ready = await (async () => {
			try {
				if (referenceFiles && !live.validateTemplate?.()) return await halt({ stop: "unusable" });
				if (held.check) {
					const changed = await held.check();
					if (changed !== null)
						return await stageChanged(
							(referenceFiles ? live.positionOfHandle?.(changed) : undefined) ??
								planned.find(({ handle }) => handle === changed)?.position ??
								live.files[changed]?.position,
						);
				} else if (referenceFiles || planned.some(({ handle }) => held.stream?.(handle))) {
					return await stageChanged(live.files[0].position);
				}
				if (closing()) return await halt({ stop: "interrupted" });
				const job = await jobs.get(id);
				if (
					!job ||
					job.file_owner !== owner ||
					job.file_phase !== "claimed" ||
					job.state !== "submitting"
				)
					return false;
				if (sharedClosed(job)) return await halt({ stop: "interrupted" });
				model = job.model;
				operation = job.operation;
				if (isExtensionClaim(job) || !matchesSourceUpload(live, model, operation))
					return await halt({ stop: "unusable" });
				if (provider === "poyo")
					await jobs.recordBefore(id, await balance(key).catch(() => null), now());
				for (const { position, positions, handle } of planned) {
					const stage = live.files.find((file) => file.position === position)?.stage;
					if (!stage) return await stageChanged(position);
					if (closing()) return await halt({ stop: "interrupted", slot: position });
					const overdue = expired();
					if (overdue) {
						expiredLink(overdue.slot);
						return await halt({ stop: overdue.reason, slot: overdue.slot });
					}
					const openStream = held.stream?.(handle);
					if (stage.mime === "video/mp4" && !openStream) return await stageChanged(position);
					const source = openStream ?? (await held.next(handle).catch(() => undefined));
					if (!source) return await stageChanged(position);
					const uploaded = await uploadWithRetries(
						{
							db,
							owner,
							id,
							provider,
							key,
							model,
							operation,
							files: planned.length,
							pin,
							upload,
							progress,
							record,
							now,
							random,
							sleep,
							signal,
							closing,
							expired,
							expiredLink,
							urls: () => [...sent.keys()],
						},
						{ position, stage, source },
					);
					if (uploaded.kind === "stop") return await halt(uploaded.end);
					const { verdict, pendingHold } = uploaded;
					// Row 11: confirmed storage with an unusable, expired or colliding URL.
					const unusable = async (stop: FileStop, other?: number) => {
						verdict.failed(stop === "expired-link" ? "expired" : "unusable");
						return halt({
							outcome: "unusable",
							pendingHold,
							stop,
							slot: position,
							...(other !== undefined && { other }),
						});
					};
					const use = receiptUse(provider, uploaded, now());
					if (use === "expired") return await unusable("expired-link");
					// H3 Max references require a usable deadline even for the first submission.
					if (referenceFiles && use === "first-use-only") return await unusable("unusable");
					// Element validation also rejects repeats. Keep both positions for Jobs.
					const other = sent.get(uploaded.url);
					if (live.elements && other !== undefined) return await unusable("duplicate", other);
					// A shared receipt must satisfy every position before we store it.
					if (live.accepts && !positions.every((target) => live.accepts?.(target, uploaded.url)))
						return await unusable("unusable");
					// A hosted URL equal to a reviewed URL or an earlier receipt makes the edit impossible.
					if (other !== undefined) return await unusable("duplicate", other);
					sent.set(uploaded.url, position);
					for (const target of positions)
						hosted.set(target, {
							url: uploaded.url,
							expiresAt: uploaded.expiresAt,
							unsafe: uploaded.unsafe,
						});
					// The receipt passed every slot check. A local write failure must not
					// erase this provider response from the attempt log.
					verdict.succeeded();
					if (pendingHold !== undefined)
						return await halt({ outcome: "stored", stop: "interrupted", pendingHold });
					if (!(await phases.stored(id, position, now()))) return false;
					// A Retry-After over 10 minutes stops the job; the stored copy stays recorded.
					if (uploaded.throttledUntil !== undefined)
						return await halt({ stop: "cooldown", slot: position, until: uploaded.throttledUntil });
				}
				return job;
			} finally {
				progress.clear(id);
				// A failed settlement still frees the buffer for the other provider.
				await held.release();
			}
		})();
		held.transferSettled?.();
		if (stopped) return finishWallet(stopped.job);
		if (!ready) return;
		const urls = live.slots.map((slot, index) =>
			slot.kind === "url" ? slot.url : (hosted.get(index + 1)?.url ?? ""),
		);
		const submission = buildFileSubmission(provider, live, [...urls]);
		if (!submission) return stop({ stop: "unusable" });
		// A shutdown during the last upload stops before the edit's destination is resolved.
		if (!(await phases.canPrepare(id)) || closing()) return stop({ stop: "interrupted" });
		const read = await pin(submission.request.url, 30_000).catch(() => null);
		if (!read) return stop({ stop: "destination" });
		const guard = guardFilePost(read, () => interrupted() ?? expired());
		let restoreBinding: Awaited<ReturnType<typeof sealInputHandoff>>;
		const handoff = await fileSendBoundary<Submission, SendStop>(
			db,
			provider,
			"edit",
			now,
			async (tx, time) => {
				const signer = await handoffSigner(tx, ready);
				if (signer === undefined || closing() || !(await startFileEdit(tx, id, owner, time)))
					return { reason: "interrupted" } as const;
				restoreBinding = await sealInputHandoff(
					tx,
					id,
					ready,
					submission.request,
					urls,
					signer,
					live.video === "toapis" ? live.save : undefined,
				);
			},
			() => submission.send(key, guard.read, senders),
			{
				check: guard.check,
				undo: async (tx, time) => {
					await restoreBinding?.(tx);
					await undoFileEdit(tx, id, owner, time);
				},
			},
		);
		if (handoff.stop) {
			const { reason } = handoff.stop;
			if (reason === "expired-link") expiredLink(handoff.stop.slot);
			return stop({
				stop: reason,
				slot: reason === "expired-link" ? handoff.stop.slot : null,
				until: reason === "cooldown" ? handoff.stop.until : null,
			});
		}
		const result = await handoff.receipt.catch(() => ({ kind: "unknown" }) as const);
		const time = now();
		const until =
			result.kind === "throttled" ? submitRetryAt(result.retryAfter, time, 1, random) : 0;
		if (until) await recordEditCooldown(db, provider, until);
		const job = await jobs.recordSubmission(
			id,
			result,
			now(),
			pollCadence[provider].initial,
			until,
			owner,
		);
		if (!job) return;
		if (job.state === "rejected") await finishWallet(job);
		schedule(job);
	};
}
