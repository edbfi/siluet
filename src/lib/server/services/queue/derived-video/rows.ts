import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isExtMedia, isExtMixed, isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isPublicReferenceUrl } from "../../../../shared/image-studio/file-edit";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { isFlashFrame } from "../../../../shared/media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../../../../shared/media-catalog/gemini-omni";
import { isHailuoFrame } from "../../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame } from "../../../../shared/media-catalog/happyhorse";
import { isLegacyKlingFrame } from "../../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../../shared/media-catalog/magi";
import { isPoyoHappyWan } from "../../../../shared/media-catalog/poyo-happywan";
import { type QueueKey, sameQueueKey } from "../../../../shared/media-catalog/queue-row";
import { type RowSchemas, validateBody } from "../../../../shared/media-catalog/schema";
import {
	isSeedance2Frame,
	isSeedance2Text,
} from "../../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame, isGrokReference } from "../../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniFrame,
	isKlingOmniReference,
} from "../../../../shared/media-catalog/toapis-kling-omni";
import {
	isKling4Reference,
	isKlingFlashFrame,
} from "../../../../shared/media-catalog/toapis-kling4";
import { isWan26Frame } from "../../../../shared/media-catalog/toapis-wan26";
import type { VideoQueueRow } from "../../../../shared/media-catalog/video-queue";
import { isViduModel } from "../../../../shared/media-catalog/vidu-frames";
import {
	buildDerivedVideoBody,
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { validExtBody, validExtMixedBody } from "../../../../shared/video-studio/ext-body";
import { subjectLinks } from "../../../../shared/video-studio/kling-subjects";
import { kling21StartTier, validKling21Start } from "../../../../shared/video-studio/kling21";
import {
	klingO3StartTier,
	klingStandardPairTier,
	klingStandardShotBinding,
	validKlingStandardShot,
} from "../../../../shared/video-studio/kling30-pair";
import {
	klingTurboStartTier,
	validKlingTurboStart,
} from "../../../../shared/video-studio/kling30-turbo";
import { isKling45, validKling45Mode } from "../../../../shared/video-studio/kling45";
import {
	isMuseVideoGeneration,
	validMuseVideoMode,
} from "../../../../shared/video-studio/muse-video";
import { isPixverseV7, validPixverseMode } from "../../../../shared/video-studio/pixverse";
import {
	hailuoPriceBinding,
	isPoyoHailuo,
	isPoyoHailuoStart,
	validHailuoStart,
	validHailuoText,
} from "../../../../shared/video-studio/poyo-hailuo";
import { runwayReference, validRunwayReference } from "../../../../shared/video-studio/runway";
import { seedanceReferenceKind } from "../../../../shared/video-studio/seedance-references";
import { isSeedance26Text } from "../../../../shared/video-studio/seedance26";
import {
	type C2Qualification,
	c2AutoSchemas,
	c2BodyMatches,
	c2Key,
	c2Selection,
} from "../../../providers/poyo/c2-qualification";
import { kling25Evidence } from "../../../providers/poyo/catalog/frames/bounds";
import {
	flux31Guides,
	flux31Input,
	flux31TextBounds,
	isFlux31Text,
} from "../../../providers/poyo/catalog/frames/flux31-text";
import { reviewedRules } from "../../../providers/poyo/catalog/rules";
import { videoDispositions } from "../../../providers/poyo/catalog/video/dispositions";
import { happyWanGenerationMatches } from "../../../providers/poyo/catalog/video/happywan";
import { isPoyoKling4, klingGenerationMatches } from "../../../providers/poyo/catalog/video/kling4";
import { kling25Input, kling25Text } from "../../../providers/poyo/catalog/video/kling25";
import { runwayInput } from "../../../providers/poyo/catalog/video/runway";
import { queueSchemas } from "../../../providers/poyo/queue-schemas";
import { textFrameIssuers } from "../../../providers/poyo/text-frame-calibrations";
import { textFrameModel } from "../../../providers/poyo/text-frame-qualification";
import { currentC2, videoQueueRowFor } from "../../../providers/poyo/video-queue";
import { flashFrameBodyProblem } from "../../../providers/toapis/video/flash-frames";
import { geminiFrameBodyProblem } from "../../../providers/toapis/video/gemini-omni";
import {
	grokFrameBodyProblem,
	grokReferenceBodyProblem,
} from "../../../providers/toapis/video/grok";
import {
	hailuoEvidenceProblem,
	hailuoFrameBodyProblem,
} from "../../../providers/toapis/video/hailuo";
import { happyHorseFrameBodyProblem } from "../../../providers/toapis/video/happyhorse";
import { happyWanReferenceBodyProblem } from "../../../providers/toapis/video/happywan";
import { klingFrameBodyProblem } from "../../../providers/toapis/video/kling-frames";
import {
	klingOmniFrameBodyProblem,
	klingOmniReferenceBodyProblem,
} from "../../../providers/toapis/video/kling-omni-frames";
import {
	kling4ReferenceBodyProblem,
	klingFlashFrameBodyProblem,
} from "../../../providers/toapis/video/kling4-media";
import { magiBodyProblem } from "../../../providers/toapis/video/magi";
import { h3BodyProblem, usesH3Evidence } from "../../../providers/toapis/video/minimax-h3";
import { videoNumberProblem } from "../../../providers/toapis/video/numbers";
import { seedance2FrameBodyProblem } from "../../../providers/toapis/video/seedance-2-frames";
import {
	isDerivedSeedanceText,
	seedance2TextBodyProblem,
} from "../../../providers/toapis/video/seedance-2-text";
import { viduFrameBodyProblem } from "../../../providers/toapis/video/vidu-frames";
import { wan26FrameBodyProblem } from "../../../providers/toapis/video/wan26-frame";
import {
	toapisVideoDescriptorFor,
	videoEvidenceProblem,
} from "../../../providers/toapis/video-rows";
import { isPoyoInput, poyoInputSeconds, poyoWireMatches } from "../contracts/poyo-input";
import type { DerivedVideoRequest } from "./request";
import { standardTextQualified } from "./standard-text";

/** Where a derived video row and its pinned schemas come from: the current projection by default. */
export type DerivedVideoRows = {
	readonly c2?: C2Qualification;
	readonly row: (key: QueueKey) => VideoQueueRow | undefined;
	readonly schemas: (key: QueueKey) => RowSchemas | undefined;
};

const videoReaders = {
	poyo: videoQueueRowFor,
	toapis: toapisVideoDescriptorFor,
} satisfies Record<QueueKey["provider"], DerivedVideoRows["row"]>;

export const derivedVideoRows: DerivedVideoRows = {
	c2: currentC2,
	row: (key) =>
		Object.hasOwn(videoReaders, key.provider) ? videoReaders[key.provider](key) : undefined,
	schemas: (key) => (key.provider === "poyo" ? queueSchemas(key) : undefined),
};

/**
 * The current row and exact body for a derived video draft, or null when the row is gone or no
 * longer accepts the draft: the browser's validation, then both pinned schemas with the reviewed
 * rules, no defaults.
 */
export function resolveDerivedVideo(
	live: DerivedVideoRequest,
	rows = derivedVideoRows,
	frameIssuers = textFrameIssuers,
) {
	if (live.key.provider !== "poyo") return null;
	const base = rows.row(live.key);
	const schemas = rows.schemas(live.key);
	if (!base || !schemas || !sameQueueKey(base.key, live.key)) return null;
	const c2 = sameQueueKey(live.key, c2Key);
	if (
		c2 &&
		base.cells?.offered.some((cell) => cell.aspect_ratio === "auto") &&
		!c2AutoSchemas(schemas)
	)
		return null;
	const selection = c2 ? c2Selection(base, rows.c2, live.draft.options.resolution) : { row: base };
	if (!selection) return null;
	const { row, scope } = selection;
	const validated = validateDerivedVideoDraft(row, live.draft);
	if (!validated.ok) return null;
	const body = buildDerivedVideoBody(row, validated.draft);
	if (
		textFrameModel(row.key) === "seedance-2" &&
		!standardTextQualified(row, schemas, frameIssuers, body.input.aspect_ratio)
	)
		return null;
	const {
		frames,
		startImage,
		references,
		referenceVideo,
		referenceVideos,
		subjects,
		namedSubjects,
	} = validated.draft;
	const inputUrls = [
		...(frames ?? []),
		...(startImage ? [startImage] : []),
		...(references ?? []),
		...(referenceVideo ? [referenceVideo] : []),
		...(referenceVideos ?? []),
		...(subjects?.flat() ?? []),
		...(namedSubjects?.flatMap(subjectLinks) ?? []),
	];
	if (inputUrls.length && !isPoyoInput(row.key) && !isPoyoHappyWan(row.key)) return null;
	const seconds = poyoInputSeconds(row.key);
	// A missing limit is a Review blocker. A different limit cannot use this delivery profile.
	if (
		seconds !== undefined &&
		((row.save && row.save.seconds !== seconds) ||
			!poyoWireMatches(row.key, body.input, inputUrls, validated.draft))
	)
		return null;
	const validateStart = kling21StartTier(live.key)
		? validKling21Start
		: klingTurboStartTier(live.key)
			? validKlingTurboStart
			: null;
	if (
		validateStart &&
		(!schemas.rest ||
			!isDeepStrictEqual(row, videoQueueRowFor(live.key)) ||
			!validateStart(body.input))
	)
		return null;
	if (
		(klingStandardPairTier(live.key) || klingO3StartTier(live.key)) &&
		(!schemas.rest ||
			!row.following ||
			row.cells ||
			row.save?.seconds !== 15 ||
			row.contract !== videoQueueRowFor(live.key)?.contract ||
			!klingStandardShotBinding(row) ||
			!validKlingStandardShot(body.input, klingO3StartTier(live.key) ? 1 : 2, row.subjects))
	)
		return null;
	const runway = sameQueueKey(live.key, runwayReference);
	const kling25 = sameQueueKey(live.key, kling25Text);
	const fluxAuto = isFlux31Text(live.key) && body.input.aspect_ratio === "auto";
	if (runway && !validRunwayReference(body.input)) return null;
	const expected = runway ? runwayInput : kling25 ? kling25Input : fluxAuto ? flux31Input : null;
	if (expected) {
		// The live and checked-in readers can share a projection. Verify the actual schema too.
		for (const source of [schemas.catalog, schemas.rest])
			if (
				!source?.schema ||
				source.sha256 !== expected ||
				createHash("sha256").update(canonicalJson(source.schema)).digest("hex") !== expected
			)
				return null;
	}
	if (expected && (kling25 || fluxAuto)) {
		// Restore both pins stripped from the projection and bind the actual sources and bound.
		const { contract: digest, ...descriptor } = row;
		const contract = { ...descriptor, schemas: { catalog: expected, rest: expected } };
		const evidence = kling25
			? kling25Evidence
			: {
					guides: flux31Guides,
					bounds: flux31TextBounds.filter((bound) => bound.model === row.key.model),
				};
		const reviewed = canonicalJson({ contract, evidence });
		if (createHash("sha256").update(reviewed).digest("hex") !== digest) return null;
	}
	if (
		(isSeedance26Text(live.key) || expected) &&
		(!schemas.rest ||
			Object.keys(row.fixed ?? {}).length ||
			!isDeepStrictEqual(row, videoQueueRowFor(live.key)) ||
			!isDeepStrictEqual(schemas, queueSchemas(live.key)))
	)
		return null;
	if (isPoyoHailuo(live.key)) {
		const validate = isPoyoHailuoStart(live.key) ? validHailuoStart : validHailuoText;
		if (
			!schemas.rest ||
			!hailuoPriceBinding(row) ||
			Object.keys(row.fixed ?? {}).length ||
			!isDeepStrictEqual(row, videoQueueRowFor(live.key)) ||
			!isDeepStrictEqual(schemas, queueSchemas(live.key)) ||
			!validate(body.input)
		)
			return null;
	}
	if (
		isKling45(live.key) &&
		(!schemas.rest ||
			Object.keys(row.fixed ?? {}).length ||
			!validKling45Mode(live.key, body.input))
	)
		return null;
	if (
		isPixverseV7(live.key) &&
		(!schemas.rest ||
			Object.keys(row.fixed ?? {}).length ||
			!validPixverseMode(live.key, body.input))
	)
		return null;
	if (
		isMuseVideoGeneration(live.key) &&
		(!schemas.rest ||
			// A fixed wire must never replace a reviewed prompt, setting or list of references.
			Object.keys(row.fixed ?? {}).some((wire) => wire !== "resolution") ||
			body.input.resolution !== "720p" ||
			!validMuseVideoMode(live.key, body.input))
	)
		return null;
	if (
		isPoyoKling4(live.key) &&
		(row.contract !== videoQueueRowFor(live.key)?.contract || !klingGenerationMatches(row, schemas))
	)
		return null;
	if (scope && !c2BodyMatches(body, scope === "literal")) return null;
	if (
		isPoyoHappyWan(live.key) &&
		(row.contract !== videoQueueRowFor(live.key)?.contract ||
			!happyWanGenerationMatches(row, schemas, body.input, validated.draft))
	)
		return null;
	// G7's reading of `x-server-validation` clears text-to-video on the rows it names.
	const target = {
		model: live.key.model,
		operation: live.key.operation,
		dispositions: videoDispositions,
	};
	if (validateBody(schemas, body.input, reviewedRules, target).length) return null;
	return {
		row,
		body,
		scope,
		inputUrls,
		// The reviewed values, an optional field left empty dropped, for the saved draft.
		options: validated.draft.options,
		frames: validated.draft.startImage
			? [validated.draft.startImage]
			: (validated.draft.frames ?? []),
		subjects: validated.draft.subjects,
		namedSubjects,
		references: validated.draft.referenceVideo
			? [validated.draft.referenceVideo]
			: (validated.draft.references ?? []),
		clips: referenceVideos,
	};
}

export function resolveQueueVideo(
	live: DerivedVideoRequest,
	rows: DerivedVideoRows,
	purpose: "review" | "submit" = "submit",
	frameIssuers = textFrameIssuers,
) {
	if (live.key.provider === "poyo") {
		const resolved = resolveDerivedVideo(live, rows, frameIssuers);
		if (resolved && isPoyoInput(live.key) && !resolved.inputUrls.every(isPublicReferenceUrl))
			return null;
		return resolved && { ...resolved, provider: "poyo" as const, input: resolved.body.input };
	}
	if (live.key.provider !== "toapis" || live.key.route !== "POST /v1/videos/generations")
		return null;
	// This curated ToAPIs row is itself the reviewed schema. The same strict draft validation
	// checks each field, its domain, and the row's exact frame slots.
	if (Object.hasOwn(live.draft.options, "tools") && !isDerivedSeedanceText(live.key)) return null;
	const row = rows.row(live.key);
	if (!row || !sameQueueKey(row.key, live.key)) return null;
	if (
		(purpose === "submit" ||
			isSeedance2Text(row.key) ||
			live.draft.options.tools !== undefined ||
			isExtMedia(row.key)) &&
		(videoEvidenceProblem(row) || videoNumberProblem(row) || hailuoEvidenceProblem(row))
	)
		return null;
	let draft = live.draft;
	if (seedanceReferenceKind(row.key) === "image-audio") {
		const { references, referenceAudio, referenceAudioUrls, ...rest } = draft;
		if (!Array.isArray(references) || Object.hasOwn(draft, "audioCount")) return null;
		if (referenceAudioUrls !== undefined) {
			if (referenceAudio !== undefined || !Array.isArray(referenceAudioUrls)) return null;
			draft = {
				...rest,
				references: [...references, ...referenceAudioUrls],
				audioCount: referenceAudioUrls.length,
			};
		} else {
			if (typeof referenceAudio !== "string") return null;
			draft = { ...rest, references: [...references, referenceAudio] };
		}
	}
	const validated = validateDerivedVideoDraft(row, draft);
	if (!validated.ok) return null;
	const body = buildToapisDerivedVideoBody(row, validated.draft);
	if (isKlingOmniFrame(row.key) && klingOmniFrameBodyProblem(body, validated.draft)) return null;
	if (isKlingOmniReference(row.key) && klingOmniReferenceBodyProblem(body, validated.draft))
		return null;
	if (isWan26Frame(row.key) && wan26FrameBodyProblem(body, validated.draft)) return null;
	if (isKling4Reference(row.key) && kling4ReferenceBodyProblem(row, body, validated.draft))
		return null;
	if (isKlingFlashFrame(row.key) && klingFlashFrameBodyProblem(body, validated.draft)) return null;
	if (
		isExtReference(row.key) &&
		(!validExtBody(body, row.key.model) ||
			!isDeepStrictEqual(body, {
				model: row.key.model,
				prompt: validated.draft.prompt,
				reference_images: validated.draft.references,
				seconds: validated.draft.options.seconds,
				size: validated.draft.options.size,
				resolution: "720p",
				disable_nsfw: false,
			}))
	)
		return null;
	if (
		isExtMixed(row.key) &&
		(!validExtMixedBody(body) ||
			!isDeepStrictEqual(sentLinks(body), [
				validated.draft.references ?? [],
				validated.draft.referenceVideos ?? [],
				validated.draft.referenceAudioUrls ?? [],
			]))
	)
		return null;
	if (isGrokReference(row.key) && grokReferenceBodyProblem(body, validated.draft)) return null;
	if (isGrokFrame(row.key) && grokFrameBodyProblem(body, validated.draft)) return null;
	if (isGeminiOmniFrame(row.key) && geminiFrameBodyProblem(row, body, validated.draft)) return null;
	if (isHappyHorseFrame(row.key) && happyHorseFrameBodyProblem(body, validated.draft)) return null;
	if (isHailuoFrame(row.key) && hailuoFrameBodyProblem(body, validated.draft)) return null;
	if (isDerivedSeedanceText(row.key) && seedance2TextBodyProblem(body, validated.draft))
		return null;
	if (isSeedance2Frame(row.key) && seedance2FrameBodyProblem(row, body, validated.draft))
		return null;
	if (isFlashFrame(row.key) && flashFrameBodyProblem(row, body, validated.draft)) return null;
	if (happyWanReferenceBodyProblem(row, body, validated.draft)) return null;
	if (usesH3Evidence(row.key) && h3BodyProblem(row, body, validated.draft)) return null;
	if (isLegacyKlingFrame(row.key) && klingFrameBodyProblem(row, body, validated.draft)) return null;
	if (isViduModel(row.key.model) && viduFrameBodyProblem(row, body, validated.draft)) return null;
	if (isMagiKey(row.key) && magiBodyProblem(row, body, validated.draft)) return null;
	return {
		row,
		body,
		provider: "toapis" as const,
		input: body,
		options: validated.draft.options,
		frames: validated.draft.frames ?? [],
		references: validated.draft.references ?? [],
		clips: validated.draft.referenceVideos ?? [],
		sounds: validated.draft.referenceAudioUrls ?? [],
	};
}

/** The links a mixed Ext body really sends, by role. */
function sentLinks(body: ReturnType<typeof buildToapisDerivedVideoBody>) {
	const urls = (list?: readonly { url: string }[]) => list?.map(({ url }) => url) ?? [];
	return [body.reference_images ?? [], urls(body.video_with_roles), urls(body.audio_with_roles)];
}

export type ResolvedVideo = NonNullable<ReturnType<typeof resolveQueueVideo>>;
