import { isKlingSet } from "../gallery/kling-image-set";
import { statedMiB } from "../gallery/limits";
import { canonicalSize } from "../media-catalog/custom-size";
import {
	type ImageCountRule,
	imageCountFor,
	imagesField,
	isWanImage,
} from "../media-catalog/image-counts";
import type { ReadQueueRow } from "../media-catalog/queue-row";

type Row = Pick<ReadQueueRow, "key" | "fields" | "price">;
type Options = Readonly<Record<string, unknown>>;

/** The six presets' pixels, the same in both Ideogram 4.6 guides' "## Size" sections. */
const ideogramPresets: Readonly<Record<string, string>> = {
	"1:1": "512 × 512",
	"1:1 HD": "1024 × 1024",
	"4:3": "1024 × 768",
	"3:4": "768 × 1024",
	"16:9": "1024 × 576",
	"9:16": "576 × 1024",
};

/**
 * `kling-4-0-image.md:58–62` (2026-12-11 re-pin): each tier's example output,
 * "2048×2048 at `1:1`", "5440×3072 at `16:9`" and "8192×8192 at `1:1`". Size defaults to `auto`
 * and resolution to 2K. Any other pair names its ratio and tier.
 * `kling-images.fixture.ts` cites the 2026-12-08 capture at lines 50–54.
 */
const klingExamples: Readonly<Record<string, string>> = {
	"2K 1:1": "2048 × 2048",
	"4K 16:9": "5440 × 3072",
	"8K 1:1": "8192 × 8192",
};
function klingSize(options: Options, references: number, single = false) {
	const size = String(options.size ?? "auto");
	const tier = String(options.resolution ?? "2K");
	const example = klingExamples[`${tier} ${size}`];
	if (example) return `Poyo.ai’s ${tier} example at ${size} is ${example}.`;
	// The pinned OpenAPI size description says auto uses the prompt and reference images.
	if (size === "auto") {
		const inputs = references ? "the prompt and reference images" : "the prompt";
		return `At ${tier}, Poyo.ai chooses the ratio automatically from ${inputs}.`;
	}
	return `${single ? "You selected" : "Each image uses"} ${size} at the ${tier} tier.`;
}

/** Only sizing rules that go beyond a tier, ratio or preset. */
function poyoSize(model: string, options: Options) {
	const size = String(options.size ?? "auto");
	switch (model) {
		// ideogram-v4-6.md:44–55 and ideogram-v4-6-edit.md:66–69 share presets but differ at auto.
		case "ideogram-v4.6":
			return size === "auto" ? "about 2K, which the model picks at auto" : ideogramPresets[size];
		case "ideogram-v4.6-edit":
			return size === "auto"
				? "the source image's geometry, which Poyo.ai keeps at auto"
				: ideogramPresets[size];
		case "ideogram-v4.5-edit":
			if (size === "auto") return "the source image's size, which Poyo.ai keeps at auto";
			return;
	}
}

// ToAPIs Seedream's "Resolution reference sizes" at 16:9 by tier (`seedream-4.0.md:138–142`,
// `seedream-4.5.md:138–141`, `seedream-5.0.md:140–143`); at 1:1 each side is the tier × 1024.
const seedreamWide = "1K1280×720 2K2560×1440 4K5404×3040";
const seedream50Wide = "2K2848×1600 3K4096×2304";
const seedreamTiers: Record<string, string> = {
	"doubao-seedream-4-0": seedreamWide,
	"doubao-seedream-4-5": seedreamWide.slice(11),
	"doubao-seedream-5-0": seedream50Wide,
	"doubao-seedream-5-0-lite": seedream50Wide,
};

/** A ToAPIs Seedream size its page lists for the request's tier and ratio, or undefined. */
function seedreamListed(model: string, options: Options) {
	const tier = String(options["metadata.resolution"]);
	const wide = seedreamTiers[model]
		?.split(" ")
		.find((entry) => entry.startsWith(tier))
		?.slice(2);
	if (!wide) return;
	const side = 1024 * Number.parseInt(tier, 10);
	return options.size === "1:1"
		? `${side} × ${side}`
		: options.size === "16:9"
			? wide.replace("×", " × ")
			: undefined;
}

/** Presets with documented dimensions or provider-specific guidance. */
function preset(row: Row, options: Options) {
	const { model } = row.key;
	if (row.key.provider === "poyo") {
		const documented = poyoSize(model, options);
		if (documented) return `Expected size of each image: ${documented}.`;
	} else {
		const listed = seedreamListed(model, options);
		if (listed) return `Listed reference size of each image: ${listed}.`;
	}
}

const resolutionOf = (options: Options) => options.resolution ?? options["metadata.resolution"];

function selectedSize(row: Row, options: Options) {
	const toapis = row.key.provider === "toapis";
	// H3 uses aspect_ratio even with size=auto. GPT sends size and a lowercase tier.
	const size = options.aspect_ratio ?? options.size;
	const resolution = resolutionOf(options);
	const tier = typeof resolution === "string" ? resolution.toUpperCase() : undefined;
	if (typeof size !== "string" && !tier)
		return `${toapis ? "ToAPIs" : "Poyo.ai"} chooses the size of each image.`;
	if (typeof size !== "string" || /^\dK$/.test(size))
		return `Each image uses the ${size ?? tier} tier.`;
	const automatic =
		toapis && options.aspect_ratio === undefined ? "automatic sizing" : "an automatic ratio";
	const shape = size === "auto" ? automatic : size;
	return `Each image uses ${shape}${tier ? ` at the ${tier} tier` : ""}.`;
}

/**
 * Pack each column separately so models can share order, transfer or refund terms independently.
 * A column starts at two images (the first set) and ends at the field's maximum.
 */
function countGuidance(row: Row, max: number, originalMiB?: number) {
	const each = originalMiB ?? statedMiB(row.key.provider, row.key.model, row.key.operation);
	const provider = row.key.provider === "toapis" ? "ToAPIs" : "Poyo.ai";
	const admission = imageCountFor(row.key);
	const imageCount: ImageCountRule | undefined = admission && {
		max: admission.max,
		...(admission.min !== undefined && { min: admission.min }),
		...(admission.total !== undefined && { total: admission.total }),
		...(admission.refund && { refund: admission.refund }),
	};
	const counts = Array.from({ length: max - 1 }, (_, index) => index + 2);
	const series = isKlingSet(row.key);
	const setOrder = counts.map(
		(n) =>
			// `kling-4-0-image.md:66`: "An image series is returned in order." Its type is stated once. A
			// ToAPIs sequential set names no order, so delivery order is the one Siluet can verify (T3).
			`${
				series
					? `A series of ${n} panels, in order`
					: row.key.operation === "sequential-image-set"
						? `A series of ${n} images, in delivery order`
						: admission?.order === "position"
							? `${n} independent images, each at its request position`
							: `${n} independent images, in delivery order`
			}. Gallery saves them as one set by position.`,
	);
	const setTransfer = counts.map((n) =>
		originalMiB
			? `Each Save attempt downloads at most ${n * each} MiB for the set. Save may retry a failed download.`
			: `Each image saves on its own within the Gallery limit. Each Save attempt downloads at most ${n * each} MiB for the set: ${n} × ${each} MiB. Save may retry a failed download.`,
	);
	const setRefund = counts.map((n) =>
		row.price?.count?.refunded || admission?.refund === "undelivered"
			? `${provider} may deliver fewer than ${n} images, and refunds each image it does not deliver.`
			: admission?.refund === "partial"
				? `${provider} may deliver fewer than ${n} images. It documents a partial refund when it generates fewer, but not the amount.`
				: `${provider} may deliver fewer than ${n} images. A refund for an image it does not deliver is not documented.`,
	);
	return {
		...(imageCount && { imageCount }),
		setOrder,
		setTransfer,
		setRefund,
		// The Kling series states its own assumption beside a known quote.
		...(row.price?.count &&
			!series && {
				setEstimate: counts.map((n) => `The estimate assumes all ${n} images are delivered.`),
			}),
	};
}

type SetGuidance = Partial<ReturnType<typeof countGuidance>> & {
	readonly setSizes?: Readonly<Record<string, string>>;
	readonly singleSizes?: Readonly<Record<string, string>>;
	readonly autoWithReferences?: Readonly<Record<string, string>>;
};

/** Omitted size and a partially typed empty size must not share a preset. */
export function sizeKey(options: Options) {
	return JSON.stringify([resolutionOf(options), options.size]);
}

/**
 * Count, transfer and refund terms repeat across models. Only preset sizes are fixed.
 * Custom sizes, typed ratios and Kling's reference-dependent wording follow the draft.
 */
export function setGuidance(row: Row, originalMiB?: number): SetGuidance {
	const field = imagesField(row);
	if (!field) return {};
	if (!field.max) throw new Error("Missing Images limit.");
	const counts = countGuidance(row, field.max, originalMiB);
	const kling = row.key.provider === "poyo" && row.key.model === "kling-4.0-image";
	const klein =
		row.key.provider === "poyo" &&
		(row.key.model === "flux-3-klein" || row.key.model === "flux-3-klein-edit");
	const singleSizes: Record<string, string> = {};
	const autoWithReferences: Record<string, string> = {};
	const sizes = row.fields.find(({ wire }) => wire === "size")?.values;
	if (!sizes) return counts;
	// Sets already render canonical pixel sizes. Singles state the chosen preset before Gallery's limit.
	if (isWanImage(row.key)) {
		for (const size of sizes) {
			const pixels = canonicalSize(size);
			if (!pixels) throw new Error("Missing Wan preset dimensions.");
			singleSizes[sizeKey({ size })] = `Selected size: ${pixels.width} × ${pixels.height}.`;
		}
		return { ...counts, singleSizes };
	}
	const setSizes: Record<string, string> = {};
	const tier = row.fields.find(
		({ wire }) => wire === "resolution" || wire === "metadata.resolution",
	);
	for (const size of [undefined, ...sizes]) {
		for (const value of [undefined, ...(tier?.values ?? [])]) {
			const options = { size, ...(tier && { [tier.wire]: value }) };
			const key = sizeKey(options);
			if (kling) {
				setSizes[key] = klingSize(options, 0);
				if (!size || size === "auto") autoWithReferences[key] = klingSize(options, 1);
				if (value === "8K") singleSizes[key] = klingSize(options, 0, true);
			} else {
				const pixels = klein && kleinSize(options);
				const line = pixels ? `Expected size of each image: ${pixels}.` : preset(row, options);
				if (line) setSizes[key] = line;
			}
		}
	}
	return {
		...counts,
		...(kling && { singleSizes, autoWithReferences }),
		...(Object.keys(setSizes).length && { setSizes }),
	};
}

const kleinEdges: Readonly<Record<string, number>> = { "1K": 1024, "2K": 2048, "4K": 4096 };
/**
 * `flux-3-klein.md:59` (2026-12-11 re-pin, both modes): "For an aspect ratio,
 * `resolution` sets the long edge to 1024, 2048, or 4096 pixels. The short edge follows the
 * requested ratio and is rounded to the nearest multiple of 16." The resolution defaults to 1K.
 * `per-image-sets.fixture.ts` cites the 2026-12-08 capture at line 51.
 */
function kleinSize(options: Options) {
	const size = String(options.size ?? "1:1");
	const edge = kleinEdges[String(options.resolution ?? "1K")];
	const ratio = /^(\d+):(\d+)$/.exec(size);
	if (!edge || !ratio) return;
	const [across, down] = [Number(ratio[1]), Number(ratio[2])];
	const short = (part: number, whole: number) => Math.round((edge * part) / whole / 16) * 16;
	return across >= down ? `${edge} × ${short(down, across)}` : `${short(across, down)} × ${edge}`;
}

function sizeLine(row: Row, options: Options, references: number, guidance: SetGuidance) {
	const custom = canonicalSize(options.size);
	if (custom) return `Expected size of each image: ${custom.width} × ${custom.height}.`;
	const key = sizeKey(options);
	return (
		(references ? guidance.autoWithReferences?.[key] : undefined) ??
		guidance.setSizes?.[key] ??
		selectedSize(row, options)
	);
}

/** Review names no set outside the field's range or above the shared reference and output cap. */
export function setLines(row: Row, options: Options, references: number, guidance: SetGuidance) {
	const n = options.n;
	if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 2) return {};
	const index = n - 2;
	const field = imagesField(row);
	if (!field?.max || n > field.max || n + references > (guidance.imageCount?.total ?? Infinity))
		return {};
	const order = guidance.setOrder?.[index];
	const transfer = guidance.setTransfer?.[index];
	const refund = guidance.setRefund?.[index];
	if (!order || !transfer || !refund) throw new Error("Missing image set terms.");
	return {
		images: [order, sizeLine(row, options, references, guidance), transfer, refund],
		estimate: guidance.setEstimate?.[index],
	};
}

/** The original-delivery contract substitutes its capture limit at claim. */
export function originalSetLines(row: Row, options: Options, originalMiB: number) {
	return setLines(row, options, 0, setGuidance(row, originalMiB)).images;
}
