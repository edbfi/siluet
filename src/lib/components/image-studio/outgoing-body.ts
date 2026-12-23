// Review's outgoing request preview once its files are staged: each hosted slot names its upload
// instead of "[local image]". It runs on the body createImageReview has already redacted.
import { labelInSentence, type SlotSources } from "#lib/shared/image-studio/references.ts";

import { type ImageFields as Fields, mapPreviewMedia } from "#lib/shared/image-studio/review.ts";

type Body = ({ input: Fields } | ({ input?: never } & Fields)) & Record<string, unknown>;

/**
 * Name each hosted upload by role when known, by position for multiple uploads, or as
 * "[hosted upload URL]" for a single upload. Keep masks hidden even before staging.
 * Hosted positions start at 1. A mask takes the slot after source images and before guides.
 */
export function hostedPreview<T extends Body>(
	body: T | undefined,
	hosted: ReadonlySet<number> | null,
	sources?: SlotSources,
	continues?: string,
) {
	if (!body) return body;
	const preview = hostedSlots(body, hosted, sources);
	if (!continues) return preview;
	// Only the server can substitute a provider task ID into the actual request.
	const { metadata, ...request } = preview;
	return { ...request, previous_task_id: `[job ${continues}]`, metadata };
}

function hostedSlots<T extends Body>(
	body: T,
	hosted: ReadonlySet<number> | null,
	sources?: SlotSources,
): T {
	const fields: Fields = body.input ?? body;
	if (!hosted && fields.mask_url === undefined) return body;
	const name = (position: number) =>
		sources
			? `[hosted upload URL for ${labelInSentence(position, sources)}]`
			: hosted?.size === 1
				? "[hosted upload URL]"
				: `[hosted upload URL for reference ${position}]`;
	const replaced = {
		...fields,
		...mapPreviewMedia(fields, (position, value) =>
			hosted?.has(position) ? name(position) : value,
		),
	};
	return (body.input ? { ...body, input: replaced } : { ...body, ...replaced }) as T;
}
