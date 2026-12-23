// The recoverable contract a claimed catalog job stores (catalog engine spec, "Claims and
// replay"): enough to dispatch, recover and save from storage after a re-pin removes its row.

import {
	type ExtMediaCounts,
	isExtMediaCounts,
	isExtMediaJob,
	isExtMixed,
	isExtMixedJob,
	isExtReference,
	isExtReferenceJob,
	issuedExtLimit,
} from "#lib/shared/media-catalog/seedance-ext.ts";
import {
	orderedSetSave,
	readSetSave,
	type SetMime,
	type SetSave,
	sameSetSave,
	setBounds,
} from "../../../shared/gallery/image-set";
import {
	elementLimits,
	isKlingElementKey,
	isKlingSet,
	klingSeriesSave,
} from "../../../shared/gallery/kling-image-set";
import { profileNameOf } from "../../../shared/gallery/limits";
import type { ImageTemplate } from "../../../shared/image-studio/derived-request";
import { poyoImageUrl } from "../../../shared/image-studio/poyo-derived";
import {
	elementLabel,
	elementSources,
	type SlotSources,
} from "../../../shared/image-studio/references";
import { toapisImageUrl } from "../../../shared/image-studio/toapis-derived";
import { isFlashFrame } from "../../../shared/media-catalog/flash-frames";
import { expectedImageType } from "../../../shared/media-catalog/formats";
import {
	type FrameRole,
	isFrameOperation,
	operationRoles,
} from "../../../shared/media-catalog/frame-roles";
import { isH3Frame } from "../../../shared/media-catalog/h3-frames";
import { isHailuoFrame, isHailuoText } from "../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame, isHappyHorseReference } from "../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../shared/media-catalog/happywan";
import { isToapisHappyWanReference } from "../../../shared/media-catalog/happywan-reference";
import { imageCountFor } from "../../../shared/media-catalog/image-counts";
import { isLegacyKlingFrame } from "../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../shared/media-catalog/magi";
import {
	isMuseImage2Edit,
	isMuseKey,
	isToapisMuseImage,
	museImage2Max,
} from "../../../shared/media-catalog/muse";
import { isHappyWanReference } from "../../../shared/media-catalog/poyo-happywan";
import { flashEditOperation, isFlashEditKey } from "../../../shared/media-catalog/registry";
import { isSeedance2Frame, isSeedance2Text } from "../../../shared/media-catalog/seedance-2-frames";
import { isWan26Generation } from "../../../shared/media-catalog/toapis-wan26";
import { videoQueueRevision } from "../../../shared/media-catalog/video-queue";
import { isViduFrame } from "../../../shared/media-catalog/vidu-frames";
import {
	h3ReferenceLimit,
	isH3LocalReference,
} from "../../../shared/video-studio/h3-local-references";
import {
	klingReferenceKey,
	klingReferences,
	withinKlingLimits,
} from "../../../shared/video-studio/kling-references";
import {
	isSeedanceImageAudioCounts,
	type SeedanceMediaCounts,
	seedanceReferenceKind,
} from "../../../shared/video-studio/seedance-references";
import { wanGuidance } from "../../../shared/video-studio/wan-guidance";
import { contractSources, localizedSources } from "../../db/file-positions";
import { textFrameIssuers } from "../../providers/poyo/text-frame-calibrations";
import {
	type TextFrameIssuer,
	textFrameCell,
	textFrameModel,
	textFrameProfiles,
} from "../../providers/poyo/text-frame-qualification";
import { type FrameAllowance, h3MaxWidescreenAllowance } from "../video-media/limits";
import { contracts, contractsFor } from "./contracts/adapters";
import { type frameInputProof, requiresInputProof, signsReferences } from "./contracts/frame-input";
import {
	issuedExtMixed,
	issuedKlingLimits,
	issuedMini,
	issuedReferenceLimit,
	issuedSubjectCounts,
	type SubjectCounts,
} from "./contracts/issued-references";
import { issuedClips } from "./contracts/poyo-input-v2";

const { adapter: poyoVideoAdapter, statusRoute } = contracts.poyo.video;
const { adapter: toapisVideoAdapter, statusRoute: toapisVideoStatusRoute } = contracts.toapis.video;
const toapisVideoSubmitRoute = "POST /v1/videos/generations";
export const flashEditRevision = "g11d-v1";

type OperationKey = {
	readonly provider: string;
	readonly model: string;
	readonly route: string;
	readonly operation: string;
};

/** Read Save requirements from the same wire fields sent to each provider. */
export function derivedImageOutput(request: ImageTemplate): {
	format: string | undefined;
	count: number;
} {
	function output(format: unknown, n: unknown) {
		return {
			format: typeof format === "string" ? format : undefined,
			count: typeof n === "number" ? n : 1,
		};
	}
	switch (request.url) {
		case poyoImageUrl: {
			const { input } = request.body;
			return output(input.output_format, input.n);
		}
		case toapisImageUrl: {
			const { body } = request;
			const options = body.metadata?.imageOutputOptions;
			const mime =
				options && typeof options === "object" && "mimeType" in options
					? options.mimeType
					: undefined;
			return output(body.output_format ?? body.metadata?.output_format ?? mime, body.n);
		}
	}
}

/**
 * The contract for one image claim. A shipped operation has no projection row, so its row
 * digest is null; a derived row binds its queue row's contract digest. Persist ordered role counts
 * so Jobs can name the slots, including the total for link-only mask and element layouts.
 */
export function imageJobTerms(
	operationKey: OperationKey,
	rowDigest: string | null,
	sentFormat: string | undefined,
	sources?: SlotSources,
	images = 1,
	total?: number,
) {
	const museEdit = isMuseImage2Edit(operationKey);
	if (museEdit && (sources || !isReferenceCount(total, museImage2Max)))
		throw new Error("Invalid Muse Image 2 reference count.");
	const localized =
		operationKey.operation === "localized-mask-image-edit" || (sources && "masks" in sources);
	const mask = localized && localizedSources(operationKey, sources, total);
	if (localized && (!mask || sentFormat !== undefined))
		throw new Error("Mask positions do not match the reviewed edit.");
	const elements = sources && "elementViews" in sources ? sources : undefined;
	if (
		elements &&
		(!isKlingElementKey(operationKey) ||
			(isKlingSet(operationKey) && (images === 1 || sentFormat !== undefined)) ||
			elementSources(total ?? 0, elements.elementViews, ...elementLimits(operationKey))
				?.references !== elements.references)
	)
		throw new Error("Element positions do not match the reviewed edit.");
	const configured = contractsFor(operationKey.provider)?.image;
	if (!configured) throw new Error("Unknown image provider.");
	const { revision, adapter, statusRoute } = configured;
	const expected = expectedImageType(sentFormat, operationKey)?.type ?? null;
	const save = orderedSetFor(operationKey, images, expected);
	// Queue builds only a count its operation offers: one image, or a set it saves under.
	if (images !== 1 && !save)
		throw new Error(`${operationKey.model} does not offer ${images} images.`);
	return {
		v: 1,
		operationKey,
		revision,
		rowDigest,
		adapter,
		statusRoute,
		result: {
			envelope: adapter,
			responseModel:
				operationKey.provider === "toapis" && isToapisMuseImage(operationKey.model)
					? operationKey.model
					: "none",
		},
		formats: { sent: sentFormat ?? null, expected },
		...(museEdit && { references: total }),
		...(mask
			? { references: total, sources: mask }
			: elements
				? {
						references: total,
						sources: { references: elements.references, elementViews: elements.elementViews },
					}
				: sources &&
					"guides" in sources && {
						sources: { references: sources.references, guides: sources.guides },
					}),
		...(save && { save }),
	};
}

export function imageJobContract(...args: Parameters<typeof imageJobTerms>) {
	return JSON.stringify(imageJobTerms(...args));
}

/** Only a validated element contract names image roles on an upload. */
export function uploadRole(
	contract: string | null | undefined,
	position: number,
	total: number | null = null,
	operation?: string | null,
): { role: string } | Record<string, never> {
	const role = contract && elementLabel(position, contractSources(contract, total, operation));
	return role ? { role } : {};
}

/** The v1 envelope shared by ordinary and scoped video claims. */
export function poyoVideoContract(
	operationKey: OperationKey,
	rowDigest: string | null,
	revision = videoQueueRevision,
) {
	return {
		v: 1,
		operationKey,
		revision,
		rowDigest,
		adapter: poyoVideoAdapter,
		statusRoute,
		result: { envelope: poyoVideoAdapter, responseModel: "none" },
	};
}

/**
 * The contract JSON for one Poyo video claim. A built-in claim with a frame allowance
 * has no projection row; a derived claim is bound to its queue row’s contract digest. A frame
 * claim also stores its frames' roles (G8), and a local-frame claim whose file fills more than one
 * frame stores the share map last (G8c), `{"2": 1}`, so Jobs names each frame after a restart; a
 * reference claim stores its reference count and, on Kling 4.0, ordered subject view counts. Older contracts read
 * unchanged.
 */
export function videoJobContract(
	operationKey: OperationKey,
	rowDigest: string | null,
	{
		frames,
		shared,
		references,
		subjectViews,
		namedSubjects,
		referenceVideo,
		referenceVideos,
		referenceAudio,
		frameAllowance,
		frameCell,
	}: {
		frames?: readonly FrameRole[];
		shared?: Readonly<Record<string, number>>;
		references?: number;
		subjectViews?: readonly number[];
		namedSubjects?: SubjectCounts;
		referenceVideo?: boolean;
		referenceVideos?: number;
		referenceAudio?: boolean;
		frameAllowance?: FrameAllowance;
		frameCell?: { resolution: "1080p"; aspect_ratio: string };
	} = {},
) {
	return JSON.stringify({
		...poyoVideoContract(operationKey, rowDigest),
		...(frames?.length && { frames }),
		...(references && { references }),
		...(subjectViews && { subjectViews }),
		...(namedSubjects?.length && { namedSubjects }),
		...(referenceVideo && { referenceVideo: true }),
		...(referenceVideos && { referenceVideos }),
		...(referenceAudio !== undefined && { referenceAudio }),
		...(shared && Object.keys(shared).length && { shared }),
		...(frameAllowance && { frameAllowance }),
		...(frameCell && { frameCell }),
	});
}

/**
 * A reviewed ToAPIs video claim retains the contract facts required after a catalog re-pin.
 * The operation supplies the roles without retaining frame URLs. A reference claim stores its
 * count, and the image-and-audio key its per-medium counts (G11c). Save's duration remains in
 * the job's save_seconds column.
 */
export function toapisVideoJobContract(
	operationKey: OperationKey & {
		readonly provider: "toapis";
		readonly route: typeof toapisVideoSubmitRoute;
	},
	rowDigest: string,
	revision: string,
	sentFormat?: "mp4",
	{
		references,
		referenceLimit,
		mediaCounts,
		uncorrelated,
		submitObjects,
		containerChecked,
		imageInput,
		wanInputs,
	}: {
		references?: number;
		referenceLimit?: number;
		mediaCounts?: SeedanceMediaCounts | HappyWanMediaCounts | ExtMediaCounts;
		/** Decision 2: no business ID; the job reads only by its acknowledged task ID. */
		uncorrelated?: true;
		/**
		 * The acknowledgement objects this job accepted at submission, stored whatever the recovery
		 * as a record of the rule it was submitted under. Uncorrelated recovery requires them.
		 */
		submitObjects?: readonly ToapisSubmitObject[];
		/** The container rests on a paid check, so a completed `format` other than MP4 is held. */
		containerChecked?: true;
		imageInput?: ReturnType<typeof frameInputProof>;
		wanInputs?: { v: 1; audio: boolean };
	} = {},
) {
	const { provider, model, route, operation } = operationKey;
	const frames = isFrameOperation(operation) ? operationRoles[operation] : undefined;
	return JSON.stringify({
		v: 1,
		operationKey: { provider, model, route, operation },
		revision,
		rowDigest,
		adapter: toapisVideoAdapter,
		statusRoute: toapisVideoStatusRoute,
		result: { envelope: toapisVideoAdapter, responseModel: model },
		formats: { sent: sentFormat ?? null, expected: "video/mp4" },
		...(frames && { frames }),
		...(references && { references }),
		...(referenceLimit && { referenceLimit }),
		...(mediaCounts && { mediaCounts }),
		...(uncorrelated && { recovery: "uncorrelated" }),
		...(submitObjects && { submitObjects }),
		...(containerChecked && { container: "checked" }),
		...(imageInput && { imageInput }),
		...(wanInputs && { wanInputs }),
	});
}

type ToapisSubmitObject = "generation.task" | "video";
const submitObjectValues: readonly unknown[] = ["generation.task", "video"];

/** Whether stored submit objects are a non-empty list of distinct known values. */
const knownSubmitObjects = (submitObjects: unknown) =>
	Array.isArray(submitObjects) &&
	submitObjects.length > 0 &&
	new Set(submitObjects).size === submitObjects.length &&
	submitObjects.every((object) => submitObjectValues.includes(object));

/**
 * A stored recovery is absent (business-ID lookup), with or without known submit objects, or
 * uncorrelated with known submit objects.
 */
function matchesToapisRecovery(contract: StoredContract) {
	const { recovery, submitObjects, container } = contract;
	if (container !== undefined && container !== "checked") return false;
	if (recovery === undefined)
		return submitObjects === undefined || knownSubmitObjects(submitObjects);
	return recovery === "uncorrelated" && knownSubmitObjects(submitObjects);
}

/**
 * How a ToAPIs video contract recovers, read once: by its business ID, or uncorrelated (G11a
 * decision 2), read only by its acknowledged task ID; and whether its container rests on a paid
 * check (rule 3), so a completed `format` other than MP4 is held. Null on a contract whose
 * recovery or container is unknown, or that does not parse, never throwing.
 */
export function contractRecovery(contract: string | null) {
	if (contract === null) return null;
	try {
		const stored = JSON.parse(contract) as StoredContract | null;
		if (!stored || !matchesToapisRecovery(stored)) return null;
		return {
			mode:
				stored.recovery === "uncorrelated" ? ("uncorrelated" as const) : ("business-id" as const),
			containerChecked: stored.container === "checked",
			...(isFlashEditKey(stored.operationKey) && { flashEdit: true as const }),
			...(stored.operationKey &&
				requiresInputProof(stored.operationKey) && {
					frameInput: {
						key: stored.operationKey,
						proof: stored.imageInput,
						...(isExtReference(stored.operationKey) && {
							rowDigest: stored.rowDigest,
							revision: stored.revision,
							referenceLimit: stored.referenceLimit,
						}),
						...(isExtMixed(stored.operationKey) && {
							rowDigest: stored.rowDigest,
							revision: stored.revision,
							mediaCounts: stored.mediaCounts,
						}),
						references: stored.references,
					},
				}),
			...(isSeedance2Text(stored.operationKey) && { strictMp4: "seedance-text" as const }),
			...((isSeedance2Frame(stored.operationKey) || isFlashFrame(stored.operationKey)) && {
				strictMp4: "seedance-frame" as const,
			}),
			...((isHappyWanKey(stored.operationKey) || isHailuoText(stored.operationKey)) && {
				strictMp4: "primary" as const,
			}),
			...((isHappyHorseFrame(stored.operationKey) ||
				requiresInputProof(stored.operationKey) ||
				(isWan26Generation(stored.operationKey) &&
					stored.wanInputs?.v === 1 &&
					stored.wanInputs.audio === true)) && {
				strictMp4: "single-clip-frame" as const,
			}),
			...(isH3Frame(stored.operationKey) && { strictMp4: "retry-missing-primary" as const }),
			...((isLegacyKlingFrame(stored.operationKey) || isViduFrame(stored.operationKey)) && {
				strictMp4: "strict-frame" as const,
			}),
			...((isHailuoFrame(stored.operationKey) ||
				isMuseKey(stored.operationKey) ||
				isMagiKey(stored.operationKey) ||
				isHappyHorseReference(stored.operationKey)) && {
				strictMp4: "allow-fallback" as const,
			}),
		};
	} catch {
		return null;
	}
}

/** Whether the exact key is the built-in H3 Max text operation, independent of the catalog. */
export function isH3MaxText(key: Partial<OperationKey> | undefined) {
	return (
		key?.provider === "poyo" &&
		key.model === "h3-max" &&
		key.route === "POST /api/generate/submit" &&
		key.operation === "text-to-video"
	);
}

/** The frame allowance this exact stored job can exercise, including historical derivations. */
export function contractFrameAllowance(
	job: {
		contract: string | null;
		provider: string;
		model: string;
		operation: string | null;
		save_seconds?: number | null;
	},
	issuers: readonly TextFrameIssuer[] = textFrameIssuers,
): FrameAllowance | undefined {
	if (job.contract === null || job.provider !== "poyo" || job.operation !== "text-to-video")
		return undefined;
	try {
		const stored = JSON.parse(job.contract) as StoredContract | null;
		if (stored?.v !== 1 || stored.adapter !== poyoVideoAdapter) return undefined;
		if (job.model === "h3-max") {
			return stored.rowDigest === null &&
				isH3MaxText(stored.operationKey) &&
				stored.frameAllowance === h3MaxWidescreenAllowance
				? h3MaxWidescreenAllowance
				: undefined;
		}
		const model = textFrameModel(stored.operationKey);
		if (
			!model ||
			model !== job.model ||
			job.save_seconds !== textFrameProfiles[model].seconds ||
			stored.statusRoute !== statusRoute ||
			stored.result?.envelope !== poyoVideoAdapter ||
			stored.result.responseModel !== "none"
		)
			return undefined;
		const issuer = issuers.find(
			({ model: issuedModel, digest }) => issuedModel === model && digest === stored.rowDigest,
		);
		const allowance = issuer?.allowances.find((id) => id === stored.frameAllowance);
		if (!allowance) return undefined;
		if (issuer?.legacy && stored.frameCell === undefined) return allowance;
		if (stored.frameCell && textFrameCell(model, stored.frameCell)?.id === allowance)
			return allowance;
	} catch {
		// An unreadable contract grants only the ordinary frame bounds.
	}
	return undefined;
}

function isReferenceCount(count: unknown, max: number): count is number {
	return typeof count === "number" && Number.isSafeInteger(count) && count >= 1 && count <= max;
}

export function isToapisHappyWanReferenceJob({ provider, model, operation }: VideoJobIdentity) {
	return isToapisHappyWanReference({ provider, model, operation, route: toapisVideoSubmitRoute });
}

function isStandardReferenceJob(job: JobOperation & { provider: string }) {
	return isHappyWanReference({ ...job, route: "POST /api/generate/submit" });
}

const preAudioHappyWanDigest = "c602b4cf8aa58ab1257b406736c6687ebcd609edf3e7f9b9c992593b7b6abc31";

function happyWanCounts(stored: StoredContract) {
	const { operationKey, rowDigest, references, referenceAudio } = stored;
	const legacy = rowDigest === preAudioHappyWanDigest;
	if (
		!operationKey ||
		!isHappyWanReference(operationKey) ||
		stored.v !== 1 ||
		stored.adapter !== poyoVideoAdapter ||
		stored.statusRoute !== statusRoute ||
		stored.result?.envelope !== poyoVideoAdapter ||
		stored.result.responseModel !== "none" ||
		typeof stored.revision !== "string" ||
		!/^[0-9a-f]{40}$/.test(stored.revision) ||
		stored.frameAllowance !== undefined ||
		stored.frameCell !== undefined ||
		stored.frames !== undefined ||
		stored.subjectViews !== undefined ||
		stored.shared !== undefined ||
		stored.referenceVideo !== undefined ||
		stored.mediaCounts !== undefined ||
		typeof rowDigest !== "string" ||
		!/^[0-9a-f]{64}$/.test(rowDigest) ||
		(legacy ? referenceAudio !== undefined : typeof referenceAudio !== "boolean") ||
		!isReferenceCount(references, legacy ? 10 : issuedReferenceLimit(operationKey))
	)
		return;
	return { references, referenceAudio: referenceAudio === true };
}

function isKlingReferenceJob(provider: string, job?: JobOperation) {
	return (
		provider === klingReferenceKey.provider &&
		job?.model === klingReferenceKey.model &&
		job.operation === klingReferenceKey.operation
	);
}

// Read all three roles together, including earlier reference claims with just a count.
function validKlingMedia(stored: StoredContract, job?: JobOperation & { provider?: string }) {
	const provider = job?.provider ?? "poyo";
	const key = stored.operationKey;
	const matches = key && klingReferences(key);
	if (stored.namedSubjects !== undefined)
		return (
			key?.provider === provider &&
			(!job || (key.model === job.model && key.operation === job.operation)) &&
			JSON.stringify(stored.frames) === '["start","end"]' &&
			!!issuedSubjectCounts(key, stored.namedSubjects) &&
			stored.references === undefined &&
			stored.subjectViews === undefined &&
			stored.shared === undefined
		);
	if (!matches)
		return (
			stored.subjectViews === undefined &&
			!(
				stored.adapter === poyoVideoAdapter &&
				stored.frames !== undefined &&
				stored.references !== undefined
			) &&
			!isKlingReferenceJob(provider, job)
		);
	const { frames, references, subjectViews } = stored;
	const start = frames === undefined ? 0 : 1;
	const counts = subjectViews === undefined ? [] : subjectViews;
	return (
		stored.v === 1 &&
		stored.adapter === poyoVideoAdapter &&
		stored.statusRoute === statusRoute &&
		stored.result?.envelope === poyoVideoAdapter &&
		stored.result.responseModel === "none" &&
		typeof stored.revision === "string" &&
		/^[0-9a-f]{40}$/.test(stored.revision) &&
		typeof stored.rowDigest === "string" &&
		/^[0-9a-f]{64}$/.test(stored.rowDigest) &&
		key.provider === provider &&
		(!job || (key.model === job.model && key.operation === job.operation)) &&
		stored.referenceVideo === undefined &&
		stored.referenceAudio === undefined &&
		stored.mediaCounts === undefined &&
		stored.shared === undefined &&
		stored.frameCell === undefined &&
		stored.frameAllowance === undefined &&
		(!start || (Array.isArray(frames) && frames.length === 1 && frames[0] === "start")) &&
		isReferenceCount(references, issuedKlingLimits.images) &&
		Array.isArray(counts) &&
		(subjectViews === undefined || counts.length > 0) &&
		withinKlingLimits(references, start, counts, issuedKlingLimits)
	);
}

type VideoJobIdentity = JobOperation & { provider: string };

export function contractSubjectViews(
	contract: string | null,
	job?: VideoJobIdentity,
): number[] | undefined {
	if (!contract) return;
	try {
		const stored = JSON.parse(contract) as StoredContract;
		if (validKlingMedia(stored, job) && Array.isArray(stored.subjectViews))
			return stored.subjectViews;
	} catch {
		return;
	}
}

/** A pair's named subjects as Jobs lists them, under the names its prompt uses. */
export function contractSubjectLabels(contract: string | null, job?: VideoJobIdentity) {
	if (!contract?.includes('"namedSubjects"')) return;
	try {
		const stored = JSON.parse(contract) as StoredContract;
		if (validKlingMedia(stored, job) && stored.operationKey)
			return issuedSubjectCounts(stored.operationKey, stored.namedSubjects)?.map(
				([number, links]) => `@element_${number} · ${links > 1 ? `${links} views` : "video"}`,
			);
	} catch {
		return;
	}
}

/** How many references a stored video contract sent (G8b, G11c), or undefined, never throwing. */
export function contractReferences(contract: string | null) {
	return contractReferenceMedia(contract)?.references;
}
export function contractReferenceMedia(contract: string | null, job?: VideoJobIdentity) {
	if (contract === null) return undefined;
	try {
		const stored = JSON.parse(contract) as StoredContract | null;
		const key = stored?.operationKey;
		if (
			stored &&
			(stored.referenceAudio !== undefined ||
				(key && isHappyWanReference(key)) ||
				(job && isStandardReferenceJob(job)))
		) {
			if (job && !isStandardReferenceJob(job)) return;
			return happyWanCounts(stored);
		}
		if ((job && isToapisHappyWanReferenceJob(job)) || (key && isToapisHappyWanReference(key))) {
			if (!stored || !key || !isToapisHappyWanReference(key)) return;
			if (job && (job.provider !== "toapis" || !matchesToapisVideo(stored, job))) return;
			const counts = happyWanMediaCounts(stored);
			return counts && { references: counts.image, referenceAudio: counts.audio === 1 };
		}
		if (isExtReference(key) || (job && isExtReferenceJob(job))) {
			if (
				!stored ||
				!key ||
				!isExtReference(key) ||
				!issuedExtLimit(key.model, stored.referenceLimit) ||
				!isReferenceCount(stored.references, stored.referenceLimit) ||
				(job && !matchesToapisVideo(stored, job))
			)
				return;
			return { references: stored.references, referenceAudio: false };
		}
		if (!stored || !validKlingMedia(stored, job)) return;
		const references = stored?.references;
		return isReferenceCount(references, issuedReferenceLimit(key))
			? { references, referenceAudio: false }
			: undefined;
	} catch {
		return undefined;
	}
}

/** Older Wan reference claims contain only images. Never infer a video's role from the URL or count. */
export function contractWanVideo(contract: string | null) {
	if (!contract) return false;
	try {
		const stored = JSON.parse(contract) as StoredContract;
		return (
			stored.v === 1 &&
			stored.adapter === poyoVideoAdapter &&
			stored.referenceVideo === true &&
			stored.references === 1 &&
			!!stored.operationKey &&
			wanGuidance(stored.operationKey)
		);
	} catch {
		return false;
	}
}

/** How many Gemini Omni clips a stored video contract sent, or undefined, never throwing. */
export function contractClips(contract: string | null) {
	if (!contract) return;
	try {
		const stored = JSON.parse(contract) as StoredContract;
		const max = stored.operationKey && issuedClips(stored.operationKey)?.clips;
		return stored.v === 1 &&
			stored.adapter === poyoVideoAdapter &&
			max &&
			isReferenceCount(stored.referenceVideos, max)
			? stored.referenceVideos
			: undefined;
	} catch {
		return;
	}
}

/** The frame roles a stored video contract holds, or undefined, never throwing. */
export function contractFrames(
	contract: string | null,
	job?: VideoJobIdentity,
): FrameRole[] | undefined {
	if (contract === null || (job && isStandardReferenceJob(job))) return undefined;
	try {
		const stored = JSON.parse(contract) as StoredContract | null;
		if (stored?.operationKey && isHappyWanReference(stored.operationKey)) return;
		if (!stored || !validKlingMedia(stored, job)) return;
		const frames = stored.frames;
		return Array.isArray(frames) &&
			frames.length > 0 &&
			frames.length <= 2 &&
			frames.every((role) => role === "start" || role === "end")
			? (frames as FrameRole[])
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * The share map a local-frame video contract holds (G8c): each frame filled from another frame's
 * upload, `{"2": 1}`. Undefined, never throwing, for anything else.
 */
export function contractShared(contract: string | null): Record<string, number> | undefined {
	if (contract === null) return undefined;
	try {
		const shared = (JSON.parse(contract) as { shared?: unknown } | null)?.shared;
		if (!shared || typeof shared !== "object" || Array.isArray(shared)) return undefined;
		const entries = Object.entries(shared);
		return entries.length > 0 && entries.every(([target, from]) => target === "2" && from === 1)
			? (shared as Record<string, number>)
			: undefined;
	} catch {
		return undefined;
	}
}

/** Validate G8d's durable position map against the first positions in the upload ledger. */
export function contractReferenceUploads(
	contract: string | null,
	total: number | null,
	positions: readonly number[],
) {
	if (contract === null || !isReferenceCount(total, h3ReferenceLimit)) return undefined;
	try {
		const stored = JSON.parse(contract) as StoredContract | null;
		if (
			stored?.v !== 1 ||
			stored.adapter !== poyoVideoAdapter ||
			!stored.operationKey ||
			!isH3LocalReference(stored.operationKey) ||
			stored.references !== total ||
			JSON.stringify(stored) !== contract
		)
			return undefined;
		const first = new Set(positions);
		if (
			first.size === 0 ||
			first.size !== positions.length ||
			positions.some((position) => !isReferenceCount(position, total))
		)
			return undefined;
		const shared = stored.shared ?? {};
		if (typeof shared !== "object" || Array.isArray(shared)) return undefined;
		const entries = Object.entries(shared);
		for (const [key, from] of entries) {
			const target = Number(key);
			if (
				String(target) !== key ||
				!isReferenceCount(target, total) ||
				!isReferenceCount(from, target - 1) ||
				!first.has(from) ||
				first.has(target)
			)
				return undefined;
		}
		return {
			shared: shared as Readonly<Record<string, number>>,
			allLocal: first.size + entries.length === total,
		};
	} catch {
		return undefined;
	}
}

type StoredContract = {
	sources?: Record<string, unknown>;
	v?: unknown;
	adapter?: unknown;
	operationKey?: Partial<OperationKey>;
	revision?: unknown;
	rowDigest?: unknown;
	statusRoute?: unknown;
	result?: { envelope?: unknown; responseModel?: unknown };
	formats?: { sent?: unknown; expected?: unknown };
	frames?: unknown;
	shared?: unknown;
	references?: unknown;
	referenceLimit?: unknown;
	referenceVideo?: unknown;
	referenceVideos?: unknown;
	referenceAudio?: unknown;
	subjectViews?: unknown;
	namedSubjects?: unknown;
	mediaCounts?: unknown;
	frameAllowance?: unknown;
	frameCell?: Readonly<Record<string, unknown>>;
	save?: unknown;
	recovery?: unknown;
	submitObjects?: unknown;
	imageInput?: unknown;
	wanInputs?: { v?: unknown; audio?: unknown };
	container?: unknown;
};
type JobOperation = {
	model: string;
	operation: string | null;
	file_references?: number | null;
	file_phase?: string | null;
};

type SetKey = { provider?: string; model?: string; route?: string; operation?: string | null };

const setMimes: readonly SetMime[] = ["image/png", "image/jpeg", "image/webp"];

/**
 * The Save contract (v2) a job of `count` images saves under, or null when it saves one image:
 * the Kling series' N PNGs, or an Images admission's set from N = 2 (multi-output image sets spec,
 * "Result, Save and Gallery"). Its members are the type the request asks for, or any type Gallery
 * verifies where it asks for none, on the job's own profile.
 */
export function orderedSetFor(
	key: SetKey,
	count = 1,
	expected: string | null = null,
): SetSave | null {
	const admission = imageCountFor(key);
	if (isKlingSet(key))
		return admission &&
			Number.isSafeInteger(count) &&
			count >= setBounds.min &&
			count <= admission.max
			? klingSeriesSave(count)
			: null;
	if (!admission || !Number.isSafeInteger(count) || count < setBounds.min || count > admission.max)
		return null;
	const mimes = expected === null ? setMimes : setMimes.filter((mime) => mime === expected);
	if (!mimes.length) return null;
	const profile = profileNameOf(key.provider ?? "", key.model ?? "", key.operation ?? null);
	return orderedSetSave(count, mimes, profile);
}

/**
 * The shipped two-panel pair's contract, before S9: two PNGs on the standard profile. Jobs claimed
 * under it keep saving and replaying under it. Server-only, so the browser never ships it.
 */
export const klingPairSave = orderedSetSave(2, ["image/png"], "standard");

/** A stored set contract that this operation still saves under. */
function matchesSet(contract: StoredContract) {
	const key = contract.operationKey;
	const save = readSetSave(contract.save);
	const expected =
		key?.route && save
			? orderedSetFor(
					key,
					save.count,
					typeof contract.formats?.expected === "string" ? contract.formats.expected : null,
				)
			: null;
	// A series claimed before S9 keeps the pair's standard-profile contract.
	const pair =
		!contract.sources && !!key && isKlingSet(key) && !!save && sameSetSave(save, klingPairSave);
	// A ToAPIs set reads its own status route and envelope (spec, T2).
	const configured = key?.provider && contractsFor(key.provider)?.image;
	return Boolean(
		save &&
			((expected && sameSetSave(save, expected)) || pair) &&
			configured &&
			contract.statusRoute === configured.statusRoute &&
			contract.result?.envelope === configured.adapter &&
			contract.result.responseModel === "none",
	);
}

/** The Save contract a current set job stores; null for every other job. */
export function contractSetSave(contract: string | null): SetSave | null {
	if (contract === null) return null;
	try {
		return readSetSave((JSON.parse(contract) as StoredContract).save);
	} catch {
		return null;
	}
}

function matchesToapisFrames(operation: string, stored: unknown) {
	if (!isFrameOperation(operation)) return stored === undefined;
	const roles = operationRoles[operation];
	return (
		Array.isArray(stored) &&
		stored.length === roles.length &&
		roles.every((role, index) => stored[index] === role)
	);
}

type HappyWanMediaCounts = { readonly v: 1; readonly image: number; readonly audio: 0 | 1 };
function happyWanMediaCounts(stored: StoredContract): HappyWanMediaCounts | undefined {
	const value = stored.mediaCounts;
	if (
		stored.v !== 1 ||
		stored.references !== undefined ||
		stored.referenceAudio !== undefined ||
		stored.referenceVideo !== undefined ||
		stored.subjectViews !== undefined ||
		stored.shared !== undefined ||
		!value ||
		typeof value !== "object" ||
		Object.keys(value).length !== 3 ||
		!("v" in value) ||
		value.v !== 1 ||
		!("image" in value) ||
		!isReferenceCount(value.image, issuedReferenceLimit(stored.operationKey)) ||
		!("audio" in value) ||
		(value.audio !== 0 && value.audio !== 1)
	)
		return;
	return { v: 1, image: value.image, audio: value.audio };
}

function matchesToapisReferences(key: Partial<OperationKey>, contract: StoredContract) {
	const { references: count, mediaCounts } = contract;
	if (isToapisHappyWanReference(key)) return !!happyWanMediaCounts(contract);
	const kind = seedanceReferenceKind(key);
	if (kind === "image-audio")
		return (
			contract.v === 1 &&
			count === undefined &&
			contract.frames === undefined &&
			contract.referenceAudio === undefined &&
			contract.referenceVideo === undefined &&
			contract.subjectViews === undefined &&
			contract.shared === undefined &&
			isSeedanceImageAudioCounts(mediaCounts, issuedMini)
		);
	const mixed = isExtMixed(key);
	if (mediaCounts !== undefined && !mixed) return false;
	// A damaged count must not interrupt billing reads. distinctFrameOutput checks it before delivery.
	if (isExtReference(key) || mixed)
		return (
			contract.recovery === undefined &&
			contract.container === undefined &&
			contract.wanInputs === undefined &&
			contract.sources === undefined &&
			contract.frameAllowance === undefined &&
			contract.frameCell === undefined &&
			contract.save === undefined &&
			contract.referenceVideo === undefined &&
			contract.shared === undefined &&
			contract.formats?.sent === null &&
			typeof contract.revision === "string" &&
			/^[0-9a-f]{64}$/.test(contract.revision) &&
			Array.isArray(contract.submitObjects) &&
			contract.submitObjects.length === 1 &&
			contract.submitObjects[0] === "generation.task"
		);
	if (signsReferences(key)) return true;
	if (
		kind ||
		isHappyHorseReference(key) ||
		(key.operation === "image-reference-to-video" && isMuseKey(key))
	)
		return isReferenceCount(count, issuedReferenceLimit(key));
	return count === undefined;
}

/**
 * The per-medium counts a stored image-and-audio contract holds (G11c), validated against its
 * exact key, or undefined, never throwing.
 */
export function contractMediaCounts(contract: string | null): SeedanceMediaCounts | undefined {
	if (contract === null) return undefined;
	try {
		const stored = JSON.parse(contract) as StoredContract | null;
		const key = stored?.operationKey;
		return key &&
			matchesToapisReferences(key, stored) &&
			isSeedanceImageAudioCounts(stored.mediaCounts, issuedMini)
			? stored.mediaCounts
			: undefined;
	} catch {
		return undefined;
	}
}

/** The role counts a stored Seedance 2.5 Ext mixed contract holds, or undefined, never throwing. */
export function contractExtCounts(
	contract: string | null,
	job: VideoJobIdentity,
): ExtMediaCounts | undefined {
	if (contract === null || !isExtMixedJob(job)) return;
	try {
		const stored = JSON.parse(contract) as StoredContract | null;
		return stored &&
			matchesToapisVideo(stored, job) &&
			isExtMediaCounts(stored.mediaCounts, issuedExtMixed)
			? stored.mediaCounts
			: undefined;
	} catch {
		return;
	}
}

/** The exact operation on a stored Mini reference contract, independent of the catalog. */
export function contractSeedanceReferenceKind(contract: string | null) {
	if (contract === null) return null;
	try {
		const key = (JSON.parse(contract) as StoredContract | null)?.operationKey;
		return key ? seedanceReferenceKind(key) : null;
	} catch {
		return null;
	}
}

function matchesToapisVideoAdapter(contract: StoredContract, model: string) {
	return (
		contract.adapter === toapisVideoAdapter &&
		contract.statusRoute === toapisVideoStatusRoute &&
		contract.result?.envelope === toapisVideoAdapter &&
		contract.result.responseModel === model
	);
}

// Wan's separate status profile can preserve billing when the descriptor or
// delivery fields are damaged. A different reader or recovery rule still holds.
export function matchesWanStatusContract(value: unknown, job: JobOperation) {
	const stored = value as StoredContract | null;
	const key = stored?.operationKey;
	return (
		stored?.v === 1 &&
		isWan26Generation(key) &&
		key?.model === job.model &&
		key.operation === job.operation &&
		matchesToapisVideoAdapter(stored, job.model) &&
		stored.recovery === "uncorrelated" &&
		knownSubmitObjects(stored.submitObjects)
	);
}

function matchesToapisVideo(contract: StoredContract, job?: JobOperation) {
	const key = contract.operationKey;
	const flash =
		job?.model === flashEditOperation.key.model &&
		job.operation === flashEditOperation.key.operation;
	return (
		job !== undefined &&
		key?.provider === "toapis" &&
		key.route === toapisVideoSubmitRoute &&
		key.model === job.model &&
		typeof key.operation === "string" &&
		key.operation === job.operation &&
		matchesToapisFrames(key.operation, contract.frames) &&
		matchesToapisReferences(key, contract) &&
		typeof contract.revision === "string" &&
		contract.revision.trim().length > 0 &&
		typeof contract.rowDigest === "string" &&
		/^[0-9a-f]{64}$/.test(contract.rowDigest) &&
		matchesToapisVideoAdapter(contract, job.model) &&
		contract.formats?.expected === "video/mp4" &&
		(contract.formats.sent === null || contract.formats.sent === "mp4") &&
		(flash
			? isFlashEditKey(key) &&
				contract.revision === flashEditRevision &&
				contract.recovery === undefined &&
				contract.submitObjects === undefined &&
				contract.container === undefined &&
				contract.formats.sent === "mp4"
			: contract.revision !== flashEditRevision) &&
		matchesToapisRecovery(contract)
	);
}

// Retain the claimed image identity even after a re-pin removes or changes the page.
function matchesMuseImage(contract: StoredContract, job?: JobOperation) {
	const { adapter, statusRoute } = contracts.toapis.image;
	const key = contract.operationKey;
	return (
		isToapisMuseImage(job?.model) &&
		contract.adapter === adapter &&
		key?.provider === "toapis" &&
		key.model === job.model &&
		contract.sources === undefined &&
		Object.keys(key).length === 4 &&
		// Before the 20-position qualification Muse claimed at most ten, without a count.
		(contract.references === undefined
			? job.file_references == null || isReferenceCount(job.file_references, 10)
			: isMuseImage2Edit(key) &&
				isReferenceCount(contract.references, museImage2Max) &&
				(job.file_references == null || job.file_references === contract.references)) &&
		key.route === "POST /v1/images/generations" &&
		key.operation === job.operation &&
		(key.operation === "text-to-image" || key.operation === "reference-image-edit") &&
		contract.statusRoute === statusRoute &&
		contract.result?.envelope === adapter &&
		contract.result.responseModel === job.model &&
		contract.save === undefined &&
		typeof contract.rowDigest === "string" &&
		/^[0-9a-f]{64}$/.test(contract.rowDigest)
	);
}

/** NULL selects the shipped path. Current contracts must use the job's provider and media. */
export function contractReader(
	contract: string | null,
	media: "image" | "video",
	provider = "poyo",
	job?: JobOperation,
): "shipped" | "current" | "held" | "c2" {
	const configured = contractsFor(provider);
	// Measured extensions need the installation seal and the durable model handoff.
	if (!configured || job?.operation === "video-extension") return "held";
	const localized = job?.operation === "localized-mask-image-edit";
	// The Kling series is a set at every count; other operations are sets from N = 2.
	const orderedSet = media === "image" && isKlingSet({ provider, ...job });
	const toapisImage = provider === "toapis" && media === "image";
	const standardJob =
		job && isStandardReferenceJob({ provider, model: job.model, operation: job.operation });
	if (contract === null)
		return (media === "video" &&
			job &&
			isToapisHappyWanReferenceJob({ provider, model: job.model, operation: job.operation })) ||
			orderedSet ||
			localized ||
			(toapisImage && isToapisMuseImage(job?.model)) ||
			(media === "video" &&
				(standardJob ||
					(job && isExtMediaJob({ provider, ...job })) ||
					isKlingReferenceJob(provider, job)))
			? "held"
			: "shipped";
	try {
		const parsed = JSON.parse(contract) as StoredContract;
		if (parsed.v !== 1 || parsed.operationKey?.operation === "video-extension") return "held";
		if (
			localized ||
			parsed.operationKey?.operation === "localized-mask-image-edit" ||
			(parsed.sources && ("masks" in parsed.sources || "elementViews" in parsed.sources)) ||
			(media === "image" &&
				parsed.references !== undefined &&
				!(toapisImage && isMuseImage2Edit(parsed.operationKey)))
		) {
			const roles = contractSources(contract, job?.file_references ?? null);
			if (
				media !== "image" ||
				provider !== "poyo" ||
				job?.model !== parsed.operationKey?.model ||
				job?.operation !== parsed.operationKey?.operation ||
				((orderedSet || localized) &&
					(parsed.formats?.sent !== null || parsed.formats.expected !== null)) ||
				!roles ||
				(localized
					? !("masks" in roles) || job.file_references != null || job.file_phase != null
					: !("elementViews" in roles))
			)
				return "held";
		}
		const key = parsed.operationKey;
		if (parsed.referenceAudio !== undefined || (key && isHappyWanReference(key)) || standardJob) {
			if (
				media !== "video" ||
				provider !== "poyo" ||
				(job && !standardJob) ||
				!happyWanCounts(parsed)
			)
				return "held";
		}
		if (
			(parsed.subjectViews !== undefined || parsed.namedSubjects !== undefined) &&
			(media !== "video" || provider !== "poyo")
		)
			return "held";
		if (media === "video" && provider === "poyo" && !validKlingMedia(parsed, job)) return "held";
		if (provider === "toapis" && media === "video")
			return matchesToapisVideo(parsed, job) ? "current" : "held";
		if (
			toapisImage &&
			(isToapisMuseImage(job?.model) ||
				isToapisMuseImage(parsed.operationKey?.model) ||
				isToapisMuseImage(parsed.result?.responseModel))
		)
			return matchesMuseImage(parsed, job) ? "current" : "held";
		const { adapter } = configured[media];
		if (orderedSet || parsed.save !== undefined)
			return media === "image" &&
				parsed.adapter === adapter &&
				parsed.operationKey?.provider === provider &&
				parsed.operationKey.model === job?.model &&
				parsed.operationKey.operation === job?.operation &&
				matchesSet(parsed)
				? "current"
				: "held";
		if (parsed.adapter !== adapter) return "held";
		// A C2 marker only tightens status validation. Save independently verifies the claim seal.
		return media === "video" && "c2" in parsed ? "c2" : "current";
	} catch {
		return "held";
	}
}
