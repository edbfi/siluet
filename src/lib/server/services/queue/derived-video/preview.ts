import { isExtMedia, isExtMixed } from "#lib/shared/media-catalog/seedance-ext.ts";
import { extMixedLabels, soundLabel } from "#lib/shared/video-studio/ext-mixed.ts";
import { parseReferenceUrl } from "../../../../shared/image-studio/references";
import { redactPrompt } from "../../../../shared/image-studio/review";
import { isFlashFrame } from "../../../../shared/media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../../../../shared/media-catalog/gemini-omni";
import { isH3Frame } from "../../../../shared/media-catalog/h3-frames";
import { isHailuoFrame } from "../../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame } from "../../../../shared/media-catalog/happyhorse";
import {
	isKlingNegativePrompt,
	isLegacyKlingFrame,
} from "../../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../../shared/media-catalog/magi";
import {
	isSeedance2Frame,
	isSeedance2Text,
} from "../../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame, isGrokMedia } from "../../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniFrame,
	isKlingOmniMedia,
} from "../../../../shared/media-catalog/toapis-kling-omni";
import {
	isKling4Media,
	isKling4Reference,
	isKlingFlashFrame,
} from "../../../../shared/media-catalog/toapis-kling4";
import { isWan26Frame, isWan26Generation } from "../../../../shared/media-catalog/toapis-wan26";
import type { VideoQueueRow } from "../../../../shared/media-catalog/video-queue";
import { isViduFrame } from "../../../../shared/media-catalog/vidu-frames";
import { klingReferences, viewLabel } from "../../../../shared/video-studio/kling-references";
import { subjectLinks } from "../../../../shared/video-studio/kling-subjects";
import { clipLabel, omniClips } from "../../../../shared/video-studio/omni-clips";
import { poyoFrameLabels, poyoFrameLabelsFor } from "../../../../shared/video-studio/poyo-frames";
import {
	hiddenReference,
	poyoReferenceLabelsFor,
} from "../../../../shared/video-studio/poyo-references";
import type { PoyoVideoBody } from "../../../../shared/video-studio/poyo-video";
import {
	hiddenSeedanceReference,
	seedanceReferenceKind,
	seedanceReferenceLabelsFor,
} from "../../../../shared/video-studio/seedance-references";
import type { ResolvedVideo } from "./rows";

/**
 * The outgoing body as Review shows it: any link in the prompt redacted, every value at a frame
 * slot's wire replaced by its role, read from the row's slot metadata (G8), and every value at a
 * reference row's wire replaced by its position (G8b), so no frame or reference URL returns.
 */
export function redacted(
	body: PoyoVideoBody,
	row?: Pick<VideoQueueRow, "frames" | "references"> & Partial<Pick<VideoQueueRow, "key">>,
): PoyoVideoBody {
	// A blank optional prompt was left out, and stays out (G8).
	const input: Record<string, unknown> = {
		...body.input,
		...(body.input.prompt !== undefined && { prompt: redactPrompt(String(body.input.prompt)) }),
		...(typeof body.input.negative_prompt === "string" && {
			negative_prompt: redactPrompt(body.input.negative_prompt),
		}),
	};
	for (const slot of row?.frames ?? []) {
		const hidden = `[${poyoFrameLabels[slot.role]} URL hidden]`;
		if (slot.index === undefined) input[slot.wire] = hidden;
		else if (Array.isArray(input[slot.wire]))
			input[slot.wire] = (input[slot.wire] as unknown[]).map((value, index) =>
				index === slot.index ? hidden : value,
			);
	}
	if ("last_frame_url" in input) input.last_frame_url = "[Ending frame URL hidden]";
	if (Array.isArray(input.reference_audio_urls))
		input.reference_audio_urls = ["[Reference audio 1 URL hidden]"];
	if (Array.isArray(input.reference_video_urls))
		input.reference_video_urls =
			row?.key && omniClips(row.key)
				? input.reference_video_urls.map((_, i) => `[${clipLabel(i + 1)} URL hidden]`)
				: ["[Reference video URL hidden]"];
	if (
		body.model === "kling-4.0" &&
		row?.references?.wire === "reference_image_urls" &&
		Array.isArray(input.image_urls)
	)
		input.image_urls = ["[Starting frame URL hidden]"];
	if (Array.isArray(input.kling_elements))
		input.kling_elements = input.kling_elements.map(
			({ name, description, element_input_urls, element_input_video_urls }, i) => ({
				...(name && { name }),
				...(description && { description: "[Description hidden]" }),
				...(element_input_urls && {
					element_input_urls: element_input_urls.map(
						(_: unknown, j: number) =>
							`[${name ? `@${name} · view ${j + 1}` : viewLabel(i, j)} URL hidden]`,
					),
				}),
				...(element_input_video_urls && {
					element_input_video_urls: [`[@${name} · video URL hidden]`],
				}),
			}),
		);
	const wire = row?.references?.wire;
	if (wire && Array.isArray(input[wire]))
		input[wire] = (input[wire] as unknown[]).map((_, index) => hiddenReference(index + 1));
	return { ...body, input: input as PoyoVideoBody["input"] };
}

export function videoPreview(resolved: ResolvedVideo, hasReferenceVideo: boolean) {
	const { row, body, frames, references, provider } = resolved;
	const referenceKind = seedanceReferenceKind(row.key);
	const audioCount =
		provider === "toapis" && referenceKind === "image-audio"
			? (body.audio_with_roles?.length ?? 1)
			: 1;
	const audio =
		provider === "poyo"
			? body.input.reference_audio_urls
			: !referenceKind
				? body.audio_with_roles?.map(({ url }) => url)
				: undefined;
	const wanAudio = provider === "toapis" && isWan26Generation(row.key) && body.metadata?.audio_url;
	const kling = provider === "poyo" && klingReferences(row.key);
	const mixed = provider === "toapis" && isExtMixed(row.key);
	const mixedLinks = mixed ? [...references, ...resolved.clips, ...resolved.sounds] : [];
	const frameLabels = poyoFrameLabelsFor(
		kling && frames.length ? [{ role: "start" }] : (row.frames ?? []),
		frames,
	);
	const views = kling
		? resolved.subjects?.flatMap((group, i) =>
				group.map((url, j) => `${viewLabel(i, j)} · ${parseReferenceUrl(url)?.hostname}`),
			)
		: undefined;
	return {
		preview:
			provider === "poyo"
				? redacted(body, row)
				: {
						...body,
						...(body.prompt !== undefined && {
							prompt:
								body.tools ||
								isExtMedia(row.key) ||
								isGrokMedia(row.key) ||
								isSeedance2Text(row.key) ||
								isSeedance2Frame(row.key) ||
								isFlashFrame(row.key) ||
								isH3Frame(row.key) ||
								isWan26Generation(row.key) ||
								isKlingNegativePrompt(row.key) ||
								isKlingOmniMedia(row.key) ||
								isKling4Media(row.key) ||
								isLegacyKlingFrame(row.key) ||
								isGeminiOmniFrame(row.key) ||
								isHappyHorseFrame(row.key) ||
								isHailuoFrame(row.key) ||
								isViduFrame(row.key)
									? "[Prompt hidden]"
									: redactPrompt(body.prompt),
						}),
						...("image" in body && { image: frameLabels[0] }),
						...("last_frame" in body && { last_frame: frameLabels[1] }),
						...(body.metadata && {
							metadata: {
								...body.metadata,
								...(body.metadata.audio_url !== undefined && {
									audio_url: "[Reference audio URL hidden]",
								}),
								...(body.metadata.template !== undefined && {
									template: "[Effect template hidden]",
								}),
								...(body.metadata.image_list && {
									image_list: body.metadata.image_list.map((image, i) =>
										"type" in image
											? { type: image.type, image_url: frameLabels[i] }
											: { image_url: hiddenReference(i + 1) },
									),
								}),
								...(body.metadata.last_frame_image !== undefined && {
									last_frame_image: frameLabels[1],
								}),
								...(body.metadata.negative_prompt !== undefined && {
									negative_prompt:
										isWan26Generation(row.key) ||
										isKlingNegativePrompt(row.key) ||
										isKlingOmniMedia(row.key)
											? "[Negative prompt hidden]"
											: redactPrompt(body.metadata.negative_prompt),
								}),
							},
						}),
						...(body.reference_images && {
							reference_images: body.reference_images.map((_, i) => hiddenReference(i + 1)),
						}),
						...("image_urls" in body &&
							body.image_urls && {
								image_urls: body.image_urls.map((_, i) =>
									isKling4Reference(row.key)
										? hiddenReference(i + 1)
										: isMagiKey(row.key)
											? "[Starting frame URL hidden]"
											: frameLabels[i],
								),
							}),
						...("last_frame_url" in body && { last_frame_url: "[Ending frame URL hidden]" }),
						...(body.image_with_roles && {
							image_with_roles: body.image_with_roles.map(({ role }, i) => ({
								role,
								url:
									referenceKind === "image" || referenceKind === "image-audio"
										? hiddenSeedanceReference(referenceKind, i + 1, references.length, audioCount)
										: frameLabels[i],
							})),
						}),
						...(body.audio_with_roles && {
							audio_with_roles: body.audio_with_roles.map(({ role }, i) => ({
								role,
								url: referenceKind
									? hiddenSeedanceReference(
											"image-audio",
											references.length - audioCount + i + 1,
											references.length,
											audioCount,
										)
									: `[${soundLabel(i + 1)} URL hidden]`,
							})),
						}),
						...(body.video_with_roles && {
							video_with_roles: body.video_with_roles.map(({ role }, i) => ({
								role,
								url: mixed
									? `[${clipLabel(i + 1)} URL hidden]`
									: hiddenSeedanceReference("video", i + 1, references.length),
							})),
						}),
						// An uncorrelated row (G11a decision 2) sends no business ID.
						...(row.recovery !== "uncorrelated" && {
							client_business_id: "[Siluet assigns a correlation ID at Queue]",
						}),
					},
		frames: frameLabels,
		...(isFlashFrame(row.key) ||
		isSeedance2Frame(row.key) ||
		isKlingOmniFrame(row.key) ||
		isKlingFlashFrame(row.key) ||
		isGrokFrame(row.key) ||
		isWan26Frame(row.key) ||
		isHailuoFrame(row.key) ||
		isHappyHorseFrame(row.key)
			? { frameSummary: "Clip count unknown, zero submission retries" }
			: {}),
		...(wanAudio && {
			references: [`Reference audio · ${parseReferenceUrl(wanAudio)?.hostname}`],
		}),
		...(provider === "poyo" &&
			resolved.namedSubjects && {
				references: resolved.namedSubjects.flatMap((subject) =>
					subjectLinks(subject).map(
						(url, i) =>
							`@${subject.name} · ${subject.views ? `view ${i + 1}` : "video"} · ${parseReferenceUrl(url)?.hostname}`,
					),
				),
			}),
		...(row.references && {
			references: hasReferenceVideo
				? [`Reference video · ${parseReferenceUrl(references[0])?.hostname}`]
				: mixed
					? extMixedLabels({
							image: references.length,
							video: resolved.clips.length,
							audio: resolved.sounds.length,
						}).map((label, i) => `${label} · ${parseReferenceUrl(mixedLinks[i])?.hostname}`)
					: referenceKind
						? seedanceReferenceLabelsFor(referenceKind, references, audioCount)
						: [
								...poyoReferenceLabelsFor(references),
								...(views ?? []),
								...(provider === "poyo" && resolved.clips
									? resolved.clips.map(
											(url, i) => `${clipLabel(i + 1)} · ${parseReferenceUrl(url)?.hostname}`,
										)
									: []),
								...(Array.isArray(audio)
									? [`Reference audio 1 · ${parseReferenceUrl(audio[0])?.hostname}`]
									: []),
							],
		}),
	};
}
