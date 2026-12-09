import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import {
	type FileStop,
	fileAttemptStore,
	type StopFileJob,
	startFileEdit,
	startFileUpload,
	undoFileEdit,
	undoFileUpload,
} from "../../db/file-attempt";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import {
	nextPoyoUploadStart,
	recordPoyoUploadStart,
	undoPoyoUploadStart,
} from "../../db/poyo-upload-window";
import { guardFilePost, pinFilePost } from "../../providers/file-post";
import { createPoyoImage } from "../../providers/poyo/image";
import type { ClaimHandle } from "../media-staging/stages";
import { submitRetryAt } from "../queue/submit-gate";
import type { FileDispatch } from "./request";
import { fileSendBoundary, recordEditCooldown } from "./send-boundary";
import { sendFileEdit, sendFileVideo, sendToapisFileVideo, uploadFile } from "./transfer";
import { createUploadProgress } from "./upload-progress";

type SendStop =
	| { reason: "interrupted" }
	| { reason: "expired-link"; slot: number }
	| { reason: "cooldown"; until: number };
type Hosted = { url: string; expiresAt?: number };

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
		edit = sendFileEdit,
		video = sendFileVideo,
		toapisVideo = sendToapisFileVideo,
		balance = createPoyoImage().balance,
		now = Date.now,
		random = Math.random,
		pin = pinFilePost,
		progress = createUploadProgress(),
	} = {},
) {
	const phases = fileAttemptStore(db, owner);
	const jobs = imageJobStore(db);
	return async (
		id: string,
		key: string,
		live: FileDispatch,
		held: ClaimHandle,
		closing: () => boolean = () => false,
	) => {
		const provider = live.input.provider;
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
		const expired = (): Extract<SendStop, { reason: "expired-link" }> | undefined => {
			const time = now();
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
			stopped = { job: await phases.stop(id, end, now()) };
		};
		const ready = await (async () => {
			try {
				if (referenceFiles) {
					if (!live.validateTemplate?.()) return await halt({ stop: "unusable" });
					if (!held.check)
						return await halt({ stop: "stage-changed", slot: live.files[0]?.position });
					const changed = await held.check();
					if (changed !== null)
						return await halt({ stop: "stage-changed", slot: live.positionOfHandle?.(changed) });
					if (closing()) return await halt({ stop: "interrupted" });
				}
				if (!(await jobs.beginDispatch(id, provider, now(), owner))) return false;
				if (provider === "poyo")
					await jobs.recordBefore(id, await balance(key).catch(() => null), now());
				// Image edits upload each file from its own stage; a frame job once per distinct file.
				const planned =
					live.uploads ??
					live.files.map(({ position }, handle) => ({ position, positions: [position], handle }));
				for (const { position, positions, handle } of planned) {
					const stage = live.files.find((file) => file.position === position)?.stage;
					if (!stage) return await halt({ stop: "stage-changed", slot: position });
					if (closing()) return await halt({ stop: "interrupted", slot: position });
					const overdue = referenceFiles ? expired() : undefined;
					if (overdue) return await halt({ stop: overdue.reason, slot: overdue.slot });
					const bytes = await held.next(handle).catch(() => null);
					if (!bytes) return await halt({ stop: "stage-changed", slot: position });
					const read = await pin(fileUploadRoutes[provider], 60_000).catch(() => null);
					if (!read) return await halt({ stop: "destination", slot: position });
					// Shutdown is checked again at transport handoff, after the marker commits.
					const guard = guardFilePost(
						read,
						() => interrupted() ?? (referenceFiles ? expired() : undefined),
					);
					let uploadStart: number | undefined;
					const handoff = await fileSendBoundary<Awaited<ReturnType<typeof upload>>, SendStop>(
						db,
						provider,
						"upload",
						now,
						async (tx, time) => {
							if (closing()) return { reason: "interrupted" };
							if (provider === "poyo") {
								const until = await nextPoyoUploadStart(tx, time);
								if (until > time) return { reason: "cooldown", until };
							}
							if (!(await startFileUpload(tx, id, owner, position, time)))
								return { reason: "interrupted" };
							if (provider === "poyo") uploadStart = await recordPoyoUploadStart(tx, time);
						},
						() =>
							upload(
								provider,
								key,
								stage,
								bytes,
								guard.read,
								progress.start(id, { position, total: bytes.length }),
							),
						{
							check: guard.check,
							undo: async (tx, time) => {
								await undoFileUpload(tx, id, owner, position, time);
								if (uploadStart !== undefined) await undoPoyoUploadStart(tx, uploadStart, time);
							},
						},
					);
					if (handoff.stop) {
						const { reason } = handoff.stop;
						const until = reason === "cooldown" ? handoff.stop.until : null;
						return await halt({
							stop: reason,
							slot: reason === "expired-link" ? handoff.stop.slot : position,
							until,
						});
					}
					const uploaded = await handoff.receipt.catch(() => ({ kind: "unknown" }) as const);
					if (uploaded.kind === "unknown") return await halt({ outcome: "unknown" });
					if (uploaded.kind === "rejected")
						return await halt({ outcome: "rejected", rejection: uploaded.reason });
					if (uploaded.kind === "stored") {
						const reason: FileStop =
							uploaded.reason === "expired-link" ? "expired-link" : "unusable";
						return await halt({ outcome: "unusable", stop: reason, slot: position });
					}
					if (referenceFiles) {
						if (!Number.isFinite(uploaded.expiresAt))
							return await halt({ outcome: "unusable", stop: "unusable", slot: position });
						if (uploaded.expiresAt !== undefined && uploaded.expiresAt <= now())
							return await halt({ outcome: "unusable", stop: "expired-link", slot: position });
					}
					// A receipt any of its slots' own constraints refuses is never stored.
					if (live.accepts && !positions.every((target) => live.accepts?.(target, uploaded.url)))
						return await halt({ outcome: "unusable", stop: "unusable", slot: position });
					// A hosted URL equal to a reviewed URL or an earlier receipt makes the edit impossible.
					const other = sent.get(uploaded.url);
					if (other !== undefined)
						return await halt({ outcome: "stored", stop: "duplicate", slot: position, other });
					sent.set(uploaded.url, position);
					for (const target of positions) hosted.set(target, uploaded);
					if (!(await phases.stored(id, position, now()))) return false;
				}
				return true;
			} finally {
				progress.clear(id);
				// Frees the buffer, the Poyo.ai upload slot and every copy not yet read.
				await held.release();
			}
		})();
		if (stopped) return finishWallet(stopped.job);
		if (!ready) return;
		const urls = live.slots.map((slot, index) =>
			slot.kind === "url" ? slot.url : (hosted.get(index + 1)?.url ?? ""),
		);
		const request = live.build(urls);
		// A filled request that fails either schema sends nothing; no slot is at fault alone.
		if (!request) return stop({ stop: "unusable" });
		// A shutdown during the last upload stops before the edit's destination is resolved.
		if (closing()) return stop({ stop: "interrupted" });
		const read = await pin(request.url, 30_000).catch(() => null);
		if (!read) return stop({ stop: "destination" });
		const guard = guardFilePost(read, () => interrupted() ?? expired());
		const handoff = await fileSendBoundary<Awaited<ReturnType<typeof edit>>, SendStop>(
			db,
			provider,
			"edit",
			now,
			async (tx, time) => {
				if (closing() || !(await startFileEdit(tx, id, owner, time)))
					return { reason: "interrupted" } as const;
			},
			() =>
				live.video === "toapis"
					? toapisVideo(key, request as Parameters<typeof toapisVideo>[1], guard.read)
					: live.video
						? video(key, request as Parameters<typeof video>[1], guard.read)
						: edit(provider, key, request as Parameters<typeof edit>[2], guard.read),
			{
				check: guard.check,
				undo: (tx, time) => undoFileEdit(tx, id, owner, time),
			},
		);
		if (handoff.stop) {
			const { reason } = handoff.stop;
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
			provider === "poyo" ? 2000 : 5000,
			until,
			owner,
		);
		if (!job) return;
		if (job.state === "rejected") await finishWallet(job);
		schedule(job);
	};
}
