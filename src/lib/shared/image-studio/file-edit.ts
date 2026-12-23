import { fileDispatchLimit } from "../activity/activity";
import type { ImageTransform, MediaDescriptor } from "../media-staging/descriptor";
import { providerNames } from "../providers/connections";
import { utcTime } from "../providers/inventory";
import { toapisOrigin } from "../providers/toapis-origin";
import { capitalised } from "../text";
import { editDisclosure } from "./edit-disclosure";
import {
	type FrameSources,
	labelInSentence,
	labelList,
	localReferenceCap,
	maxReferenceSlots,
	parseReferenceUrl,
	type SlotSources,
	sentNoun,
	takesArticle,
	uploadLimitMessageFor,
} from "./references";
import type { SeedreamProvider } from "./seedream-options";

export type StageDescriptor = MediaDescriptor;

export const filePlaceholder = "https://upload-placeholder.example.org/reference";
const placeholderHost = new URL(filePlaceholder).hostname;
export const isFilePlaceholderHost = (hostname: string | undefined) =>
	hostname?.replace(/\.$/, "") === placeholderHost;

/** Dispatch must preserve the exact URL accepted at Review. */
export function isPublicReferenceUrl(url: string) {
	const parsed = parseReferenceUrl(url);
	return parsed !== null && parsed.url === url && !isFilePlaceholderHost(parsed.hostname);
}

/** The placeholder a file slot's URL takes until its upload returns a hosted URL. */
export const slotPlaceholder = (position: number) => `${filePlaceholder}#${position}`;
export const fileUploadRoutes = Object.freeze({
	poyo: "https://api.poyo.ai/api/common/upload/stream",
	toapis: `${toapisOrigin}/v1/uploads/images`,
});
export const fileByteLimit = { poyo: 10_000_000, toapis: 30_000_000 };
export const imageFileExtension = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"image/gif": "gif",
} as const;
export const neutralFilename = (mime: StageDescriptor["mime"]) =>
	`reference.${imageFileExtension[mime]}`;

const megabytes = (size: number) => `${(size / 1_000_000).toFixed(1)} MB`;

/** Only a recognized refusal can confirm that this request sent nothing. */
export function fileUnavailableMessage(
	/** `refused` is the server's own sentence about a claim that never became a job. */
	answer: { error?: unknown; refused?: string } | null | undefined,
	action: "Queue" | "Retry" | "Review",
): string | null {
	switch (answer?.error) {
		case "dispatch-full":
			return `All ${fileDispatchLimit} dispatch places are in use. Nothing sent. ${action === "Retry" ? "Retry" : `Try ${action} again`} when a place opens.`;
		case "busy":
			return `Upload busy · nothing sent. ${action === "Queue" ? "Queue this Review again" : action === "Review" ? "Review again" : "Retry"} when another upload finishes.`;
		case "unavailable":
			return `${action} is unavailable. Nothing was sent. Check the provider connection and try again.`;
		case "closing":
			return action === "Retry"
				? "Siluet is shutting down · this Retry sent nothing. Check Jobs after it restarts, or Retry then."
				: "Siluet is shutting down · nothing sent. Review again after it restarts.";
		default:
			return answer?.refused ?? null;
	}
}

/** A refused claim keeps its Review and consent. Round up so retrying at this time is safe. */
export function cooldownMessage(until: unknown, again: string) {
	const at = typeof until === "number" ? Math.ceil(until / 1000) * 1000 : Number.NaN;
	const when = Number.isFinite(new Date(at).getTime()) ? `after ${utcTime(at)}` : "shortly";
	return `The provider is cooling down. Nothing was sent. ${again} ${when}.`;
}

/**
 * Explain a 413 from file Review or Queue: the provider that refused, its limit, the
 * refused slot's position and its file's size. Only a Poyo.ai refusal of a Seedream edit can be
 * solved by choosing ToAPIs; a derived Poyo.ai row has no other provider.
 */
export function fileLimitMessage(
	answer: unknown,
	fileWord: string,
	alternatives = true,
	sources?: SlotSources,
) {
	const { provider, size, limit, position } = (answer ?? {}) as Record<string, unknown>;
	if (
		(provider !== "poyo" && provider !== "toapis") ||
		typeof size !== "number" ||
		typeof limit !== "number"
	)
		return "The file is too large for this provider.";
	const advice =
		provider === "poyo" && alternatives
			? "Choose ToAPIs or export a smaller image."
			: "Export a smaller image.";
	const refused = Number.isSafeInteger(position)
		? `the ${fileWord} in ${labelInSentence(position as number, sources)}`
		: `this ${fileWord}`;
	return `${providerNames[provider]} accepts files up to ${megabytes(limit)}; ${refused} is ${megabytes(size)}. ${advice}`;
}

/** The positions a duplicate answer names, or none when it names none it can be trusted on. */
export const answerPositions = (answer: unknown) => {
	const positions = (answer as { positions?: unknown } | null)?.positions;
	return Array.isArray(positions) && positions.every((p) => Number.isSafeInteger(p) && p >= 1)
		? (positions as number[])
		: [];
};

/** Review's sentence for slots that repeat one file or URL, named by role with `sources`. */
export function duplicateMessage(positions: readonly number[], sources?: SlotSources) {
	return positions.length
		? `${capitalised(labelList(positions, sources))} are the same. Remove the repeat before queuing.`
		: "Two references are the same. Remove the repeat before queuing.";
}

/**
 * Review's sentence for a file Review or Queue answer it can name: a 413 size limit, a 400
 * duplicate, or a 400 `uploads` with more local files than one request uploads (S:59). Anything
 * else, a malformed count included, is null, and the caller keeps its own path.
 */
export function fileAnswerMessage(
	status: number,
	answer: unknown,
	{
		fileWord,
		alternatives = true,
		sources,
	}: { fileWord: string; alternatives?: boolean; sources?: SlotSources },
): string | null {
	if (status === 413) return fileLimitMessage(answer, fileWord, alternatives, sources);
	if (status !== 400 || !answer || typeof answer !== "object") return null;
	const { error, files, provider, limit } = answer as Record<string, unknown>;
	if (error === "duplicate") return duplicateMessage(answerPositions(answer), sources);
	if (
		error !== "uploads" ||
		(provider !== "poyo" && provider !== "toapis") ||
		typeof files !== "number" ||
		!Number.isSafeInteger(files) ||
		typeof limit !== "number" ||
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > maxReferenceSlots ||
		(provider === "poyo" && limit !== localReferenceCap) ||
		files <= limit
	)
		return null;
	return uploadLimitMessageFor(provider, files - limit, limit);
}

/** Shown only with an original whose file declares a rotation (D10). */
export const originalRotationNote =
	"Providers do not document camera orientation; the result may come back rotated.";

/** The opening words of the disclosure line for a file sent unchanged. */
export const notCleanedLead = "Not cleaned.";

/** One staged file slot as Review discloses it: its 1-based reference position and preparation. */
export type DisclosedFile = {
	position: number;
	transform: ImageTransform;
	rotated: boolean;
	mime?: StageDescriptor["mime"];
};

/**
 * Slots inside a sentence: "the source image" or "the starting frame" by role, else "reference 1"
 * or "references 1 and 3".
 */
const listed = (positions: readonly number[], sources?: SlotSources | FrameSources) => {
	const text = labelList(positions, sources);
	return takesArticle(text) ? `the ${text}` : text;
};

/** How a video's local frames relate: one file in both slots, and copies never read (G8c). */
export type VideoFiles = {
	readonly media: "video";
	/** Both frames are one file, uploaded once. */
	readonly shared?: boolean;
	/** A second staged copy has the same digest and is released without being read. */
	readonly unread?: boolean;
};

/**
 * The signed retry statement of SPEC-upload-activity §5 ("What a retry means"): uploads are
 * repeated up to 5 times when that is safe, a repeat can leave a copy for the provider's
 * retention, and the model request is sent once.
 */
export function retryStatement(provider: SeedreamProvider, model: string) {
	const name = providerNames[provider];
	const kept = provider === "poyo" ? "72 hours" : "30 days by default";
	const cost =
		provider === "toapis"
			? " Each retry is another upload, and ToAPIs upload cost is unknown."
			: "";
	return `If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times. A repeated upload can leave an extra copy on ${name}, kept for up to ${kept}. The ${model} request is sent once.${cost}`;
}

/**
 * Review binds local preparation, upload order and any separate upload pricing.
 * Named roles identify each file, and a shared video frame counts as one upload.
 */
export function fileDisclosure(
	provider: SeedreamProvider,
	files: readonly DisclosedFile[],
	price: "estimate" | "unknown" = "estimate",
	sources?: SlotSources | FrameSources,
	video?: VideoFiles,
	/** The model's display name, for the retry statement. */
	model?: string,
	batch = false,
) {
	const name = providerNames[provider];
	const one = files.length === 1;
	const what = sentNoun(sources, !!video);
	const gif = one && files[0].mime === "image/gif";
	const original = files.filter((file) => file.transform === "original");
	const reencoded = files.filter((file) => file.transform === "reencoded-rotation");
	const rotated = original.filter((file) => file.rotated).map((file) => file.position);
	const positions = (selected: readonly DisclosedFile[]) => selected.map((file) => file.position);
	const order = video ? ", starting frame first" : " in reference order";
	const upload = one ? "uploads the file" : `uploads ${files.length} files one at a time${order}`;
	const submission = provider === "poyo" ? `potentially billable ${what}` : what;
	const uploads = `Queue first ${upload}, then submits one ${submission} using the hosted ${one ? "URL" : "URLs"}.`;
	return [
		...(video ? [] : editDisclosure(provider)),
		batch
			? `Queue reuses the hosted copies shown in this batch and uploads only the new or replacement files you approve. It then submits one ${submission}.`
			: uploads,
		...(video?.shared
			? [
					batch
						? "The starting and ending frames use one hosted copy."
						: "The starting and ending frames are the same file; Siluet uploads it once.",
				]
			: []),
		retryStatement(provider, model ?? `${what}`),
		...(provider === "poyo" && !one
			? [
					"Poyo.ai allows ten uploads per account per 60-second window, shared by every key and signed-in session. Other activity can exhaust that window. If Poyo.ai throttles an upload, Siluet waits and tries again, and stops before the model request if the upload still fails.",
				]
			: []),
		...(gif
			? [
					original.length
						? `${notCleanedLead} Siluet sends the attached GIF to ${name} unchanged, including any comments and all palette entries.`
						: "Siluet removes GIF comments without re-encoding. Palette entries, including unused colors, stay in the cleaned copy.",
				]
			: [
					...(original.length
						? [
								`${notCleanedLead} Metadata removal is off in Settings, so Siluet sends ${one ? "this file" : listed(positions(original), sources)} to ${name} unchanged, including any location, camera, authorship or AI-source metadata.`,
							]
						: []),
					...(original.length < files.length
						? [
								`Siluet sends only ${one ? "a cleaned private copy" : "cleaned private copies"}. Cleaning removed recognized EXIF, XMP, IPTC, authorship and AI-source tags and embedded Content Credentials${reencoded.length ? `, and re-encoded the JPEG${one ? "" : ` of ${listed(positions(reencoded), sources)}`} once at quality 95 to apply its rotation` : ""}. An embedded ICC profile stays; its creator, copyright, date, device names, descriptions and private fields can survive, as can visible watermarks.`,
							]
						: []),
				]),
		...(rotated.length
			? [
					one
						? originalRotationNote
						: `${originalRotationNote} This applies to ${listed(rotated, sources)}.`,
				]
			: []),
		batch
			? "Idle staged files expire after 15 minutes. Queue does not extend that time. A transfer keeps its copy until it finishes."
			: video?.unread
				? "Idle staged bytes expire after 15 minutes. Siluet uploads one of the identical copies and releases every copy when the uploads end."
				: one
					? "Idle staged bytes expire after 15 minutes, and Siluet releases its copy after the transfer."
					: "Idle staged bytes expire after 15 minutes, and Siluet releases each copy once it is read for upload.",
		...(provider === "toapis"
			? [
					batch
						? `${price === "unknown" ? `The ${what} price is unknown.` : `The ${what} estimate excludes uploads.`} The cost and settlement time of any new uploads are unknown. Reuse starts no new upload.`
						: price === "unknown"
							? `The ${what} and upload prices are unknown. Upload settlement time is unknown.`
							: `The ${what} estimate excludes the ${one ? "upload" : "uploads"}. Upload price and settlement time are unknown.`,
				]
			: []),
		batch
			? "Replacing an unusable copy needs a fresh Review and consent."
			: `To start over, prepare the ${one ? "file" : "files"} and review a new request. ${provider === "toapis" ? `The new request can incur upload and ${what} charges.` : `The new ${what} can incur a charge.`}`,
	];
}
