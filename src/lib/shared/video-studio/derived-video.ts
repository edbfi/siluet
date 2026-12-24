// Derived video drafts share field, prompt and offered-cell checks between composer and server.
// The server also checks the untrusted envelope, roles and keys against the full row before
// validating the materialized Poyo.ai request against both pinned schemas.

import { fieldLabel } from "../image-studio/derived";
import { parseReferenceUrl } from "../image-studio/references";
import { combinationApplies, refusedBy } from "../media-catalog/combination";
import { scalarError } from "../media-catalog/field-error";
import { isFlashFrame } from "../media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../media-catalog/gemini-omni";
import { isHailuoFrame } from "../media-catalog/hailuo";
import {
	isHappyHorseFrame,
	isHappyHorseGeneration,
	isHappyHorseReference,
} from "../media-catalog/happyhorse";
import { isToapisHappyWanReference } from "../media-catalog/happywan-reference";
import {
	nearestTier,
	tierField,
	verifiedCell,
	verifiedRatio,
} from "../media-catalog/largest-output";
import { isKlingNegativePrompt } from "../media-catalog/legacy-kling-frames";
import { isMagiKey } from "../media-catalog/magi";
import { isHappyWanReference, isPoyoHappyWanPair } from "../media-catalog/poyo-happywan";
import {
	type QueueField,
	sameQueueKey,
	type VideoComposerRow,
	type VideoQueueOperation,
	type VideoQueueRow,
} from "../media-catalog/queue-row";
import { closestValue, knownRatio, type Shape } from "../media-catalog/ratio-match";
import { isExtMixed, isExtReference } from "../media-catalog/seedance-ext";
import { isGrokFrame, isGrokReference } from "../media-catalog/toapis-grok-frames";
import {
	isKlingOmniFrame,
	isKlingOmniMedia,
	isKlingOmniReference,
	omniMarkerProblem,
} from "../media-catalog/toapis-kling-omni";
import {
	isKling4Reference,
	isKlingFlashFrame,
	kling4LinkIdentity,
} from "../media-catalog/toapis-kling4";
import { isWan26Frame, isWan26Generation, wanAudioProblem } from "../media-catalog/toapis-wan26";
import { isViduFrame } from "../media-catalog/vidu-frames";
import { capitalised, grouped } from "../text";
import { offersCell } from "./cells";
import { extMixedErrors, extMixedRules } from "./ext-mixed";
import { duplicateFrames, frameUrlProblem } from "./keyframes";
import { type KlingImages, klingDraftKeys, klingImages, klingReferences } from "./kling-references";
import { klingStandardFrameTier } from "./kling-standard";
import {
	isSubjectList,
	type NamedSubject,
	subjectInput,
	subjectProblems,
	trimSubjects,
} from "./kling-subjects";
import { kling21StartTier } from "./kling21";
import { isKling45 } from "./kling45";
import { isMuseVideoStart } from "./muse-video";
import { omniClips, type ReferenceLimits } from "./omni-clips";
import { isPixverseV7, pixverseTagProblem } from "./pixverse";
import { frameInput, poyoFrameProblem } from "./poyo-frames";
import { isPoyoHailuo } from "./poyo-hailuo";
import {
	maxLinkLength,
	poyoReferenceProblem,
	referenceErrorKey,
	tooLongError,
} from "./poyo-references";
import type { PoyoVideoBody } from "./poyo-video";
import {
	documentedPrompt,
	happyHorsePromptLimit,
	type PromptLimit,
	promptProblem,
} from "./prompt-limit";
import { runwayReference } from "./runway";
import {
	isSeedanceImageAudioCounts,
	seedanceAudioReferenceError,
	seedanceCrossMediaRepeat,
	seedanceImageAudioCountError,
	seedanceImageAudioCounts,
	seedanceReferenceKind,
	seedanceReferenceProblem,
	seedanceVideoReferenceCountError,
} from "./seedance-references";
import { isSeedance2FrameAuto } from "./seedance2-auto";
import { wanGuidance } from "./wan-guidance";

type Value = string | number | boolean;

export type DerivedVideoDraft = KlingImages & {
	model: string;
	operation: VideoQueueOperation;
	prompt: string;
	/** One value per field the row sends; an empty optional field is left out. */
	options: Record<string, Value>;
	/** A frame row's public frame URLs, in its slots' role order (G8). */
	frames?: string[];
	separateClosingLink?: true;
	/** A Kling 3.0 Standard pair's subjects, under the names its prompt uses. */
	namedSubjects?: NamedSubject[];
	/** A reference row's public media URLs, in the order sent (G8b, G11c). */
	references?: string[];
	/** Mini internal group boundary, derived from the explicit audio links. One sound is implicit. */
	audioCount?: number;
	referenceVideo?: string;
	/** Gemini Omni's or Seedance 2.5 Ext's public clips, sent after its images. */
	referenceVideos?: string[];
	referenceAudio?: string;
	/** The audio links of a Mini request, or Seedance 2.5 Ext's, sent after its clips. */
	referenceAudioUrls?: string[];
};

type Errors = Partial<Record<string, string>>;
export type DerivedVideoValidation =
	{ ok: true; draft: DerivedVideoDraft } | { ok: false; errors: Errors };

const draftKeys = ["model", "operation", "prompt", "options"];
const frameDraftKeys = [...draftKeys, "frames"];
const videoDraftKeys = [...draftKeys, "referenceVideo"];
const referenceDraftKeys = [...draftKeys, "references"];
const linkError = (medium: "audio" | "video") =>
	`Enter a public HTTP or HTTPS ${medium} URL without credentials.`;
const toapisFrameRole = { start: "first_frame", end: "last_frame" } as const;

const plain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * The row's limit for this prompt: Poyo.ai's documented code points, else Siluet's byte envelope.
 * `happy-horse` documents 2,500 code points for a prompt with any Han character (its reviewed rule).
 */
export function rowPromptLimit(row: VideoComposerRow, prompt: string): PromptLimit {
	if (row.key.model === "happy-horse") return documentedPrompt(happyHorsePromptLimit(prompt));
	const maxBytes = row.prompt.maxBytes ?? row.prompt.max;
	return row.prompt.documented ? { maxCodePoints: row.prompt.max, maxBytes } : { maxBytes };
}

/**
 * A new draft on the row's preselected values. Optional fields start omitted and a reference
 * row starts with its minimum number of empty slots (G8b).
 */
export function createDerivedVideoDraft(
	row: VideoComposerRow,
	prompt = "",
	frames?: readonly string[],
	references?: readonly string[],
): DerivedVideoDraft {
	return {
		model: row.key.model,
		operation: row.key.operation,
		prompt,
		options: Object.fromEntries(
			row.fields
				.filter((field) => !field.optional)
				.map((field) => [field.wire, field.preselect as Value]),
		),
		...(row.frames && { frames: row.frames.map((_, index) => frames?.[index] ?? "") }),
		...(row.references && {
			references: references
				? [...references]
				: Array.from({ length: row.references.min }, () => ""),
		}),
	};
}

/** The error key of one frame slot's value, as the composer shows it beside the field. */
export const frameErrorKey = (role: string) => `frame-${role}`;

/** Entry guidance for a seed with a documented range. */
export function boundedSeedHint(field: QueueField): string | undefined {
	if (field.wire !== "seed" || field.min === undefined || field.max === undefined) return;
	return `Use a whole number seed from ${grouped(field.min)} to ${grouped(field.max)}, or leave it empty.`;
}

/** Why one field's value is refused, or null. */
function fieldError(field: QueueField, value: unknown) {
	const label = fieldLabel(field.wire);
	if (field.kind === "free-text") {
		if (typeof value === "string" && field.maxLength && [...value].length > field.maxLength)
			return `Use at most ${grouped(field.maxLength)} characters for ${label}.`;
		const bytes = typeof value === "string" ? new TextEncoder().encode(value).length : Infinity;
		return bytes <= (field.maxBytes ?? 0)
			? null
			: `Shorten ${label} to ${grouped(field.maxBytes ?? 0)} UTF-8 bytes.`;
	}
	return scalarError(field, value, label, boundedSeedHint);
}

/** Validate the untrusted envelope before checking the same values the composer shows. */
export function validateDerivedVideoDraft(
	row: VideoComposerRow,
	value: unknown,
): DerivedVideoValidation {
	if (isExtMixed(row.key)) return validateExtMixed(row, value);
	const guidance =
		plain(value) &&
		Object.hasOwn(value, "referenceVideo") &&
		!!row.references &&
		wanGuidance(row.key);
	const audio =
		plain(value) &&
		Object.hasOwn(value, "referenceAudio") &&
		(isHappyWanReference(row.key) ||
			isToapisHappyWanReference(row.key) ||
			isWan26Generation(row.key));
	const grouped =
		plain(value) &&
		seedanceReferenceKind(row.key) === "image-audio" &&
		Object.hasOwn(value, "audioCount");
	if (
		grouped &&
		(typeof value.audioCount !== "number" ||
			value.audioCount < 2 ||
			!Number.isInteger(value.audioCount))
	)
		return { ok: false, errors: { references: seedanceImageAudioCountError } };
	const clips = plain(value) && Object.hasOwn(value, "referenceVideos") && omniClips(row.key);
	const separate =
		row.frames && isPoyoHappyWanPair(row.key) && plain(value) && value.separateClosingLink === true;
	const named = !!row.subjects && plain(value) && Object.hasOwn(value, "namedSubjects");
	if (named && !isSubjectList(value.namedSubjects))
		return { ok: false, errors: { draft: "Enter this request's subjects again." } };
	const mediaKeys = named
		? [...frameDraftKeys, "namedSubjects"]
		: separate
			? [...frameDraftKeys, "separateClosingLink"]
			: row.frames
				? frameDraftKeys
				: row.references
					? referenceDraftKeys
					: draftKeys;
	const keys = grouped
		? [...referenceDraftKeys, "audioCount"]
		: clips
			? [...referenceDraftKeys, "referenceVideos"]
			: guidance
				? videoDraftKeys
				: audio
					? [...mediaKeys, "referenceAudio"]
					: row.references && plain(value) && klingReferences(row.key)
						? klingDraftKeys(referenceDraftKeys, value)
						: mediaKeys;
	if (
		!plain(value) ||
		Object.keys(value).length !== keys.length ||
		Object.keys(value).some((key) => !keys.includes(key)) ||
		value.model !== row.key.model ||
		value.operation !== row.key.operation ||
		typeof value.prompt !== "string" ||
		!plain(value.options)
	)
		return { ok: false, errors: { draft: "Choose a video model and its options again." } };
	const strings = (items: unknown): items is string[] =>
		Array.isArray(items) && Array.from(items).every((item) => typeof item === "string");
	if (row.frames && (!strings(value.frames) || value.frames.length !== row.frames.length))
		return { ok: false, errors: { draft: "Enter this operation's frames again." } };
	if (
		row.references &&
		!guidance &&
		(!strings(value.references) ||
			(clips &&
				(!strings(value.referenceVideos) ||
					!value.referenceVideos.length ||
					value.referenceVideos.length > clips.max)))
	)
		return { ok: false, errors: { draft: "Enter this operation's references again." } };
	if (guidance && typeof value.referenceVideo !== "string")
		return {
			ok: false,
			errors: { referenceVideo: linkError("video") },
		};
	const draft = value as DerivedVideoDraft;
	const extra =
		klingReferences(row.key) && draft.references ? klingImages(value, draft.references) : {};
	const {
		errors,
		chosen,
		prompt,
		frames,
		references,
		referenceVideo,
		referenceVideos,
		referenceAudio,
	} = checkVideoFields(row, draft, omniClips(row.key));
	const subjects = named ? trimSubjects(draft.namedSubjects as NamedSubject[]) : undefined;
	if (subjects && Object.keys(subjectProblems(subjects, frames ?? [])).length)
		errors.draft = "Check each subject's links and description, and use links for both frames.";
	if (!extra) errors.references = "Invalid starting frame, reference images or subject views.";
	if (Object.keys(errors).length) return { ok: false, errors };
	return {
		ok: true,
		draft: {
			model: row.key.model,
			operation: row.key.operation,
			prompt,
			options: chosen,
			...(frames && { frames }),
			...(separate && { separateClosingLink: true as const }),
			...(subjects && { namedSubjects: subjects }),
			...(references && { references }),
			...(grouped && { audioCount: draft.audioCount }),
			...extra,
			...(referenceVideo && { referenceVideo }),
			...(referenceVideos && { referenceVideos }),
			...(referenceAudio && { referenceAudio }),
		},
	};
}

/** Seedance 2.5 Ext's three lists, trimmed and otherwise sent as entered. */
function validateExtMixed(row: VideoComposerRow, value: unknown): DerivedVideoValidation {
	const lists = ["referenceVideos", "referenceAudioUrls"] as const;
	const keys = plain(value)
		? [...referenceDraftKeys, ...lists.filter((list) => Object.hasOwn(value, list))]
		: [];
	const strings = (items: unknown): items is string[] =>
		Array.isArray(items) && Array.from(items).every((item) => typeof item === "string");
	if (
		!plain(value) ||
		Object.keys(value).length !== keys.length ||
		Object.keys(value).some((key) => !keys.includes(key)) ||
		value.model !== row.key.model ||
		value.operation !== row.key.operation ||
		typeof value.prompt !== "string" ||
		!plain(value.options) ||
		!strings(value.references) ||
		lists.some((list) => Object.hasOwn(value, list) && !strings(value[list]))
	)
		return { ok: false, errors: { draft: "Enter this operation's references again." } };
	const { errors, chosen, prompt } = checkVideoFields(
		row,
		value as DerivedVideoDraft,
		extMixedRules,
	);
	const trimmed = (links: unknown) => (links as string[] | undefined)?.map((link) => link.trim());
	const links = {
		references: trimmed(value.references) ?? [],
		referenceVideos: trimmed(value.referenceVideos) ?? [],
		referenceAudioUrls: trimmed(value.referenceAudioUrls) ?? [],
	};
	if (Object.keys(errors).length) return { ok: false, errors };
	return {
		ok: true,
		draft: {
			model: row.key.model,
			operation: row.key.operation,
			prompt,
			options: chosen,
			references: links.references,
			// The composer can keep an empty list. The request leaves it out.
			...(links.referenceVideos.length && { referenceVideos: links.referenceVideos }),
			...(links.referenceAudioUrls.length && { referenceAudioUrls: links.referenceAudioUrls }),
		},
	};
}

/** The composer already has typed slots. Check their values without shipping the wire parser. */
export function checkVideoFields(
	row: VideoComposerRow,
	value: DerivedVideoDraft,
	/** Gemini Omni's or Seedance 2.5 Ext's limits, from the page in the browser. */
	limits?: ReferenceLimits,
) {
	const { options } = value;
	const errors: Errors = {};
	if (Object.keys(options).some((key) => !row.fields.some((field) => field.wire === key)))
		errors.options = "Use only this model's options.";
	const prompt = value.prompt.trim();
	const limit = rowPromptLimit(row, prompt);
	const problem = promptProblem(limit, prompt);
	// An optional prompt may be left blank, and is then left out of the request (G8).
	if (!prompt && row.prompt.optional) {
		// Nothing to check.
	} else if (!prompt || [...prompt].length < row.prompt.min)
		errors.prompt = `Use at least ${grouped(row.prompt.min)} characters for this model.`;
	else if (problem) errors.prompt = problem;
	else if (isPixverseV7(row.key) && row.key.operation === "reference-to-video") {
		const marker = pixverseTagProblem(prompt, value.references?.length ?? 0);
		if (marker) errors.prompt = marker;
	} else if (isKlingOmniMedia(row.key)) {
		const marker = omniMarkerProblem(
			prompt,
			row.frames?.length ?? value.references?.length ?? 0,
			!!row.frames,
		);
		if (marker) errors.prompt = marker;
	} else if (row.prompt.refuses?.some((sequence) => prompt.includes(sequence)))
		errors.prompt = `Remove ${row.prompt.refuses.map((sequence) => `“${sequence}”`).join(" and ")} from the prompt: ToAPIs refuses them for this model.`;
	const wan = isWan26Generation(row.key);
	const scalarStart = kling21StartTier(row.key);
	const runway = sameQueueKey(row.key, runwayReference);
	const checkUnicode =
		runway ||
		!!limits?.mixed ||
		isKlingOmniReference(row.key) ||
		wan ||
		klingStandardFrameTier(row.key) ||
		isPoyoHailuo(row.key) ||
		isKling45(row.key) ||
		isMuseVideoStart(row.key);
	if (checkUnicode && !prompt.isWellFormed()) errors.prompt = "Enter valid Unicode text.";
	const chosen: Record<string, Value> = {};
	for (const field of row.fields) {
		const value = options[field.wire];
		const given =
			typeof value === "string" &&
			((scalarStart && field.wire === "negative_prompt") ||
				field.wire === "metadata.negative_prompt" ||
				(field.wire === "metadata.template" && wan))
				? value.trim()
				: value;
		// A cleared text field is omitted. ToAPIs numbers and switches still reject an empty string.
		if (
			!Object.hasOwn(options, field.wire) ||
			(field.optional &&
				field.follows !== "omit" &&
				given === "" &&
				(row.key.provider !== "toapis" || field.kind === "free-text"))
		) {
			if (!field.optional) errors[field.wire] = fieldError(field, undefined) as string;
			continue;
		}
		if (
			field.kind === "free-text" &&
			typeof given === "string" &&
			!given.isWellFormed() &&
			(scalarStart || wan || isKlingNegativePrompt(row.key) || isKlingOmniReference(row.key))
		) {
			errors[field.wire] = "Enter valid Unicode text.";
			continue;
		}
		const error = fieldError(field, given);
		if (error) errors[field.wire] = error;
		else chosen[field.wire] = given as Value;
	}
	for (const combination of row.combinations) {
		if (!combinationApplies(combination, chosen)) continue;
		for (const [wire, values] of Object.entries(combination.refuses))
			if (refusedBy(values, chosen[wire]) && !errors[wire])
				errors[wire] = refusedMessage(combination, chosen, wire, chosen[wire]);
	}
	// The server's row keeps its fixed frame fields in its cells; they join the chosen values
	// before a cell is checked, and an error names the first field the creator chose (G8).
	const fixed = ("fixed" in row && (row.fixed as Record<string, Value> | undefined)) || {};
	const frame = row.cells?.fields ?? [];
	const chosenFrame = frame.filter((wire) => !Object.hasOwn(fixed, wire));
	if (
		frame.length &&
		!frame.some((wire) => errors[wire]) &&
		!offeredSetting(row, { ...chosen, ...fixed })
	)
		errors[chosenFrame[0] ?? frame[0]] =
			`This model does not offer ${frame.map((wire) => String({ ...chosen, ...fixed }[wire])).join(" × ")} yet.`;
	// A frame row's URLs, one per slot in role order: trimmed and sent exactly, never opened (G8).
	let frames: string[] | undefined;
	if (row.frames && value.frames) {
		frames = value.frames.map((entry) => entry.trim());
		for (const [index, slot] of row.frames.entries()) {
			const problem =
				row.key.provider === "toapis"
					? frameUrlProblem(
							toapisFrameRole[slot.role],
							frames[index],
							isFlashFrame(row.key) ||
								isGrokFrame(row.key) ||
								isWan26Frame(row.key) ||
								isKlingFlashFrame(row.key) ||
								isKlingOmniFrame(row.key)
								? "http-or-https"
								: "https",
						)
					: poyoFrameProblem(slot.role, frames[index]);
			if (problem) errors[frameErrorKey(slot.role)] = problem;
			else if (checkUnicode && !frames[index].isWellFormed())
				errors[frameErrorKey(slot.role)] = "Enter valid Unicode text.";
		}
		if (
			row.key.provider === "toapis" &&
			frames.length === 2 &&
			frames[0] === frames[1] &&
			!errors[frameErrorKey("end")]
		)
			errors[frameErrorKey("end")] = duplicateFrames;
	}
	// A reference row's URLs, in the order sent: trimmed and sent exactly, never opened (G8b). The
	// row offers its own documented maximum, so H3 Max refuses a tenth.
	let references: string[] | undefined;
	let referenceVideo: string | undefined;
	let referenceVideos: string[] | undefined;
	let referenceAudio: string | undefined;
	if (limits?.mixed)
		Object.assign(errors, extMixedErrors(value, chosen.seconds, limits, limits.mixed));
	else if (wan && Object.hasOwn(value, "referenceAudio")) {
		if (typeof value.referenceAudio === "string") referenceAudio = value.referenceAudio.trim();
		const issue = wanAudioProblem(referenceAudio, frames?.[0]);
		if (issue) errors.referenceAudio = issue;
	} else if (value.referenceVideo !== undefined) {
		referenceVideo = value.referenceVideo.trim();
		if (!parseReferenceUrl(referenceVideo)) errors.referenceVideo = linkError("video");
		if (Number(chosen.duration) > 15) errors.duration = "Choose 2–15 seconds for video guidance.";
	} else if (row.references && value.references) {
		const kind = row.references.httpsOnly ? "image" : seedanceReferenceKind(row.key);
		references = value.references.map((entry) => entry.trim());
		let { min, max } = row.references;
		if (limits && value.referenceVideos) {
			min = 0;
			max = limits.images;
			referenceVideos = value.referenceVideos.map((entry) => entry.trim());
			for (const [index, link] of referenceVideos.entries())
				if (!parseReferenceUrl(link))
					errors[referenceErrorKey(references.length + index + 1)] = linkError("video");
		}
		if (Object.hasOwn(value, "referenceAudio")) {
			if (typeof value.referenceAudio === "string") referenceAudio = value.referenceAudio.trim();
			if (!referenceAudio || !parseReferenceUrl(referenceAudio))
				errors.referenceAudio = linkError("audio");
			else if (
				isToapisHappyWanReference(row.key) &&
				seedanceReferenceProblem("image-audio", 2, referenceAudio)
			)
				errors.referenceAudio = seedanceAudioReferenceError;
			else if (references.includes(referenceAudio))
				errors.referenceAudio = "Use a different link for audio and images.";
		}
		const audioCount = value.audioCount ?? 1;
		if (
			references.length < min ||
			references.length > max ||
			(kind === "image-audio" &&
				!isSeedanceImageAudioCounts(seedanceImageAudioCounts(references.length, audioCount)))
		)
			errors.references =
				kind === "video"
					? seedanceVideoReferenceCountError
					: kind === "image-audio"
						? seedanceImageAudioCountError
						: min === max
							? `Add exactly ${max} reference image${max === 1 ? "" : "s"}.`
							: `Add ${min} to ${max} reference images.`;
		if (isExtReference(row.key) && chosen.seconds === 15 && references.length > 10)
			errors.seconds =
				"15 seconds allows at most 10 images. Choose another duration or remove images.";
		const kling = isKling4Reference(row.key);
		const klingOmni = isKlingOmniReference(row.key);
		const publicLinks = kling || klingOmni || isGrokReference(row.key);
		const seen = new Set<string>();
		for (const [index, link] of references.entries()) {
			const problem = publicLinks
				? frameUrlProblem("first_frame", link) &&
					"Enter a public HTTP or HTTPS image URL without credentials, up to 2,048 UTF-8 bytes."
				: kind
					? seedanceReferenceProblem(kind, index + 1, link, references.length, audioCount)
					: poyoReferenceProblem(index + 1, link);
			if (problem) errors[referenceErrorKey(index + 1)] = problem;
			else if ((klingOmni || runway) && !link.isWellFormed())
				errors[referenceErrorKey(index + 1)] = "Enter valid Unicode text.";
			else if (kling) {
				const id = kling4LinkIdentity(new URL(link));
				if (seen.has(id))
					errors[referenceErrorKey(index + 1)] = "Use a different link for each image.";
				seen.add(id);
			}
		}
		// Keep repeated links in one group. Report cross-role reuse on the offending audio slot.
		if (kind === "image-audio" && !errors.references) {
			const images = references.slice(0, -audioCount);
			for (const [i, url] of references.slice(-audioCount).entries()) {
				if (images.includes(url))
					errors[referenceErrorKey(images.length + i + 1)] ??= seedanceCrossMediaRepeat;
			}
		}
	}
	// The parser counts each link as entered. Shortening helps only a link with no other problem.
	const checkLength = (key: string, link: unknown) => {
		if (typeof link === "string" && link.length > maxLinkLength) errors[key] ??= tooLongError;
	};
	row.frames?.forEach(({ role }, i) => {
		checkLength(frameErrorKey(role), value.frames?.[i]);
	});
	[value.references, value.referenceVideos, value.referenceAudioUrls]
		.flatMap((links) => links ?? [])
		.forEach((link, i) => {
			checkLength(referenceErrorKey(i + 1), link);
		});
	checkLength("referenceVideo", value.referenceVideo);
	checkLength("referenceAudio", value.referenceAudio);
	return {
		errors,
		chosen,
		prompt,
		frames,
		references,
		referenceVideo,
		referenceVideos,
		referenceAudio,
	};
}

/**
 * The exact body a validated draft sends: the prompt, its options in field order (an empty
 * optional field is left out), the row's fixed values, and the D4 field as `false` unless the
 * row is closed-absent. No defaults are added.
 */
export function buildDerivedVideoBody(row: VideoQueueRow, draft: DerivedVideoDraft): PoyoVideoBody {
	// A clip overrides 1.1's duration, so the request leaves it out.
	const ignored = draft.referenceVideos && omniClips(row.key)?.ignores;
	const options = Object.fromEntries(
		row.fields
			.filter((field) => Object.hasOwn(draft.options, field.wire) && field.wire !== ignored)
			.map((field) => [field.wire, draft.options[field.wire]]),
	);
	return {
		model: row.key.model,
		input: {
			// A blank optional prompt is left out (G8).
			...((draft.prompt !== "" || !row.prompt.optional) && { prompt: draft.prompt }),
			...options,
			...(row.frames &&
				(draft.separateClosingLink && isPoyoHappyWanPair(row.key) && draft.frames?.length === 2
					? { image_urls: [draft.frames[0]], last_frame_url: draft.frames[1] }
					: frameInput(row.frames, draft.frames ?? []))),
			...(draft.namedSubjects && { kling_elements: subjectInput(draft.namedSubjects) }),
			// A reference row's links, in order, on its reference wire (G8b).
			...(draft.referenceVideo !== undefined
				? { reference_video_urls: [draft.referenceVideo] }
				: row.references &&
					(!draft.referenceVideos || !!draft.references?.length) && {
						[row.references.wire]: draft.references ?? [],
					}),
			...(draft.referenceVideos && { reference_video_urls: draft.referenceVideos }),
			...(isHappyWanReference(row.key) &&
				draft.referenceAudio && { reference_audio_urls: [draft.referenceAudio] }),
			...(klingReferences(row.key) && {
				...(draft.startImage && { image_urls: [draft.startImage] }),
				...(draft.subjects && {
					kling_elements: draft.subjects.map((element_input_urls) => ({ element_input_urls })),
				}),
			}),
			...(row.fixed as Record<string, Value> | undefined),
			// A closed-absent row omits the field after its acknowledgement (spec, D4).
			...(row.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
		},
	};
}

/** The reviewed fields sent to ToAPIs' unified video route. */
export function buildToapisDerivedVideoBody(row: VideoQueueRow, draft: DerivedVideoDraft) {
	// Only reviewed settings, selectors and explicit frame fields can create metadata. Never expand arbitrary dotted paths.
	const {
		"metadata.movement_amplitude": movement_amplitude,
		"metadata.audio_type": audio_type,
		"metadata.extra.prompt_expansion_mode": expansion,
		"metadata.negative_prompt": negative,
		"metadata.template": template,
		"metadata.shot_type": shot_type,
		"metadata.temperature": temperature,
		"metadata.topP": topP,
		"metadata.cfg_scale": cfg_scale,
		"metadata.prompt_optimizer": prompt_optimizer,
		"metadata.fast_pretreatment": fast_pretreatment,
		"metadata.aigc_watermark": aigc_watermark,
		tools,
		...options
	} = Object.fromEntries(
		row.fields
			.filter(({ wire }) => Object.hasOwn(draft.options, wire))
			.map(({ wire }) => [wire, draft.options[wire]]),
	);
	const frames = draft.frames;
	// HappyHorse explicitly requires a different field for zero (generation line 128).
	const zeroSeed = isHappyHorseGeneration(row.key) && options.seed === 0;
	if (zeroSeed) delete options.seed;
	const metadata = {
		...(zeroSeed && { seed: 0 }),
		...(isKlingOmniFrame(row.key) &&
			frames && {
				image_list: frames.map((image_url, index) => ({
					image_url,
					type: index ? "end_frame" : "first_frame",
				})),
			}),
		...(isKlingOmniReference(row.key) && {
			image_list: draft.references?.map((image_url) => ({ image_url })),
		}),
		...(isGeminiOmniFrame(row.key) && { task: "image_to_video" }),
		...(isHailuoFrame(row.key) && frames?.[1] && { last_frame_image: frames[1] }),
		...(typeof movement_amplitude === "string" && { movement_amplitude }),
		...(typeof audio_type === "string" && { audio_type }),
		...(typeof expansion === "string" && { extra: { prompt_expansion_mode: expansion } }),
		...(isWan26Generation(row.key) && draft.referenceAudio && { audio_url: draft.referenceAudio }),
		...(typeof shot_type === "string" && { shot_type }),
		...(typeof template === "string" && { template }),
		...(typeof negative === "string" && { negative_prompt: negative }),
		...(typeof temperature === "number" && { temperature }),
		...(typeof topP === "number" && { topP }),
		...(typeof cfg_scale === "number" && { cfg_scale }),
		...(typeof prompt_optimizer === "boolean" && { prompt_optimizer }),
		...(typeof fast_pretreatment === "boolean" && { fast_pretreatment }),
		...(typeof aigc_watermark === "boolean" && { aigc_watermark }),
	};
	const kind = seedanceReferenceKind(row.key);
	const references: readonly string[] = draft.references ?? [];
	const audioCount = draft.audioCount ?? 1;
	return {
		...options,
		...(tools === "web_search" && { tools: [{ type: tools }] }),
		...row.fixed,
		model: row.key.model,
		...((draft.prompt !== "" || !row.prompt.optional) && { prompt: draft.prompt }),
		...(Object.keys(metadata).length > 0 && { metadata }),
		...(isGrokFrame(row.key) && frames
			? { image: frames[0], ...(frames.length === 2 && { last_frame: frames[1] }) }
			: (isViduFrame(row.key) ||
						isHappyHorseFrame(row.key) ||
						isGeminiOmniFrame(row.key) ||
						isWan26Frame(row.key)) &&
					frames
				? { image_urls: frames }
				: isHailuoFrame(row.key) && frames
					? { image_urls: [frames[0]] }
					: isMagiKey(row.key) && frames
						? { image_urls: [frames[0]], ...(frames.length === 2 && { last_frame_url: frames[1] }) }
						: row.frames &&
							!isKlingOmniFrame(row.key) &&
							frames && {
								image_with_roles: row.frames.map(({ role }, i) => ({
									role: toapisFrameRole[role],
									url: frames[i],
								})),
							}),
		...(isKling4Reference(row.key) && { image_urls: references }),
		...((isExtReference(row.key) ||
			isGrokReference(row.key) ||
			isHappyHorseReference(row.key) ||
			isToapisHappyWanReference(row.key)) &&
			row.references && { reference_images: references }),
		...(isExtMixed(row.key) && {
			...(references.length > 0 && { reference_images: references }),
			...(draft.referenceVideos?.length && {
				video_with_roles: draft.referenceVideos.map((url) => ({
					url,
					role: "reference_video" as const,
				})),
			}),
			...(draft.referenceAudioUrls?.length && {
				audio_with_roles: draft.referenceAudioUrls.map((url) => ({
					url,
					role: "reference_audio" as const,
				})),
			}),
		}),
		...(isToapisHappyWanReference(row.key) &&
			draft.referenceAudio && {
				audio_with_roles: [{ url: draft.referenceAudio, role: "reference_audio" as const }],
			}),
		...(kind === "image" && {
			image_with_roles: references.map((url) => ({ url, role: "reference_image" as const })),
		}),
		...(kind === "video" && {
			video_with_roles: references.map((url) => ({ url, role: "reference_video" as const })),
		}),
		// Each group keeps its own order (G11c).
		...(kind === "image-audio" && {
			image_with_roles: references
				.slice(0, -audioCount)
				.map((url) => ({ url, role: "reference_image" as const })),
			audio_with_roles: references
				.slice(-audioCount)
				.map((url) => ({ url, role: "reference_audio" as const })),
		}),
	};
}

/**
 * A value as the composer shows it: explicit `W*H` dimensions are a frame, and a switch is on
 * or off.
 */
export function frameValueLabel(wire: string, value: Value) {
	if (wire === "tools") return "Request web search";
	if (wire === "duration" && value === -1) return "Smart";
	if (wire === "metadata.shot_type")
		return value === "multi" ? "Cinematic cuts" : "Single continuous shot";
	if (wire === "metadata.audio_type") {
		if (value === "all") return "Speech and sound effects";
		if (value === "speech_only") return "Speech only";
		if (value === "sound-effect_only") return "Sound effects only";
	}
	if (typeof value === "boolean") return value ? "on" : "off";
	const frame =
		(wire === "aspect_ratio" || wire === "size") && /^(\d+)\*(\d+)$/.exec(String(value));
	return frame ? `${frame[1]}×${frame[2]} frame` : String(value);
}

/** What the composer announces when a choice moves other fields: one sentence per move. */
export function videoChangeAnnouncement(
	changes: readonly VideoReset[],
	wire: string,
	value: Value,
) {
	return changes
		.map(
			(change) =>
				`${capitalised(fieldLabel(change.wire))} changed from ${frameValueLabel(change.wire, change.from)} to ${frameValueLabel(change.wire, change.to)}, which this model offers with ${frameValueLabel(wire, value)}.`,
		)
		.join(" ");
}

const frameFields = (row: VideoComposerRow) => row.cells?.fields ?? [];
// The ratio follows the other frame fields; any other frame field may be chosen freely. Wan 3.0
// sends its ratio as `ratio` (G11a Wan 3.0 amendment).
const follows = (wire: string) => wire === "aspect_ratio" || wire === "ratio";

/**
 * The composer's words for a value a combination refuses beside another choice. A refused `true`
 * names its field: "This model does not offer watermark with a 1080P resolution."
 */
function refusedMessage(
	combination: VideoComposerRow["combinations"][number],
	options: Readonly<Record<string, unknown>>,
	wire: string,
	value: unknown,
) {
	const [whenWire] = Object.keys(combination.when);
	const refused = value === true ? fieldLabel(wire) : String(value);
	return `This model does not offer ${refused} with a ${String(options[whenWire])} ${fieldLabel(whenWire)}.`;
}

/** Why the row's applying combinations refuse a value beside the other choices, or null. */
export function refusalReason(
	row: VideoComposerRow,
	options: Readonly<Record<string, unknown>>,
	wire: string,
	value: Value,
) {
	const combination = refusedBeside(row, options, wire, value);
	return combination ? refusedMessage(combination, options, wire, value) : null;
}

/** The first combination that refuses this value beside the other choices. */
const refusedBeside = (
	row: VideoComposerRow,
	options: Readonly<Record<string, unknown>>,
	wire: string,
	value: Value,
) =>
	row.combinations.find(
		(combination) =>
			!Object.hasOwn(combination.when, wire) &&
			combinationApplies(combination, options) &&
			refusedBy(combination.refuses[wire], value),
	);

const omittedRatio = (row: VideoComposerRow) =>
	row.fields.find((field) => field.follows === "omit");

function offeredSetting(row: VideoComposerRow, options: Readonly<Record<string, unknown>>) {
	if (!verifiedCell(row, options)) return false;
	// With the ratio omitted, Poyo.ai may choose any of the documented presets.
	const field = omittedRatio(row);
	if (field && !Object.hasOwn(options, field.wire))
		return (
			!!field.values?.length &&
			field.values.every((value) => offersCell(row.cells, { ...options, [field.wire]: value }))
		);
	return offersCell(row.cells, options);
}

/**
 * Whether the composer offers a value: none a combination refuses beside the other choices, a
 * ratio only beside the current tier, any other frame value when some offered cell has it, and
 * every other value of a field outside the cells.
 */
export function selectableValue(
	row: VideoComposerRow,
	options: Readonly<Record<string, unknown>>,
	wire: string,
	value: Value,
) {
	if (refusedBeside(row, options, wire, value)) return false;
	const cells = row.cells;
	if (!cells || !frameFields(row).includes(wire)) return true;
	const tier = row.fields.find((field) => field.verified);
	if (tier) {
		const next = { ...options, [wire]: value };
		if (wire === tier.wire) return offeredSetting(row, next);
		// Changing ratio may move a scoped tier down, but never changes the chosen ratio.
		if (follows(wire))
			return (
				tier.values?.some((candidate) =>
					offeredSetting(row, { ...next, [tier.wire]: candidate }),
				) ?? false
			);
	}
	if (follows(wire)) return offersCell(cells, { ...options, [wire]: value });
	return cells.offered.some(
		(cell) =>
			String(cell[wire]).toLowerCase() === String(value).toLowerCase() && offersCell(cells, cell),
	);
}

/** One field a choice moved off a held cell or a value the row refuses beside it. */
export type VideoReset = { readonly wire: string; readonly from: Value; readonly to: Value };

/**
 * Options after one choice. A field the choice now refuses moves to its first allowed value, and
 * when the resulting cell is not offered, the first following frame field that can make an offered
 * cell moves too, as the composer then shows it. A tier field moves to its nearest allowed tier
 * instead, a tie going up (G16): 21:9 moves seedance-2's 1080p to 720p.
 */
export function chooseVideoOption(
	row: VideoComposerRow,
	options: Readonly<Record<string, Value>>,
	wire: string,
	value: Value,
	match?: { readonly wire: string; readonly shape: Shape },
) {
	const next: Record<string, Value> = { ...options, [wire]: value };
	const changes: VideoReset[] = [];
	const move = (field: string, to: Value) => {
		changes.push({ wire: field, from: next[field], to });
		next[field] = to;
	};
	const tier = tierField(row.fields);
	// The nearest allowed tier on the tier field, else the first allowed value; a switch's values
	// are off, then on.
	const pick = (field: QueueField, allows: (candidate: Value) => boolean) =>
		(field === tier
			? nearestTier(field, next[field.wire], (value) => allows(value as Value))
			: undefined) ??
		(field.values ?? (field.kind === "boolean" ? [false, true] : [])).find((candidate) =>
			allows(candidate as Value),
		);
	for (const field of row.fields.filter((candidate) => candidate.wire !== wire)) {
		if (!Object.hasOwn(next, field.wire) || !refusedBeside(row, next, field.wire, next[field.wire]))
			continue;
		const to = pick(field, (candidate) => !refusedBeside(row, next, field.wire, candidate));
		if (to !== undefined) move(field.wire, to as Value);
		else if (field.wire === "metadata.audio_type") delete next[field.wire];
	}
	// A matched ratio follows the starting frame at the new options (G15), before the cell check,
	// so an already-offered cell is matched again too; any change to it is one entry.
	const rematch = match && match.wire !== wire;
	if (rematch) {
		const target = videoRatioFor(row, next, match.shape);
		if (target !== null) next[match.wire] = target;
	}
	const done = () =>
		rematch
			? { options: next, changes: oneVideoChange(changes, options, next, match.wire) }
			: { options: next, changes };
	if (offeredSetting(row, next)) return done();
	if (tier?.verified) {
		if (wire !== tier.wire) {
			const to = nearestTier(tier, next[tier.wire], (candidate) =>
				offeredSetting(row, { ...next, [tier.wire]: candidate }),
			);
			if (to !== undefined) {
				move(tier.wire, to as Value);
				return done();
			}
		}
		return { options: { ...options }, changes: [] };
	}
	for (const field of row.fields.filter(
		(candidate) => candidate.wire !== wire && frameFields(row).includes(candidate.wire),
	)) {
		const to = pick(field, (candidate) =>
			offersCell(row.cells, { ...next, [field.wire]: candidate }),
		);
		if (to === undefined) continue;
		move(field.wire, to as Value);
		break;
	}
	return done();
}

/** The changes with every move of `field` folded into one, from its original value; none if equal. */
function oneVideoChange(
	changes: readonly VideoReset[],
	options: Readonly<Record<string, Value>>,
	next: Readonly<Record<string, Value>>,
	field: string,
): VideoReset[] {
	const at = changes.findIndex((change) => change.wire === field);
	const rest = changes.filter((change) => change.wire !== field);
	if (options[field] === next[field]) return rest;
	rest.splice(at < 0 ? rest.length : at, 0, { wire: field, from: options[field], to: next[field] });
	return rest;
}

// HappyWan Adaptive considers the prompt too, so it only applies by explicit choice.
export function followsVideoInput(row: VideoComposerRow, value: unknown) {
	if (omittedRatio(row)) return value === undefined;
	return (
		(value === "auto" && !isSeedance2FrameAuto(row.key)) ||
		(value === "adaptive" &&
			row.key.provider === "poyo" &&
			["wan3.0-image-to-video", "wan3.0-prime-image-to-video"].includes(row.key.model))
	);
}

const followValues = ["auto", "adaptive"];

/**
 * For a known starting frame (G15), prefer a documented follow value, then the closest
 * offered ratio at this resolution. Leave verified choices and rows without a ratio alone.
 */
export function videoRatioFor(
	row: VideoComposerRow,
	options: Readonly<Record<string, Value>>,
	shape: Shape | null | undefined,
): Value | null {
	const field = row.fields.find((item) => item.wire === "aspect_ratio" && item.kind === "enum");
	if (!field || field.follows === "omit" || knownRatio(shape) === null) return null;
	if (verifiedRatio(row.fields, options, field.wire)) return null;
	const passes = (candidate: unknown) =>
		selectableValue(row, options, field.wire, candidate as Value) &&
		chooseVideoOption(row, options, field.wire, candidate as Value).changes.length === 0;
	const follow = followValues.find(
		(candidate) =>
			followsVideoInput(row, candidate) && field.values?.includes(candidate) && passes(candidate),
	);
	if (follow) return follow;
	const value = closestValue(field.values ?? [], shape, field.preselect, passes);
	return value === undefined ? null : (value as Value);
}
