import { sql } from "drizzle-orm";
import { estimateReviewPrice, reviewPriceExpiry } from "../../../shared/image-studio/review-price";
import {
	type FilteringEvidence,
	filteringFields,
	queueEvidenceProblem,
} from "../../../shared/media-catalog/filtering";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import {
	flashEditOperation,
	seedanceEditOperation,
	seedanceOperation,
} from "../../../shared/media-catalog/registry";
import { accessLine } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { frameReviewLabels, roleMedia } from "../../../shared/video-studio/keyframes";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { previewVideo, type VideoRequest } from "../../../shared/video-studio/request";
import { saveAllowanceSeconds, saveLimitProblem } from "../../../shared/video-studio/save-profile";
import {
	seedanceSearchDisclosure,
	unknownVideoPriceAcceptance,
} from "../../../shared/video-studio/seedance-review";
import {
	editAcceptance,
	flashSourceAcceptance,
	flashTotalAcceptance,
} from "../../../shared/video-studio/source-edit";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { videoClaimWindowMs } from "../../db/poll-windows";
import { readPromptStorageIn } from "../../db/prompt-storage";
import { nextProviderStart } from "../../db/provider-gate";
import { availableReviewSignerIn } from "../../db/review-signature";
import { reviewManualTerms } from "../../providers/poyo/review-manuals";
import {
	flashEditAdmission,
	flashEditBlocker,
	flashEditEvidenceProblem,
	flashEditProvenance,
	flashPricingReference,
} from "../../providers/toapis/flash-edit";
import type { SubmitObject, ToapisVideoBody } from "../../providers/toapis/video";
import { seedance25TextEvidence } from "../../providers/toapis/video/seedance-25-text";
import type { CaptureBudget } from "../gallery/capture";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import { bodySnapshot } from "../prompts/snapshot";
import type { Inventory } from "../providers/inventory";
import {
	accessAt,
	type createVideoAccess,
	poyoAccessMessage,
	readVideoAccess,
	reviewVideoAccess,
	type VideoAccessEvidence,
	videoAccessRevision,
} from "../providers/video-access";
import {
	areaLimit,
	edgeLimit,
	type FrameAllowance,
	h3MaxWidescreenAllowance,
	movieByteLimit,
	videoByteLimit,
} from "../video-media/limits";
import {
	flashEditRevision,
	isH3MaxText,
	toapisVideoJobContract,
	videoJobContract,
} from "./contract";
import { h3DeliveryContract, h3Disclosures, productionH3Contract } from "./contracts/h3-delivery";
import { acceptedMediaClick, mediaBinding, signsMedia } from "./contracts/media-input";
import { hasOriginalClaim, originalBinding, originalClaim } from "./contracts/original-claim";
import { authenticH3Claim, authenticH3TrialReplay } from "./contracts/single-claim";
import { videoDispatchProof } from "./contracts/video-dispatch";
import { createQueueDrafts, type Editor, type QueueDrafts } from "./draft-queue";
import { h3ReviewId, h3Token, isProductionH3, reviewSigner, tokenFormat } from "./review-signature";
import { videoSelection } from "./video-selection";

/**
 * The provider request of one claimed video job. Only ToAPIs has a correlation ID, and an
 * uncorrelated row (G11a decision 2) sends none and names the submit objects it accepts.
 */
export type VideoTarget =
	| {
			provider: "toapis";
			body: ToapisVideoBody;
			business: string | null;
			objects?: readonly SubmitObject[];
			checkTaskPrivacy?: true;
			referenceKey?: QueueKey;
			/** A rule 6 row's acknowledgement statuses; with them, no `error` member is allowed. */
			statuses?: readonly string[];
	  }
	| { provider: "poyo"; body: PoyoVideoBody; referenceKey?: QueueKey };

function target(input: VideoRequest, business: string | null): VideoTarget | null {
	if ("input" in input.body)
		return business === null ? { provider: "poyo", body: input.body } : null;
	return business === null ? null : { provider: "toapis", body: input.body, business };
}

const h3WidescreenDisclosure =
	"Poyo.ai reports a 2,200 × 942 widescreen clip at 1080p. Gallery can save that size. A different clip above Gallery’s ordinary frame limits can still incur a charge and stays with Poyo.ai.";
function frameAllowance({ operation, body }: VideoRequest): FrameAllowance | undefined {
	if (
		isH3MaxText(operation.key) &&
		"input" in body &&
		body.model === "h3-max" &&
		body.input.resolution === "1080p" &&
		body.input.aspect_ratio === "21:9"
	)
		return h3MaxWidescreenAllowance;
	return undefined;
}

export const closedAbsentSendsField =
	"Queue is unavailable because this request still sends the filtering flag, which the provider's schema does not accept.";

/**
 * A closed-absent row must omit the filtering field. Every shipped video body sends it, so such a
 * shipped row stays blocked; a derived video body omits it after the acknowledgement. This guard
 * holds on its own, with the projection's gate open.
 */
export function closedAbsentProblem(evidence: FilteringEvidence, field: string, sent: object) {
	if (evidence.d4 !== "closed-absent") return null;
	return Object.hasOwn(sent, field) ? closedAbsentSendsField : null;
}

/** The ToAPIs access line a Review shows for its exact model. Poyo.ai keeps its balance note. */
function videoAccessLine(input: VideoRequest, evidence: VideoAccessEvidence) {
	if (evidence.provider !== "toapis") return null;
	return accessLine(evidence.access, input.operation.key.model, evidence.skipped);
}

export async function createVideoQueue(
	installation: Installation,
	access: ReturnType<typeof createVideoAccess>,
	dispatch: (id: string, key: string, target: VideoTarget, proof?: string) => Promise<void>,
	feeds = loadStudioPricingFeeds,
	now = Date.now,
	/** Runs a Review's automatic check on a stale snapshot. Without it, Review only reads. */
	inventory?: Pick<Inventory, "review">,
	/** Saves each new claim's prompt, and stops admission at shutdown. */
	prompts?: PromptClaims,
	readFlashEditAdmission = () => flashEditAdmission,
	drafts?: QueueDrafts,
	captureLimits?: CaptureBudget,
	// The owner runtime opts in. A guarded capture trial takes precedence.
	issueH3Originals = false,
) {
	const sign = await reviewSigner(installation);
	const members = createQueueDrafts(installation, sign, drafts, now);
	function draft(input: VideoRequest, credentialRevision: number, reviewed: string) {
		return {
			...input.operation.key,
			body: input.body,
			credentialRevision,
			contract: input.operation === flashEditOperation ? reviewed : input.operation.profile,
		};
	}
	const invalid = { error: "invalid" } as const;
	/** Shutdown has stopped admission; nothing was claimed or sent. */
	const closing = { error: "closing" } as const;
	// Each operation signs its own exact key; text-to-video keeps its original signature bytes.
	function signature(id: string, terms: string, owner: string, input: VideoRequest, signer = sign) {
		return signer("video-review-v1", id, terms, owner, input.operation.key, input.body, 1, 0);
	}
	function terms(
		input: VideoRequest,
		evidence: VideoAccessEvidence,
		pricing: Awaited<ReturnType<typeof feeds>>,
		time: number,
	) {
		const { provider } = input.operation.key;
		const flash = input.operation === flashEditOperation ? readFlashEditAdmission() : null;
		const flashProvenance = flash && !flashEditEvidenceProblem(flash) ? flashEditProvenance : null;
		const allowance = frameAllowance(input);
		const original = captureLimits
			? h3DeliveryContract(input, captureLimits)
			: issueH3Originals
				? productionH3Contract(input)
				: undefined;
		const text = input.operation === seedanceOperation;
		const search = text
			? {
					guides: seedance25TextEvidence(),
					tools: "tools" in input.options ? input.options.tools : null,
					acceptance: unknownVideoPriceAcceptance,
				}
			: null;
		const selection = videoSelection(input.operation.key.operation, input.options);
		const disclosures = original
			? h3Disclosures(original.delivery.notice)
			: flash
				? flashProvenance
					? [flashProvenance, ...input.disclosures]
					: []
				: [
						...(selection ? [selection] : []),
						...(search ? seedanceSearchDisclosure(search.tools === "web_search") : []),
						...input.disclosures,
						...(allowance ? [h3WidescreenDisclosure] : []),
					];
		const quote = estimateReviewPrice(
			pricing,
			{
				provider,
				operation: input.operation.mode,
				model:
					"descriptor" in input.operation ? input.operation.descriptor.rateKey : input.body.model,
				options: input.options,
				sourceCount: input.frames.length,
				sourceKinds: input.frames.map(({ role }) => roleMedia(role)),
			},
			{ count: 1, retryLimit: 0 },
			time,
		);
		const line = videoAccessLine(input, evidence);
		const record = evidence.provider === "poyo" ? evidence.record : null;
		const blockers = [
			queueEvidenceProblem(
				input.operation.evidence,
				input.operation.key.provider,
				input.disclosures,
			),
			closedAbsentProblem(
				input.operation.evidence,
				filteringFields[input.operation.key.provider],
				"input" in input.body ? input.body.input : input.body,
			),
			saveLimitProblem(input.operation),
			line ? (line.queues ? null : line.text) : record ? null : poyoAccessMessage,
			flash && flashEditBlocker(flash),
			search &&
				!search.guides &&
				"Seedance 2.5 text requests are on hold until Siluet verifies the generation guide, pricing and status evidence.",
		].filter((s): s is string => !!s);
		// Poyo.ai binds the model's current manual pin. ToAPIs binds its access and operation evidence.
		const digest =
			evidence.provider === "poyo"
				? sign(
						"video-terms-v1",
						record?.revision,
						record?.state ?? "disconnected",
						record?.checked_at,
						quote,
						disclosures,
						blockers,
						input.operation.save,
						...(allowance ? [allowance] : []),
						...reviewManualTerms(input.operation.key),
						...(original ? [original] : []),
					)
				: sign(
						"video-terms-v1",
						toapisOrigin,
						evidence.access.revision,
						evidence.access.state,
						evidence.access.checkedAt,
						quote,
						disclosures,
						blockers,
						input.operation.save,
						evidence.access.basis,
						...(search ? [search] : []),
						...(flash
							? [
									flash.page,
									flash.statusGuide,
									flash.pricingGuide,
									flashPricingReference,
									flashSourceAcceptance,
									flashTotalAcceptance,
									{
										outputCount: 1,
										format: "mp4",
										saveAllowanceSeconds,
										edgeLimit,
										areaLimit,
										videoByteLimit,
										movieByteLimit,
									},
								]
							: []),
					);
		return { quote, blockers, digest, line, allowance, disclosures, flashProvenance, original };
	}
	/** A Review. Only an opened Review runs the automatic check; a stale claim's answer only reads. */
	async function review(owner: string, input: VideoRequest, editor?: Editor, automatic = true) {
		const { provider } = input.operation.key;
		const { record, saved } = await access.current(provider);
		const checked =
			provider === "toapis" && inventory && automatic && saved
				? await inventory.review(input.operation.key, "video")
				: null;
		const pricing = await feeds(now());
		const render = async (tx: Pick<InstallationTransaction, "get">) => {
			const snapshot = await reviewVideoAccess(
				tx,
				input.operation.key,
				saved?.revision ?? null,
				record,
				checked,
				now(),
			);
			const time = now();
			const { quote, blockers, digest, line, disclosures, flashProvenance, original } = terms(
				input,
				accessAt(snapshot, time),
				pricing,
				time,
			);
			const id = original && "issuer" in original ? h3ReviewId() : crypto.randomUUID();
			return {
				token: [id, digest, signature(id, digest, owner, input)].join("."),
				quote,
				blockers,
				access: line && { state: line.state, text: line.text },
				disclosures,
				frames: frameReviewLabels(input.frames),
				preview: previewVideo(input),
				// An open tab may still have the previous edit consent when Queue refreshes a stale Review.
				...(input.operation === seedanceEditOperation && { acceptance: editAcceptance }),
				...(flashProvenance && {
					evidence: flashPricingReference,
					terms: flashSourceAcceptance,
					acceptance: flashTotalAcceptance,
				}),
			};
		};
		return members.issue(
			owner,
			editor,
			(digest) => draft(input, saved?.revision ?? 0, digest),
			render,
		);
	}
	type Review = Awaited<ReturnType<typeof review>>;
	function open(owner: string, input: VideoRequest): Promise<Extract<Review, { token: string }>>;
	function open(owner: string, input: VideoRequest, editor?: Editor): Promise<Review>;
	function open(owner: string, input: VideoRequest, editor?: Editor) {
		return review(owner, input, editor);
	}
	return {
		observe: members.observe,
		review: open,
		async submit(owner: string, input: VideoRequest, editor?: Editor) {
			const flash = input.operation === flashEditOperation;
			const acceptUnknown = "acceptUnknown" in input && input.acceptUnknown === true;
			const match =
				typeof input.token === "string" &&
				(tokenFormat.exec(input.token) ?? h3Token.exec(input.token));
			if (!match || !input.acceptTerms || (flash && !acceptUnknown)) return invalid;
			const [, id, reviewed, signed] = match;
			const accepted = sign(
				"video-accepted-v1",
				signed,
				input.acceptTerms,
				...(flash ? [acceptUnknown] : []),
			);
			const binding = members.verify(
				editor,
				signed,
				signature(id, reviewed, owner, input),
				accepted,
			);
			if (!binding) return invalid;
			const existing = sql`SELECT * FROM image_job WHERE id=${id}`;
			type Stored = ImageJob & { binding: string };
			const production = isProductionH3(id);
			const replay = async (row: Stored, tx: Parameters<typeof availableReviewSignerIn>[0]) => {
				if (!hasOriginalClaim(row))
					return acceptedMediaClick(row.binding) === binding ? { jobId: id } : invalid;
				if (row.binding !== originalBinding(binding)) return invalid;
				const authenticate = production ? authenticH3Claim : authenticH3TrialReplay;
				const signer = await availableReviewSignerIn(tx);
				return signer && (await authenticate(row, async () => signer)) ? { jobId: id } : invalid;
			};
			const prior = await installation.use(async (db) => {
				const row = await db.get<Stored>(existing);
				return row && replay(row, db);
			});
			if (prior) return prior;
			const context = await access.current(input.operation.key.provider);
			const { provider, operation } = input.operation.key;
			const stale = { error: "stale" } as const;
			const ticket = prompts?.enter();
			if (ticket === null) return closing;
			const claim = await members
				.claim(
					owner,
					editor,
					id,
					draft(input, context.saved?.revision ?? 0, reviewed),
					async (tx) => {
						const competing = await tx.get<Stored>(existing);
						if (competing) return replay(competing, tx);
						const snapshot = await readVideoAccess(
							tx,
							input.operation.key,
							context.saved?.revision ?? null,
							now(),
						);
						const pricing = await feeds(now());
						const until = await nextProviderStart(tx, provider, "submit", now());
						// A proof sealed with a lost or replaced key could never be checked, so its paid
						// result would be withheld. Read the key again before anything is sent.
						const signedMedia = signsMedia(input.operation.key);
						const sealsInput = production || signedMedia;
						const currentSigner = sealsInput ? await availableReviewSignerIn(tx) : sign;
						const time = now();
						const evidence = accessAt(snapshot, time);
						const revision = videoAccessRevision(evidence);
						const termsNow = terms(input, evidence, pricing, time);
						if (
							!context.saved ||
							revision !== context.saved.revision ||
							(flash && (evidence.provider !== "toapis" || evidence.access.state !== "listed")) ||
							production !== !!(termsNow.original && "issuer" in termsNow.original) ||
							termsNow.digest !== reviewed ||
							termsNow.blockers.length
						)
							return stale;
						if (until > time) return { error: "cooldown" as const, until };
						const business = provider === "toapis" ? `siluet-${crypto.randomUUID()}` : null;
						if (
							!currentSigner ||
							(sealsInput &&
								members.verify(
									editor,
									signed,
									signature(id, reviewed, owner, input, currentSigner),
									accepted,
								) !== binding)
						)
							return invalid;
						const send = target(input, business);
						if (!send) return invalid;
						// No blocker means the operation has a valid Save limit; the job keeps it.
						const save = input.operation.save?.seconds ?? null;
						let contract: string | null = null;
						if (termsNow.original)
							contract = originalClaim(
								sign,
								id,
								context.saved.revision,
								originalBinding(binding),
								termsNow.original,
							);
						else if (flash)
							contract = toapisVideoJobContract(
								flashEditOperation.key,
								reviewed,
								flashEditRevision,
								"mp4",
							);
						else if (termsNow.allowance)
							contract = videoJobContract(input.operation.key, null, {
								frameAllowance: termsNow.allowance,
							});
						const storedBinding = termsNow.original
							? originalBinding(binding)
							: signedMedia
								? mediaBinding(
										currentSigner,
										{
											id,
											...input.operation.key,
											business_id: business,
											contract,
											save_seconds: save,
										},
										binding,
										send.body,
									)
								: binding;
						const quote = JSON.stringify(termsNow.quote);
						const accepted_unknown = Number(termsNow.quote.status === "unknown");
						const proof = production
							? videoDispatchProof(
									sign,
									{
										id,
										revision: context.saved.revision,
										binding: storedBinding,
										quote,
										accepted_unknown,
									},
									context.saved.key,
									send,
								)
							: undefined;
						await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,state,created_at,poll_deadline,business_id,video_terms,save_seconds,contract)
					VALUES(${id},${storedBinding},${provider},${context.saved.revision},${input.body.model},${operation},${quote},${accepted_unknown},'submitting',${time},${time + videoClaimWindowMs},${business},${JSON.stringify(termsNow.disclosures)},${save},${contract})`);
						return {
							send,
							proof,
							key: context.saved.key,
							quoteExpiry:
								termsNow.original || input.operation === seedanceOperation
									? reviewPriceExpiry(termsNow.quote)
									: undefined,
							currentEvidence:
								input.operation === seedanceOperation
									? () => !!seedance25TextEvidence()
									: undefined,
							storage: prompts && (await readPromptStorageIn(tx)),
							listedAt:
								evidence.provider === "toapis"
									? (evidence.access.checkedAt ?? undefined)
									: undefined,
						};
					},
				)
				// The save is queued before the claim leaves admission, so shutdown drains it.
				.then((result) => {
					if ("storage" in result && result.storage)
						prompts?.save(id, result.storage, () =>
							bodySnapshot(
								"video",
								{ provider, model: input.body.model, operation },
								input.body as Parameters<typeof bodySnapshot>[2],
							),
						);
					return result;
				})
				.finally(() => ticket?.leave());
			// A stale claim answers with a fresh Review, which sends nothing to the provider.
			if ("error" in claim && claim.error === "stale") {
				const fresh = await review(owner, input, editor, false);
				return "token" in fresh ? { error: "stale" as const, review: fresh } : stale;
			}
			if (!("send" in claim) || !claim.send || typeof claim.key !== "string") return claim;
			await members.dispatch(id, () => dispatch(id, claim.key, claim.send, claim.proof));
			return { jobId: id };
		},
	};
}
