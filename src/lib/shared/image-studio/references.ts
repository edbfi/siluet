import { isMuseImage2Edit, museImage2Max } from "../media-catalog/muse";
import {
	localGifLimitRefusal,
	localImageLimit,
	localImageLimitRefusal,
	maxLocalGifBytes,
	maxLocalImageBytes,
} from "../media-staging/limits";
import { capitalised } from "../text";
import { hasCompleteGifStream } from "./gif";
import { isPublicIpv6 } from "./ipv6";
import type { SeedreamProvider } from "./seedream-options";

export type LocalReference = { kind: "file"; file: File };
export type RemoteReference = { kind: "url"; url: string; hostname: string };
export type SeedreamReference = LocalReference | RemoteReference;

/**
 * Siluet's reference cap: the most references one edit sends, where no larger documented maximum
 * is qualified (D5, G6b). Seedream 5.5 takes at most this many; a derived row takes its documented
 * maximum and its provider’s local limit.
 */
export const referenceCap = 10;
/**
 * The most local files one Poyo.ai request uploads: one full window of Poyo.ai's 10 uploads per
 * 60 seconds, which Siluet reads as a rolling window (spec, "More than 10 Poyo.ai references").
 */
export const localReferenceCap = 10;
/** Default ceiling for ordinary reference and guide positions across roles (G6b). */
export const maxReferenceSlots = 16;
/** The Muse Image 2 edit alone qualifies 20 ordinary URLs or files. */
export const referenceSlotLimit = (key: unknown) =>
	isMuseImage2Edit(key) ? museImage2Max : maxReferenceSlots;
/** D3 storage capacity for Kling edits and series with grouped views (3 + 7 × 4). */
export const maxInputPositions = 31;

/** Review's sentence for a request with more than `localReferenceCap` local files (S:59). */
export const uploadLimitMessage = (replace: number) =>
	`Poyo.ai takes at most ${localReferenceCap} uploaded files in one request. Replace ${replace} of them with public image links.`;

/** Provider-keyed local upload cap for a derived row. */
export function localReferenceLimit(provider: "poyo" | "toapis", documented?: number) {
	return provider === "toapis" ? (documented ?? maxReferenceSlots) : localReferenceCap;
}

export function uploadLimitMessageFor(provider: "poyo" | "toapis", replace: number, limit: number) {
	return provider === "toapis"
		? `ToAPIs allows at most ${limit} local reference images for this model. Replace ${replace} with public image links.`
		: uploadLimitMessage(replace);
}

/** Ideogram positions run across the source images, a localized edit's mask, then the guides. */
type GuidedSources = { readonly references: number; readonly guides: number };
export type MaskSources = { readonly references: 1; readonly masks: 1; readonly guides: number };
export const maskSources = (guides: number): MaskSources => ({ references: 1, masks: 1, guides });

export function isLocalizedKey(key: {
	provider?: unknown;
	model?: unknown;
	route?: unknown;
	operation?: unknown;
}) {
	return (
		key.provider === "poyo" &&
		key.model === "ideogram-v4.6-edit" &&
		key.route === "POST /api/generate/submit" &&
		key.operation === "localized-mask-image-edit"
	);
}

export type ElementSources = {
	readonly references: number;
	readonly elementViews: readonly number[];
	/** O1 and O3 document no tag for an ordinary image. */
	readonly named?: boolean;
};
export type SlotSources = GuidedSources | MaskSources | ElementSources;

/** The last slots are grouped views. The remaining prefix is the ordinary image list. */
export function elementSources(
	total: number,
	views: unknown,
	minViews = 2,
	minImages = 1,
): ElementSources | undefined {
	if (
		!Number.isSafeInteger(total) ||
		total > maxInputPositions ||
		!Array.isArray(views) ||
		!views.length ||
		views.length > 7
	)
		return;
	let references = total;
	for (const n of views) {
		if (!Number.isInteger(n) || n < minViews || n > 4) return;
		references -= n;
	}
	// A minimum of none means elements alone.
	const enough = minImages ? references >= minImages : !references;
	if (enough && references + views.length <= 10)
		return { references, elementViews: views, ...(minViews < 2 && { named: true }) };
}

/** The same two limits as `elementLimits`, read from a composer row. */
export const rowElementLimits = (references?: {
	elements?: true | "named";
	min: number;
}): [views: number, images: number] =>
	references?.elements === "named" ? [1, references.min] : [2, 1];

/** What a file request makes or changes, as Review and Jobs name it. Elements alone make a new image, a generation. */
export type SentNoun = "video" | "edit" | "generation";
export const sentNoun = (sources: unknown, video = false): SentNoun =>
	video
		? "video"
		: sources &&
				typeof sources === "object" &&
				"elementViews" in sources &&
				"references" in sources &&
				sources.references === 0
			? "generation"
			: "edit";

export function elementLabel(position: number, value: unknown) {
	if (
		!value ||
		typeof value !== "object" ||
		!("elementViews" in value) ||
		!("references" in value) ||
		!Array.isArray(value.elementViews) ||
		!Number.isInteger(position) ||
		position < 1
	)
		return;
	let index = position - Number(value.references);
	if (index <= 0)
		return `${(value as ElementSources).named ? "reference image " : "@Image"}${position}`;
	for (const [i, n] of value.elementViews.entries()) {
		if (index <= n)
			return `@Element${i + 1} ${index === 1 ? "frontal view" : `angle ${index - 1}`}`;
		index -= n;
	}
}

/** A frame request's slots by role (G8c): position k is `frames[k - 1]`. */
export type FrameSources = { readonly frames: readonly ("start" | "end")[] };
const frameNames = { start: "starting frame", end: "ending frame" } as const;

/** A well-formed `FrameSources`' roles, or undefined for anything else. Never throws. */
function validFrames(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const frames = (value as { frames?: unknown }).frames;
	return Array.isArray(frames) &&
		frames.length >= 1 &&
		frames.length <= 2 &&
		frames.every((role) => role === "start" || role === "end")
		? (frames as FrameSources["frames"])
		: undefined;
}

/** The most guides a second-role input documents (Ideogram: "Up to four reference images"). */
export const maxGuides = 4;

const count = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Read the counts for a guided edit, including a localized edit's mandatory mask. */
export function validSources(value: unknown): GuidedSources | MaskSources | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const { references, guides } = value as Record<string, unknown>;
	if (!count(references) || !count(guides)) return undefined;
	if ("masks" in value)
		return references === 1 && value.masks === 1 && guides <= 3 && Object.keys(value).length === 3
			? maskSources(guides)
			: undefined;
	if (references < 1 || guides > maxGuides) return undefined;
	return { references, guides };
}

/**
 * One slot's lowercase name by role. Fall back to the position for missing or malformed
 * roles, or a position beyond the recorded layout.
 */
export function slotLabel(position: number, sources?: unknown, unsourced = "reference") {
	const label = elementLabel(position, sources);
	if (label) return label;
	const frames = validFrames(sources);
	if (frames && Number.isSafeInteger(position) && position >= 1 && position <= frames.length)
		return frameNames[frames[position - 1]];
	const roles = validSources(sources);
	if (!roles || !Number.isSafeInteger(position) || position < 1) return `${unsourced} ${position}`;
	if (position <= roles.references)
		return roles.references === 1 ? "source image" : `source image ${position}`;
	if ("masks" in roles) {
		if (position === 2) return "mask";
		return position <= 2 + roles.guides ? `guide ${position - 2}` : `${unsourced} ${position}`;
	}
	if (position <= roles.references + roles.guides)
		return `reference image ${position - roles.references}`;
	return `${unsourced} ${position}`;
}

const joined = (items: readonly (string | number)[]) =>
	items.length === 1 ? `${items[0]}` : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * Several slots' lowercase names: by role, the source image first, then "reference image k" or
 * "reference images k, l and m"; without `sources`, "reference 1" or "references 1, 2 and 3"
 * (or "reference images 1 and 2" with `unsourced = "reference image"`).
 */
export function labelList(
	positions: readonly number[],
	sources?: unknown,
	unsourced = "reference",
) {
	const roles = validSources(sources);
	const sorted = [...positions].sort((a, b) => a - b);
	if (sorted.length && (elementLabel(sorted[0], sources) || (roles && "masks" in roles)))
		return joined(sorted.map((p) => slotLabel(p, sources, unsourced)));
	const plain = () =>
		sorted.length === 1 ? `${unsourced} ${sorted[0]}` : `${unsourced}s ${joined(sorted)}`;
	// A frame request names each frame by role: "starting frame and ending frame".
	const frames = validFrames(sources);
	if (frames)
		return sorted.every(
			(position) => Number.isSafeInteger(position) && position >= 1 && position <= frames.length,
		)
			? joined(sorted.map((position) => frameNames[frames[position - 1]]))
			: plain();
	if (
		!roles ||
		sorted.some(
			(position) =>
				!Number.isSafeInteger(position) ||
				position < 1 ||
				position > roles.references + roles.guides,
		)
	)
		return plain();
	const own = sorted.filter((position) => position <= roles.references);
	const guides = sorted
		.filter((position) => position > roles.references)
		.map((position) => position - roles.references);
	const parts = [
		...(own.length
			? [
					roles.references === 1
						? "source image"
						: own.length === 1
							? `source image ${own[0]}`
							: `source images ${joined(own)}`,
				]
			: []),
		...(guides.length
			? [
					guides.length === 1
						? `reference image ${guides[0]}`
						: `reference images ${joined(guides)}`,
				]
			: []),
	];
	return parts.join(" and ");
}

/** Whether a slot's name takes "the" inside a sentence. */
export const takesArticle = (label: string) =>
	label === "mask" || label.startsWith("source image") || /^(starting|ending) frame/.test(label);

/** A slot's name inside a sentence: "the source image" or "the ending frame", else as `slotLabel` gives it. */
export const labelInSentence = (position: number, sources?: unknown, unsourced = "reference") => {
	const label = slotLabel(position, sources, unsourced);
	return takesArticle(label) ? `the ${label}` : label;
};

/** The sentence for a repeated slot, by role: "Reference image 2 repeats the source image." */
export const repeatMessage = (
	first: number,
	duplicate: number,
	sources?: unknown,
	unsourced = "reference",
) =>
	`${capitalised(slotLabel(duplicate, sources, unsourced))} repeats ${labelInSentence(first, sources, unsourced)}.`;
export const publicReferenceUrlError =
	"Enter a public HTTP or HTTPS URL without a username or password.";

export const isWebpReferenceFile = ({ type, name }: File) =>
	/^image\/webp$/i.test(type) ||
	((!type || type === "application/octet-stream") && /\.webp$/i.test(name));

export const isGifReference = ({ type, name }: File) =>
	/^image\/gif$/i.test(type) ||
	((!type || type === "application/octet-stream") && /\.gif$/i.test(name));

const isStageable = (file: File, webp: boolean, gif: boolean) => {
	const { type, name } = file;
	const generic = !type || type === "application/octet-stream";
	return (
		/^image\/(jpeg|png)$/i.test(type) ||
		(generic && /\.(jpe?g|png)$/i.test(name)) ||
		(webp && isWebpReferenceFile(file)) ||
		(gif && isGifReference(file))
	);
};

/**
 * The local JPEG and PNG files Siluet stages for an edit, by their 1-based position:
 * cleaned, or checked and sent unchanged when the owner turned cleaning off. A draft with
 * any other file format, or with no file, stages none and stays available offline.
 */
export function stageableReferences(
	references: readonly SeedreamReference[],
	webp = false,
	gif = false,
): { position: number; file: File }[] | null {
	const files = references.flatMap((reference, index) =>
		reference.kind === "file" ? [{ position: index + 1, file: reference.file }] : [],
	);
	return files.length && files.every(({ file }) => isStageable(file, webp, gif)) ? files : null;
}

/**
 * The first repeated slot by global position, over the references and then the guides: the same
 * trimmed URL, or the same attached file, in either role (G6b's one cross-role rule).
 */
export function duplicateReferenceSlots(
	references: readonly SeedreamReference[],
	guides: readonly SeedreamReference[] = [],
): [first: number, duplicate: number] | null {
	const seen = new Map<string, number>();
	const files = new Map<File, number>();
	for (const [index, reference] of [...references, ...guides].entries()) {
		const slot = index + 1;
		if (reference.kind === "file") {
			const first = files.get(reference.file);
			if (first !== undefined) return [first, slot];
			files.set(reference.file, slot);
			continue;
		}
		const url = reference.url.trim();
		const first = seen.get(url);
		if (first !== undefined) return [first, slot];
		seen.set(url, slot);
	}
	return null;
}

const fileTypes = {
	jpeg: { name: "JPEG", mime: "image/jpeg", extensions: [".jpg", ".jpeg"] },
	png: { name: "PNG", mime: "image/png", extensions: [".png"] },
	webp: { name: "WebP", mime: "image/webp", extensions: [".webp"] },
	gif: { name: "GIF", mime: "image/gif", extensions: [".gif"] },
};

const stillFormats = ["jpeg", "png", "webp"] as const;
// Before a provider is connected, only a local copy can be prepared for offline Review.
const localLimits = {
	formats: ["jpeg", "png"],
	maxBytes: maxLocalImageBytes,
	description: localImageLimit,
} as const;
// A JPEG or PNG is always prepared locally first, under the shared source limit.
// `maxBytes` applies to the WebP or GIF a provider accepts as it is.
const referenceLimits = {
	poyo: {
		formats: stillFormats,
		maxBytes: 10_000_000,
		description: `${localImageLimit}, or WebP up to 10 MB`,
	},
	toapis: {
		formats: [...stillFormats, "gif"],
		maxBytes: 30_000_000,
		description: `${localImageLimit}, or WebP or GIF up to 30 MB`,
	},
} as const;

const briaGifLimits = {
	formats: [...stillFormats, "gif"],
	maxBytes: maxLocalGifBytes,
	description: `${localImageLimit}, or still WebP or single-frame GIF up to 10 MB`,
} as const;

const limitsFor = (provider: SeedreamProvider | null, gif = false) =>
	gif ? briaGifLimits : provider ? referenceLimits[provider] : localLimits;

export function referenceFileAccept(provider: SeedreamProvider | null, gif = false): string {
	return limitsFor(provider, gif)
		.formats.flatMap((format) => {
			const { mime, extensions } = fileTypes[format];
			return [mime, ...extensions];
		})
		.join(",");
}

export function referenceFileHelp(provider: SeedreamProvider | null): string {
	return limitsFor(provider).description;
}

function fileFormat(
	provider: SeedreamProvider | null,
	file: Pick<File, "name" | "type">,
	gif: boolean,
) {
	const type = file.type.toLowerCase();
	const name = file.name.toLowerCase();
	return limitsFor(provider, gif).formats.find((format: keyof typeof fileTypes) => {
		const { mime, extensions } = fileTypes[format];
		return type && type !== "application/octet-stream"
			? type === mime
			: extensions.some((extension) => name.endsWith(extension));
	});
}

export function referenceFileError(
	provider: SeedreamProvider | null,
	file: Pick<File, "name" | "size" | "type">,
	gif = false,
): string | null {
	const { maxBytes, description } = limitsFor(provider, gif);
	const format = fileFormat(provider, file, gif);
	if (!format || file.size < 1)
		return `Choose a non-empty image. Supported files are ${description}.`;
	// A JPEG or PNG is prepared locally first. Its cleaned size is checked again later.
	if (format === "jpeg" || format === "png")
		return file.size > maxLocalImageBytes ? localImageLimitRefusal.join(" ") : null;
	if (format === "gif" && gif && file.size > maxBytes) return localGifLimitRefusal.join(" ");
	return file.size > maxBytes
		? `Choose a non-empty image. Supported files are ${description}.`
		: null;
}

export async function checkReferenceFile(
	provider: SeedreamProvider | null,
	file: File,
	gif = false,
): Promise<string | null> {
	const error = referenceFileError(provider, file, gif);
	if (error) return error;

	const format = fileFormat(provider, file, gif);
	let bytes: Uint8Array;
	try {
		const source = format === "gif" && !gif ? file : file.slice(0, 16);
		bytes = new Uint8Array(await source.arrayBuffer());
	} catch {
		return "Could not read this file. Choose it again.";
	}
	if (imageFormat(bytes) !== format) {
		const names = limitsFor(provider, gif).formats.map((name) => fileTypes[name].name);
		return `Choose a valid ${names.slice(0, -1).join(", ")} or ${names.at(-1)} image.`;
	}
	if (format === "gif" && !gif && !hasCompleteGifStream(bytes))
		return "Choose a complete GIF file.";
	return null;
}

function imageFormat(bytes: Uint8Array): keyof typeof fileTypes | undefined {
	const startsWith = (...signature: number[]) =>
		signature.every((byte, index) => bytes[index] === byte);
	const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
	if (startsWith(137, 80, 78, 71, 13, 10, 26, 10) && tag(12) === "IHDR") return "png";
	if (startsWith(0xff, 0xd8, 0xff)) return "jpeg";
	const gifVersion = String.fromCharCode(...bytes.subarray(0, 6));
	if (bytes.length >= 13 && (gifVersion === "GIF87a" || gifVersion === "GIF89a")) return "gif";
	if (tag(0) === "RIFF" && tag(8) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(tag(12))) {
		return "webp";
	}
}

// These TLDs are reserved for local, non-DNS or infrastructure use.
// https://www.iana.org/assignments/special-use-domain-names
// https://www.iana.org/domains/arpa
const nonPublicTlds = new Set([
	"alt",
	"arpa",
	"example",
	"internal",
	"invalid",
	"local",
	"localhost",
	"onion",
	"test",
]);

// The browser can rule out local names and non-public address literals without DNS or requests.
function isPublicHostname(hostname: string): boolean {
	const host = hostname.replace(/\.$/, "");
	if (host.startsWith("[")) return isPublicIpv6(host);
	const ipv4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
	if (ipv4) {
		const [, first, second, third] = ipv4.map(Number);
		return !(
			first === 0 ||
			first === 10 ||
			first === 127 ||
			first >= 224 ||
			(first === 100 && second >= 64 && second <= 127) ||
			(first === 169 && second === 254) ||
			(first === 172 && second >= 16 && second <= 31) ||
			(first === 192 && second === 168) ||
			(first === 192 && second === 88 && third === 99) ||
			(first === 192 && second === 0 && (third === 0 || third === 2)) ||
			(first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100))) ||
			(first === 203 && second === 0 && third === 113)
		);
	}
	const labels = host.split(".");
	return (
		labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
		labels.length > 1 &&
		!nonPublicTlds.has(labels[labels.length - 1])
	);
}

export function parseReferenceUrl(value: string): RemoteReference | null {
	const url = value.trim();
	const authority = /^https?:\/\/([^/?#\\]+)/i.exec(url)?.[1];
	if (!authority || authority.includes("@") || /[\s\\\p{Cc}]/u.test(url)) {
		return null;
	}
	const parsed = URL.parse(url);
	if (!parsed || !isPublicHostname(parsed.hostname)) return null;
	return { kind: "url", url, hostname: parsed.hostname };
}
