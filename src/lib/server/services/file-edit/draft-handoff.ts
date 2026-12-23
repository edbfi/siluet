import { isKlingElementKey } from "../../../shared/gallery/kling-image-set";
import {
	isFilePlaceholderHost,
	isPublicReferenceUrl,
} from "../../../shared/image-studio/file-edit";
import { slotLabel } from "../../../shared/image-studio/references";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { flashEditOperation, seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import { miniImageAudioKey } from "../../../shared/media-catalog/toapis-video-rows";
import { extensionMp4Profile } from "../../../shared/media-staging/descriptor";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { isH3LocalReference } from "../../../shared/video-studio/h3-local-references";
import { seedanceRequest } from "../../../shared/video-studio/seedance";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import { draftHandoffState, startDraftHandoff, stopDraftHandoff } from "../../db/draft-copy";
import { fileAttemptStore } from "../../db/file-attempt";
import { contractSources } from "../../db/file-positions";
import { imageJobStore } from "../../db/image-job-store";
import { handoffSigner, sealInputHandoff } from "../../db/input-handoff";
import type { Installation } from "../../db/installation";
import { nanoBindingPrefix } from "../../db/nano-continuation";
import { submitCooldown } from "../../db/provider-gate";
import { extensionEnabled } from "../../db/runtime-installation";
import { isRecord } from "../../providers/connection-check";
import { guardFilePost, pinFilePost } from "../../providers/file-post";
import { usableUploadUrl } from "../../providers/file-upload";
import { type Submission, submitTimeoutMs } from "../../providers/image-job";
import { extensionUploadModel } from "../../providers/toapis/file-edit";
import { toapisVideoUploadUrl } from "../../providers/toapis/upload";
import { extensionBody } from "../../providers/toapis/video/extension";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { pollCadence } from "../jobs/providers/cadence";
import { measuredExtension } from "../media-staging/extension-stage";
import { bodySnapshot } from "../prompts/snapshot";
import { isExtensionClaim } from "../queue/contracts/seedance-extension";
import { sharedClosed } from "../queue/contracts/shared-video-binding";
import { awaitNanoRead, type NanoReadWait } from "../queue/nano-dispatch";
import { submitRetryAt } from "../queue/submit-gate";
import type { createDraftBatches } from "./draft-batches";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";
import { flashMp4Profile, measuredClip } from "./local-mp4";
import { receiptUse } from "./receipt";
import type { FileDispatch } from "./request";
import { fileSendBoundary, recordEditCooldown } from "./send-boundary";
import { matchesSourceUpload } from "./source-upload";
import {
	buildFileSubmission,
	type FileSenders,
	type FileSubmission,
	sendFileEdit,
} from "./submission";

type Batches = Pick<ReturnType<typeof createDraftBatches>, "read">;
type State = NonNullable<Awaited<ReturnType<typeof draftHandoffState>>>;
type Stop = Parameters<typeof stopDraftHandoff>[4];
export type DraftHandoff = {
	job: string;
	batch: string;
	key: string;
	/** Capture draftIdentity(draft).fingerprint with the accepted claim, including every role. */
	fingerprint: string;
	draft: ResolvedDraft;
	live: FileDispatch;
};

const unusable = { reason: "unusable" } as const;

/** Rebuild from the creator's scalars only. The signed snapshot also contains
 * the fixed wire values, which must agree with the regenerated body. */
function expectedExtension(draft: ResolvedDraft, urls?: readonly string[]) {
	const model = extensionUploadModel(draft);
	const [slot] = draft.slots;
	const { duration, resolution, generate_audio, watermark, seed } = draft.options;
	if (
		!model ||
		draft.slots.length !== 1 ||
		slot?.kind !== "file" ||
		slot.profile !== extensionMp4Profile ||
		slot.uploadContract !== toapisVideoUploadUrl ||
		!slot.stage.generation ||
		slot.mode.rotated ||
		slot.mode.wav ||
		slot.mode.width !== slot.mode.mp4?.width ||
		slot.mode.height !== slot.mode.mp4?.height ||
		slot.stage.transform !== (draft.cleaning.enabled ? "none" : "original") ||
		slot.mode.revision !== draft.cleaning.revision ||
		!measuredExtension(slot.mode.mp4, model, duration)
	)
		return null;
	const body = extensionBody(
		model,
		{
			prompt: draft.prompt,
			duration,
			resolution,
			generate_audio,
			watermark,
			...(Object.hasOwn(draft.options, "seed") && { seed }),
		},
		urls,
	);
	if (!body || body.prompt !== draft.prompt) return null;
	const snapshot = bodySnapshot("video", draft, body);
	return canonicalJson(snapshot.draft.options) === canonicalJson(draft.options) ? body : null;
}

export function matchesDraft(live: FileDispatch, draft: ResolvedDraft) {
	if (draft.operation === "video-extension") {
		const body = expectedExtension(draft);
		if (
			!body ||
			live.input.provider !== draft.provider ||
			live.video !== "toapis" ||
			!live.matchesExtension?.(draft, body)
		)
			return false;
	} else if (
		(live.video === "toapis" && live.matchesExtension) ||
		draft.slots.some(
			(slot) =>
				slot.kind === "file" && (slot.mode.mp4?.extension || slot.profile === extensionMp4Profile),
		)
	)
		return false;
	if (
		seedanceReferenceKind(draft) === "image-audio" &&
		(live.video !== "toapis" ||
			live.files.length !== 1 ||
			live.files[0].position !== draft.slots.length ||
			draft.slots.some((slot, i) =>
				i === draft.slots.length - 1
					? slot.kind !== "file" ||
						slot.role !== "reference_audio" ||
						slot.stage.mime !== "audio/wav"
					: slot.kind !== "url" || slot.role !== "reference_image",
			))
	)
		return false;
	const roles = contractSources(draft.contract, draft.slots.length, draft.operation);
	if (live.elements || (roles && "elementViews" in roles)) {
		if (
			!isKlingElementKey(draft) ||
			!live.elements ||
			!roles ||
			canonicalJson(roles) !== canonicalJson(live.elements) ||
			draft.slots.some(({ role }, i) => role !== slotLabel(i + 1, roles))
		)
			return false;
	}
	if (
		draft.model === flashEditOperation.key.model &&
		draft.operation === flashEditOperation.key.operation
	) {
		const [slot] = draft.slots;
		if (
			draft.provider !== flashEditOperation.key.provider ||
			draft.route !== flashEditOperation.key.route ||
			slot?.kind !== "file" ||
			slot.profile !== flashMp4Profile.id ||
			!slot.mode.mp4 ||
			!measuredClip(slot.mode.mp4, false, "flash")
		)
			return false;
	}
	return (
		matchesSourceUpload(live, draft.model, draft.operation, draft.route) &&
		(live.files[0]?.stage.mime !== "video/mp4" ||
			(draft.route === seedanceEditOperation.key.route &&
				draft.slots.every((slot) => slot.role === "reference_video"))) &&
		live.slots.length === draft.slots.length &&
		live.slots.every((slot, index) => {
			const accepted = draft.slots[index];
			return slot.kind === "url"
				? accepted.kind === "url" && slot.url === accepted.url.trim()
				: accepted.kind === "file" && canonicalJson(slot.stage) === canonicalJson(accepted.stage);
		})
	);
}

function fill(
	{ job, batch, draft, live, fingerprint, key }: DraftHandoff,
	state: State,
	batches: Batches,
	now: number,
): Stop | (FileSubmission & { urls: string[] }) {
	if (state.key_changed) return { reason: "key-changed" };
	const { provider } = draft;
	const identity = draftIdentity(draft);
	const h3 = isH3LocalReference(draft);
	const mini = seedanceReferenceKind(draft);
	const wav = mini === "image-audio";
	if (
		!key ||
		identity.fingerprint !== fingerprint ||
		provider !== state.provider ||
		provider !== live.input.provider ||
		state.model !== draft.model ||
		state.operation !== draft.operation ||
		state.contract !== draft.contract ||
		state.revision !== draft.credentialRevision ||
		state.file_references !== draft.slots.length ||
		identity.files.length !== state.slots.length ||
		live.files.length !== state.slots.length ||
		!matchesDraft(live, draft) ||
		h3 !== (live.video === true && !!live.referenceFiles) ||
		(h3 && live.video === true && !live.validateTemplate?.())
	)
		return unusable;
	const urls = live.slots.map((slot) => (slot.kind === "url" ? slot.url : ""));
	const seen = new Map<string, number>();
	for (const [i, slot] of live.slots.entries()) {
		if (slot.kind !== "url") continue;
		if (!isPublicReferenceUrl(slot.url)) return unusable;
		const other = seen.get(slot.url);
		if (other === undefined) seen.set(slot.url, i + 1);
		else if (!h3 && !wav) return { reason: "duplicate", slot: i + 1, other };
	}
	for (const [i, s] of state.slots.entries()) {
		const { position, first } = identity.files[i];
		const file = live.files[i];
		const slot = live.slots[position - 1];
		if (
			s.batch_id !== batch ||
			s.position !== position ||
			s.file !== first ||
			file.position !== position ||
			slot.kind !== "file" ||
			canonicalJson(file.stage) !== canonicalJson(slot.stage)
		)
			return unusable;
		if (s.retired === "expired" || (s.expires_at !== null && s.expires_at <= now))
			return { reason: "expired-link", slot: first };
		const receipt = batches.read(job, { batch, file: first, copy: s.copy });
		if (
			receipt?.kind !== "ready" ||
			s.retired === "unreadable" ||
			s.expires_at !== (receipt.expiresAt ?? null)
		)
			return { ...unusable, slot: position };
		const use = receiptUse(provider, receipt, now);
		if (use === "expired") return { reason: "expired-link", slot: first };
		if (
			(use === "first-use-only") !== (s.retired === "first-use") ||
			(use === "first-use-only" && (h3 || s.granted_to !== job))
		)
			return { ...unusable, slot: position };
		const { url } = receipt;
		if (
			!usableUploadUrl(url, file.stage.mime) ||
			isFilePlaceholderHost(new URL(url).hostname) ||
			(live.accepts && !live.accepts(position, url))
		)
			return { ...unusable, slot: position };
		const other = seen.get(url);
		if (
			other !== undefined &&
			(other !== first ||
				!live.uploads?.some((u) => u.position === first && u.positions.includes(position)))
		)
			return { reason: "duplicate", slot: position, other };
		seen.set(url, first);
		urls[position - 1] = url;
	}
	const submission = buildFileSubmission(provider, live, [...urls]);
	if (!submission) return unusable;
	const { request } = submission;
	if (
		draft.route !== `POST ${new URL(request.url).pathname}` ||
		request.body.model !== draft.model ||
		state.business_id !== ("business" in request ? request.business : null)
	)
		return unusable;
	const fields = "input" in request.body ? request.body.input : request.body;
	if (!isRecord(fields) || (fields.prompt ?? "") !== draft.prompt) return unusable;
	if (mini === "video" || wav) {
		const row = toapisVideoQueueRowFor(
			wav ? miniImageAudioKey : { ...miniTextKey, operation: "video-reference-to-video" },
		);
		if (!row) return unusable;
		const { model, operation, prompt, options } = draft;
		const validated = validateDerivedVideoDraft(row, {
			model,
			operation,
			prompt,
			options,
			references: urls,
		});
		if (
			!validated.ok ||
			canonicalJson(request.body) !==
				canonicalJson(buildToapisDerivedVideoBody(row, validated.draft))
		)
			return unusable;
	} else if (draft.operation === "video-extension") {
		const expected = expectedExtension(draft, urls);
		if (!expected || canonicalJson(request.body) !== canonicalJson(expected)) return unusable;
	} else if (live.files[0]?.stage.mime === "video/mp4") {
		const { resolution, generate_audio } = draft.options;
		const expected = seedanceRequest(
			draft.model === flashEditOperation.key.model ? flashEditOperation : seedanceEditOperation,
			{
				resolution,
				generate_audio,
				frames: [{ role: "reference_video", url: urls[0] }],
			},
			draft.prompt,
		);
		if (!expected || canonicalJson(request.body) !== canonicalJson(expected.body)) return unusable;
	}
	return { ...submission, urls };
}

/** Run only for members with settled copies. The runtime keeps the captured key
 * through settlement and owns wallet completion, tracking and place release. */
export function createDraftHandoff(
	db: Installation,
	owner: string,
	batches: Batches,
	{
		pin = pinFilePost,
		now = Date.now,
		random = Math.random,
		shutdown,
		balance,
		...senders
	}: FileSenders & {
		pin?: typeof pinFilePost;
		now?: () => number;
		random?: () => number;
		shutdown?: AbortSignal;
		balance?: (key: string) => Promise<string | null>;
	} = {},
) {
	const jobs = imageJobStore(db);
	const attempts = fileAttemptStore(db, owner);
	return async (input: DraftHandoff) => {
		const member = { ...input };
		const {
			job,
			key,
			draft: { provider },
		} = member;
		const state = await db.use((tx) => draftHandoffState(tx, owner, job));
		if (!state) return;
		const interrupted = () =>
			shutdown?.aborted ||
			sharedClosed({ id: job, binding: state.binding, contract: state.contract }) ||
			(isExtensionClaim(state) && !extensionEnabled(db));
		const stop = async (reason: Stop) => {
			const stopped = await db.use((c) =>
				c.transaction((tx) => stopDraftHandoff(tx, owner, job, now(), reason), {
					behavior: "immediate",
				}),
			);
			if (stopped) return jobs.get(job);
		};
		// A rejected template cannot leave a claim waiting indefinitely. Keep
		// validation failures separate from errors recording the durable boundary.
		const validate = (current: State, time: number) => {
			try {
				return fill(member, current, batches, time);
			} catch {
				return unusable;
			}
		};
		if (interrupted()) return stop({ reason: "interrupted" });
		const initial = validate(state, now());
		if ("reason" in initial) return stop(initial);
		const { request, urls } = initial;
		const nano = member.live.nano;
		const unconfirmed = { reason: "continuation-unconfirmed" } as const;
		const receiptDeadline = Math.min(...state.slots.map((s) => s.expires_at ?? Infinity));
		let send = initial.send;
		if (!!nano !== state.binding.startsWith(nanoBindingPrefix)) return stop(unconfirmed);
		if (nano) {
			if (nano.id !== job || !shutdown) return stop(unconfirmed);
			const refused = await nano.preflight(shutdown, receiptDeadline);
			if (refused) {
				const time = now();
				if (refused.reason === "continuation-unconfirmed" && time >= receiptDeadline) {
					const expired = validate(state, time);
					if ("reason" in expired) return stop(expired);
				}
				return stop(refused);
			}
		}

		// A sibling can force a fresh pin. All pins share one model deadline.
		const modelUntil = nano ? now() + submitTimeoutMs : Infinity;
		const monotonicUntil = nano ? performance.now() + submitTimeoutMs : Infinity;
		const waitUntil = Math.min(modelUntil, receiptDeadline);
		// A sharing-only member has no grant. Read outside the send lock and
		// commit the observation only if this member wins the final boundary.
		let before: { balance: string; at: number } | undefined;
		if (provider === "poyo" && balance && state.slots.every((s) => s.granted_to !== job)) {
			const until = await db.use((tx) => submitCooldown(tx, provider));
			if (until > now()) return stop({ reason: "cooldown", until });
			if (!(await attempts.canPrepare(job)) || interrupted())
				return stop({ reason: "interrupted" });
			const starting = await balance(key).catch(() => null);
			if (starting !== null) before = { balance: starting, at: now() };
		}
		if (!(await attempts.canPrepare(job)) || interrupted()) return stop({ reason: "interrupted" });
		// The database lease serializes retirement through transport handoff.
		// Expiry, shutdown and memory eviction can still win after the durable marker.
		let eligible = nano?.canWait;
		const check = (): Stop | undefined => {
			if (interrupted()) return { reason: "interrupted" };
			if (eligible && !eligible()) return unconfirmed;
			const time = now();
			for (const slot of state.slots) {
				if (slot.expires_at !== null && time >= slot.expires_at)
					return { reason: "expired-link", slot: slot.file };
				const receipt = batches.read(job, {
					batch: slot.batch_id,
					file: slot.file,
					copy: slot.copy,
				});
				if (
					!receipt ||
					receipt.url !== urls[slot.position - 1] ||
					(receipt.expiresAt ?? null) !== slot.expires_at
				)
					return { ...unusable, slot: slot.position };
			}
			if (nano && (time >= modelUntil || performance.now() >= monotonicUntil)) return unconfirmed;
		};
		let withdrawn = false;
		let restoreBinding: Awaited<ReturnType<typeof sealInputHandoff>>;
		const attempt = async () => {
			const remaining = nano
				? Math.floor(Math.min(monotonicUntil - performance.now(), modelUntil - now()))
				: submitTimeoutMs;
			if (remaining <= 0) return { stop: check() ?? unconfirmed };
			let read: Awaited<ReturnType<typeof pin>>;
			try {
				read = await pin(request.url, remaining);
			} catch {
				return { stop: (nano && check()) ?? ({ reason: "destination" } as const) };
			}
			const guard = guardFilePost<Stop>(read, check);
			return fileSendBoundary<Submission, Stop | NanoReadWait>(
				db,
				provider,
				"edit",
				now,
				async (tx, time) => {
					const current = await draftHandoffState(tx, owner, job);
					if (!current) return { reason: "interrupted" };
					const checked = validate(current, time);
					if ("reason" in checked) return checked;
					if (canonicalJson(request) !== canonicalJson(checked.request)) return unusable;
					if (nano) {
						const final = await nano.request(tx, checked.urls, checked.request, key);
						if (!final) return unconfirmed;
						if ("reason" in final) return final;
						eligible = nano.valid;
						send = (key, read, { edit = sendFileEdit }) => edit("toapis", key, final, read);
					}
					const signer = await handoffSigner(tx, current);
					if (
						signer === undefined ||
						!(await startDraftHandoff(
							tx,
							owner,
							job,
							time,
							before,
							extensionEnabled(db),
							current.operation === "video-extension" ? checked.urls[0] : undefined,
						))
					)
						return { reason: "interrupted" };
					restoreBinding = await sealInputHandoff(
						tx,
						job,
						current,
						checked.request,
						checked.urls,
						signer,
						member.live.video === "toapis" ? member.live.save : undefined,
					);
				},
				// Enter the adapter synchronously under the fence. Even a synchronous
				// throw can lose an acknowledgement and must never reopen the claim.
				async () => send(key, guard.read, senders),
				{
					check: guard.check,
					undo: async (tx, time) => {
						await restoreBinding?.(tx);
						withdrawn = await stopDraftHandoff(
							tx,
							owner,
							job,
							now(),
							guard.check() ?? { reason: "interrupted" },
							{
								at: time,
								extensionContract: state.operation === "video-extension" ? state.contract : null,
							},
						);
					},
				},
			);
		};
		let handoff = await attempt();
		while (handoff.stop?.reason === "parent-read") {
			if (!(await awaitNanoRead(handoff.stop, now, shutdown, waitUntil)) || now() >= waitUntil)
				return stop(check() ?? unconfirmed);
			handoff = await attempt();
		}
		if (handoff.stop) return withdrawn ? jobs.get(job) : stop(handoff.stop);
		const result = await handoff.receipt.catch(() => ({ kind: "unknown" }) as const);
		const until =
			result.kind === "throttled" ? submitRetryAt(result.retryAfter, now(), 1, random) : 0;
		if (until) await recordEditCooldown(db, provider, until);
		return jobs.recordSubmission(job, result, now(), pollCadence[provider].initial, until, owner);
	};
}
