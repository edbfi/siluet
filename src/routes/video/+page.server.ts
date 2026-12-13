import { flashEditAdmission, flashEditBlocker } from "#lib/server/providers/toapis/flash-edit.ts";
import {
	localFlashMp4Qualified,
	localMiniMp4Qualified,
	localMp4AudioQualified,
	localMp4Qualified,
} from "#lib/server/services/file-edit/mp4-qualification.ts";
import { localWavQualified } from "#lib/server/services/file-edit/wav-qualification.ts";
import { loadRunAgain } from "#lib/server/services/prompts/run-again.ts";
import { videoPrefill } from "#lib/server/services/prompts/video-prefill.ts";
import { extensionHolds } from "#lib/server/services/video-studio/extension-holds.ts";
import { seedreamProviderNames } from "#lib/shared/image-studio/seedream-options.ts";
import {
	parsePickerToken,
	queuedVideoChoices,
	reviewOnlyVideoRows,
} from "#lib/shared/media-catalog/picker.ts";
import type { VideoQueueOperation } from "#lib/shared/media-catalog/queue-row.ts";
import { releasedVideoOperations, seedanceOperation } from "#lib/shared/media-catalog/registry.ts";
import {
	poyoVideoComposer,
	toapisVideoComposer,
	videoComposerRows,
} from "#lib/shared/media-catalog/video-queue.ts";
import {
	localImageLimit,
	maxMp4AttachedBytes,
	maxMp4SentBytes,
} from "#lib/shared/media-staging/limits.ts";
import {
	firstFrameBasis,
	firstFrameFraming,
	firstFrameOperation,
	firstFrameShapeLimit,
} from "#lib/shared/video-studio/first-frame-framing.ts";
import { imageFrameHints } from "#lib/shared/video-studio/keyframes.ts";
import { poyoFrameHint } from "#lib/shared/video-studio/poyo-frames.ts";
import { referenceHints } from "#lib/shared/video-studio/reference-hints.ts";
import {
	editAcceptance,
	flashSourceHint,
	sourceClipHint,
} from "#lib/shared/video-studio/source-edit.ts";
import ledger from "../../../docs/media-catalog.v1.json";
import type { PageServerLoad } from "./$types";

const operationNames: Record<VideoQueueOperation, string> = {
	"text-to-video": "Text to video",
	"first-frame-to-video": "Animate a still",
	"first-and-last-frame-to-video": "First and last frame",
	"reference-to-video": "Guide with reference images",
	"image-reference-to-video": "Guide with reference images",
	"video-reference-to-video": "Guide with reference videos",
	"multimodal-reference-to-video": "Guide with an image and audio",
};

const providers = ["poyo", "toapis"] as const;
const flashMp4 = localMp4Qualified && localFlashMp4Qualified;
const miniMp4 = localMp4Qualified && localMp4AudioQualified && localMiniMp4Qualified;
const mp4Limits = `Attach up to ${maxMp4AttachedBytes / 1_000_000} MB per file. Each prepared copy must fit ${maxMp4SentBytes / 1_000_000} MB.`;
const releasedFamilies = ["seedance", "hailuo"];
// A derived row is listed once, in its own Queue or Review-only group. A model with a
// shipped operation keeps its route here; its derived frame operations are its modes (G8).
const shipped = new Set(releasedVideoOperations.map(({ key }) => `${key.provider} ${key.model}`));
const videoChoices = queuedVideoChoices
	.filter(({ provider, model }) => provider !== "poyo" || !shipped.has(`${provider} ${model}`))
	.map(({ provider, model }) => ({ provider, model }));
const poyoSeedance = [...queuedVideoChoices, ...reviewOnlyVideoRows].find(
	({ provider, model }) => provider === "poyo" && model === "seedance-2.5",
);
const derived = new Set(
	[...queuedVideoChoices, ...reviewOnlyVideoRows]
		.map(({ provider, model }) => `${provider} ${model}`)
		.filter((key) => !shipped.has(key)),
);
const reviewRows = [
	...reviewOnlyVideoRows,
	...extensionHolds.filter(
		({ provider, model }) =>
			!shipped.has(`${provider} ${model}`) && !derived.has(`${provider} ${model}`),
	),
];
const firstFrameGuidance = new Map(
	Object.entries(firstFrameFraming).map(([model, framing]) => [
		model,
		{
			hold: framing.hold,
			reviewDetail: framing.source
				? `${firstFrameBasis(framing)} Siluet has a starting-frame range at ${framing.tiers.join(" and ")}.${framing.provider ? "" : " Poyo.ai has yet to confirm the same output dimensions for its route."}`
				: undefined,
			shapeLimits: new Map(
				framing.tiers.flatMap((tier) => {
					const ratio = firstFrameShapeLimit(model, firstFrameOperation, tier);
					return ratio ? [[tier, ratio] as const] : [];
				}),
			),
		},
	]),
);

export const load: PageServerLoad = async ({ url, locals }) => {
	const flashEditAvailable = flashEditBlocker(flashEditAdmission) === null;
	const saved = await loadRunAgain(locals.studio, "video", url.searchParams);
	const prefill =
		saved &&
		("draft" in saved
			? {
					...videoPrefill(saved.draft, saved.prompt, flashEditAvailable || flashMp4),
					revision: saved.revision,
					startupId: locals.studio.startupId,
					sessionId: locals.session?.sessionId,
				}
			: saved);
	const provider =
		prefill && "model" in prefill ? (prefill.derived ?? prefill.model)?.provider : null;
	const disconnected =
		provider &&
		!(await locals.studio.providers.statuses()).some(
			(status) => status.id === provider && status.state === "connected",
		)
			? provider
			: null;
	const routes = ledger.families
		.filter((family) => releasedFamilies.includes(family.id))
		.map((family) => ({
			label: family.label,
			routes: family.models.flatMap((model) =>
				providers.flatMap((provider) =>
					model[provider].flatMap((id) => {
						if (derived.has(`${provider} ${id}`)) return [];
						// Each provider record answers for itself, so ToAPIs H3 Max never borrows Poyo's route.
						const operation = releasedVideoOperations.find(
							(entry) => entry.key.provider === provider && entry.key.model === id,
						);
						return {
							id,
							label: `${model.label} · ${seedreamProviderNames[provider]}`,
							reason: operation
								? null
								: `Not available on ${seedreamProviderNames[provider]} in this release`,
						};
					}),
				),
			),
		}));
	const requested = url.searchParams.get("model");
	const selected = requested ? parsePickerToken(requested) : null;
	const initialReleased = releasedVideoOperations.find(
		({ key }) =>
			key.model === (selected?.model ?? requested) &&
			(!selected || key.provider === selected.provider),
	);
	const initialDerived =
		selected && !initialReleased
			? videoComposerRows.find(
					({ key }) => key.provider === selected.provider && key.model === selected.model,
				)?.key
			: undefined;
	const initialReviewOnly =
		!initialReleased && !initialDerived
			? reviewRows.find(
					({ provider, model, operations }) =>
						provider === (selected?.provider ?? "poyo") &&
						model === (selected?.model ?? requested) &&
						operations.includes("video-extension"),
				)
			: undefined;
	return {
		// A local frame's preparation mode (G8c). An unreadable setting leaves it unknown; preparation
		// and Review refuse on the server.
		cleaning: await locals.studio.cleaning.read().catch(() => null),
		localWavQualified,
		operationNames,
		referenceHints,
		frameHints: {
			poyoFrameHint,
			imageFrameHints,
			miniLimit: `Choose a ${localImageLimit}. Its staged copy must fit ToAPIs’ 30 MB upload limit and 2:5 to 5:2 aspect range.`,
			miniNote:
				"ToAPIs does not say whether the selected ratio or the starting frame sets the clip's shape.",
		},
		localMp4Qualified,
		localMp4AudioQualified: localMp4Qualified && localMp4AudioQualified,
		localMiniMp4Qualified: miniMp4,
		localFlashMp4Qualified: flashMp4,
		mp4Hints: {
			source: localMp4Qualified
				? `Attaching a file clears the link. Choose H.264 video ${localMp4AudioQualified ? "with optional AAC-LC audio" : "without audio"}, 4–15 seconds at 24–60 fps. ${mp4Limits}`
				: "",
			flash: flashMp4
				? `Source clip · Choose an H.264 MP4 without audio, 4–15 seconds at 24–60 fps. Generate audio applies to the edited video. ${mp4Limits}`
				: "",
			mini: miniMp4
				? `Add 1 to 3 H.264 MP4 files with optional AAC-LC audio, 2–15 seconds each at 24–60 fps. Repeats count toward the 15-second total. ${mp4Limits}`
				: "",
		},
		flashEditAvailable,
		sourceEditCopy: {
			regularHint: sourceClipHint,
			flashHint: flashSourceHint,
			regularAcceptance: editAcceptance,
		},
		routes,
		initialModel: initialReleased?.key ?? seedanceOperation.key,
		initialDerived,
		initialReviewOnly,
		...(prefill && { prefill, disconnected }),
		queueVideoModels: videoChoices,
		// Serve each compact composer projection with the authenticated Video page.
		poyoVideoComposer,
		toapisVideoComposer,
		poyoSeedance,
		extensionHolds,
		firstFrameGuidance,
		reviewOnlyVideoRows: reviewRows,
	};
};
