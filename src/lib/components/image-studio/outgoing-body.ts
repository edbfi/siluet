// Review's outgoing request preview once its files are staged: each hosted slot names its upload
// instead of "[local image]". It runs on the body createImageReview has already redacted.
import { labelInSentence, type SlotSources } from "#lib/shared/image-studio/references.ts";

type Urls = readonly string[] | undefined;
type Fields = { image_urls?: Urls; reference_image_urls?: Urls } & Record<string, unknown>;
type Body = ({ input: Fields } | ({ input?: never } & Fields)) & Record<string, unknown>;

/**
 * The preview body with each hosted position (1-based, across `image_urls` then
 * `reference_image_urls`) naming its hosted upload: by role with `sources` ("[hosted upload URL
 * for the source image]"), as "[hosted upload URL]" for a single file without them, or by position.
 * Before staging (`hosted` null) the body is returned as it is.
 */
export function hostedPreview<T extends Body>(
	body: T | undefined,
	hosted: ReadonlySet<number> | null,
	sources?: SlotSources,
): T | undefined {
	if (!body || !hosted) return body;
	const fields: Fields = body.input ?? body;
	const own = fields.image_urls?.length ?? 0;
	const name = (position: number) =>
		sources
			? `[hosted upload URL for ${labelInSentence(position, sources)}]`
			: hosted.size === 1
				? "[hosted upload URL]"
				: `[hosted upload URL for reference ${position}]`;
	const swap = (urls: Urls, offset: number) =>
		urls?.map((redacted, index) =>
			hosted.has(offset + index + 1) ? name(offset + index + 1) : redacted,
		);
	const replaced: Fields = {
		...fields,
		...(fields.image_urls && { image_urls: swap(fields.image_urls, 0) }),
		...(fields.reference_image_urls && {
			reference_image_urls: swap(fields.reference_image_urls, own),
		}),
	};
	return (body.input ? { ...body, input: replaced } : { ...body, ...replaced }) as T;
}
