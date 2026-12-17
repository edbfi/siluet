import { isFlashFrame } from "../../../../shared/media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../../../../shared/media-catalog/gemini-omni";
import { isHailuoFrame } from "../../../../shared/media-catalog/hailuo";
import {
	isHappyHorseFrame,
	isHappyHorseReference,
} from "../../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../../shared/media-catalog/happywan";
import { isLegacyKlingFrame } from "../../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../../shared/media-catalog/magi";
import { isMuseKey } from "../../../../shared/media-catalog/muse";
import { isPoyoHappyWan } from "../../../../shared/media-catalog/poyo-happywan";
import { type QueueKey, sameQueueKey } from "../../../../shared/media-catalog/queue-row";
import { type RowSchemas, validateBody } from "../../../../shared/media-catalog/schema";
import { isSeedance2Frame } from "../../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame } from "../../../../shared/media-catalog/toapis-grok-frames";
import type { VideoQueueRow } from "../../../../shared/media-catalog/video-queue";
import { isViduModel } from "../../../../shared/media-catalog/vidu-frames";
import {
	buildDerivedVideoBody,
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { seedanceReferenceKind } from "../../../../shared/video-studio/seedance-references";
import {
	type C2Qualification,
	c2BodyMatches,
	c2Key,
	c2Selection,
} from "../../../providers/poyo/c2-qualification";
import { reviewedRules } from "../../../providers/poyo/catalog/rules";
import { videoDispositions } from "../../../providers/poyo/catalog/video/dispositions";
import { happyWanGenerationMatches } from "../../../providers/poyo/catalog/video/happywan";
import { isPoyoKling4, klingGenerationMatches } from "../../../providers/poyo/catalog/video/kling4";
import { queueSchemas } from "../../../providers/poyo/queue-schemas";
import { currentC2, videoQueueRowFor } from "../../../providers/poyo/video-queue";
import {
	flashFrameBodyProblem,
	flashFrameEvidenceProblem,
} from "../../../providers/toapis/video/flash-frames";
import { geminiFrameBodyProblem } from "../../../providers/toapis/video/gemini-omni";
import {
	grokFrameBodyProblem,
	grokFrameEvidenceProblem,
} from "../../../providers/toapis/video/grok";
import {
	hailuoEvidenceProblem,
	hailuoFrameBodyProblem,
} from "../../../providers/toapis/video/hailuo";
import {
	happyHorseEvidenceProblem,
	happyHorseFrameBodyProblem,
} from "../../../providers/toapis/video/happyhorse";
import {
	happyWanEvidenceProblem,
	happyWanReferenceBodyProblem,
} from "../../../providers/toapis/video/happywan";
import {
	klingFrameBodyProblem,
	klingFrameEvidenceProblem,
} from "../../../providers/toapis/video/kling-frames";
import { magiBodyProblem, magiEvidenceProblem } from "../../../providers/toapis/video/magi";
import {
	h3BodyProblem,
	h3EvidenceProblem,
	usesH3Evidence,
} from "../../../providers/toapis/video/minimax-h3";
import { museBodyProblem } from "../../../providers/toapis/video/muse";
import { videoNumberProblem } from "../../../providers/toapis/video/numbers";
import {
	seedance2FrameBodyProblem,
	seedance2FrameEvidenceProblem,
} from "../../../providers/toapis/video/seedance-2-frames";
import {
	viduEvidenceProblem,
	viduFrameBodyProblem,
} from "../../../providers/toapis/video/vidu-frames";
import { toapisVideoDescriptorFor } from "../../../providers/toapis/video-rows";
import type { DerivedVideoRequest } from "./request";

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
export function resolveDerivedVideo(live: DerivedVideoRequest, rows = derivedVideoRows) {
	if (live.key.provider !== "poyo") return null;
	const base = rows.row(live.key);
	const schemas = rows.schemas(live.key);
	if (!base || !schemas || !sameQueueKey(base.key, live.key)) return null;
	const selection = sameQueueKey(live.key, c2Key)
		? c2Selection(base, rows.c2, live.draft.options.resolution)
		: { row: base };
	if (!selection) return null;
	const { row, scope } = selection;
	const validated = validateDerivedVideoDraft(row, live.draft);
	if (!validated.ok) return null;
	const body = buildDerivedVideoBody(row, validated.draft);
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
		// The reviewed values, an optional field left empty dropped, for the saved draft.
		options: validated.draft.options,
		frames: validated.draft.startImage
			? [validated.draft.startImage]
			: (validated.draft.frames ?? []),
		subjects: validated.draft.subjects,
		references: validated.draft.referenceVideo
			? [validated.draft.referenceVideo]
			: (validated.draft.references ?? []),
	};
}

// Check at submission and again when signing the terms after asynchronous reads.
// Undefined leaves the ordinary count-note check in place.
export function videoEvidenceProblem(row: VideoQueueRow) {
	if (row.key.provider === "toapis") {
		const problem = h3EvidenceProblem(row) ?? viduEvidenceProblem(row);
		if (problem || usesH3Evidence(row.key) || isViduModel(row.key.model)) return problem;
	}
	if (isGrokFrame(row.key)) return grokFrameEvidenceProblem(row);
	if (isSeedance2Frame(row.key)) return seedance2FrameEvidenceProblem(row);
	if (isFlashFrame(row.key)) return flashFrameEvidenceProblem(row);
	if (isLegacyKlingFrame(row.key)) return klingFrameEvidenceProblem(row);
	if (isHappyWanKey(row.key)) return happyWanEvidenceProblem(row);
	if (isMagiKey(row.key)) return magiEvidenceProblem(row);
	if (isHappyHorseReference(row.key) || isHappyHorseFrame(row.key))
		return happyHorseEvidenceProblem(row);
}

export function resolveQueueVideo(
	live: DerivedVideoRequest,
	rows: DerivedVideoRows,
	purpose: "review" | "submit" = "submit",
) {
	if (live.key.provider === "poyo") {
		const resolved = resolveDerivedVideo(live, rows);
		return resolved && { ...resolved, provider: "poyo" as const, input: resolved.body.input };
	}
	if (live.key.provider !== "toapis" || live.key.route !== "POST /v1/videos/generations")
		return null;
	// This curated ToAPIs row is itself the reviewed schema. The same strict draft validation
	// checks each field, its domain, and the row's exact frame slots.
	const row = rows.row(live.key);
	if (!row || !sameQueueKey(row.key, live.key)) return null;
	if (
		purpose === "submit" &&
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
	if (isGrokFrame(row.key) && grokFrameBodyProblem(body, validated.draft)) return null;
	if (isGeminiOmniFrame(row.key) && geminiFrameBodyProblem(row, body, validated.draft)) return null;
	if (isHappyHorseFrame(row.key) && happyHorseFrameBodyProblem(body, validated.draft)) return null;
	if (isHailuoFrame(row.key) && hailuoFrameBodyProblem(body, validated.draft)) return null;
	if (isSeedance2Frame(row.key) && seedance2FrameBodyProblem(row, body, validated.draft))
		return null;
	if (isFlashFrame(row.key) && flashFrameBodyProblem(row, body, validated.draft)) return null;
	if (happyWanReferenceBodyProblem(row, body, validated.draft)) return null;
	if (isMuseKey(row.key) && museBodyProblem(row, body, purpose)) return null;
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
	};
}

export type ResolvedVideo = NonNullable<ReturnType<typeof resolveQueueVideo>>;
