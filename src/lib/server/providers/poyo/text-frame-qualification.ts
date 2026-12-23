import { flashGrid } from "./catalog/frames/flash-text";
import { seedanceFrameAllowances } from "./seedance-frame-qualification";

export const textFrameRoute = "POST /api/generate/submit";
export const standardFixedDigest =
	"c896ade93f1dd953bf572d2eb16bd35ffa7b0b5f0b9f38b006d1b6f3223f3a41";
export const standardAutoDigest =
	"d3a22e9cbc3e6eca8f27d28ff42132019d90a6aa78c5d99d348188424e7861ac";
export const standardAutoSchema =
	"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0";

// Standard (read 2026-12-23) shares Fast’s input schema, manual (38–65,
// 298–309) and model page (20–25, 82–88). Each has its own bounds and issuance.
export const seedance2TextSources = {
	input: standardAutoSchema,
	guides: [
		// Read 2026-12-22 as published. An older watch pins the same Markdown without
		// its eight leading lines of search metadata (video-markdown-publications.ts).
		{
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.md",
			sha256: "05af18dcab3574a43e54e58e5bba434dd6d0578acf0a246f171b3139c233f465",
		},
		{
			url: "https://poyo.ai/models/seedance-2/llms.txt",
			sha256: "446ca4d0510edf6fa4ac6bbe3e79de3ba9324394197194e50102e53667be17b3",
		},
		flashGrid,
	],
};

const seedance = {
	...seedanceFrameAllowances,
	"21:9": { id: "seedance-2-1080p-21x9-v1", width: 2206, height: 946 },
} as const;
const flux = {
	"21:9": { id: "flux-3-text-1080p-21x9-v1", width: 2176, height: 928 },
	"2:1": { id: "flux-3-text-1080p-2x1-v1", width: 2016, height: 1024 },
	"16:9": { id: "flux-3-text-1080p-16x9-v1", width: 1920, height: 1088 },
	"9:16": { id: "flux-3-text-1080p-9x16-v1", width: 1088, height: 1920 },
} as const;

export const textFrameProfiles = {
	"seedance-2": { label: "Seedance 2", seconds: 15, source: "BytePlus", frames: seedance },
	"flux-3/text-to-video": {
		label: "FLUX 3",
		seconds: 20,
		source: "Black Forest Labs",
		frames: flux,
	},
} as const;
export type TextFrameModel = keyof typeof textFrameProfiles;
type FrameOf<T> = T[keyof T];
export type TextFrame = FrameOf<typeof seedance> | FrameOf<typeof flux>;
export type TextFrameAllowance = TextFrame["id"];
export const historicalSeedanceAllowances = Object.values(seedanceFrameAllowances).map(
	({ id }) => id,
);

type Key = Partial<{ provider: string; model: string; route: string; operation: string }>;
export function isTextFrameModel(model: unknown): model is TextFrameModel {
	return typeof model === "string" && Object.hasOwn(textFrameProfiles, model);
}

export function textFrameModel(key: Key | undefined) {
	return key?.provider === "poyo" &&
		key.route === textFrameRoute &&
		key.operation === "text-to-video" &&
		isTextFrameModel(key.model)
		? key.model
		: undefined;
}

export function textFrameCell(
	model: TextFrameModel,
	cell: Readonly<Record<string, unknown>>,
): TextFrame | undefined {
	if (cell.resolution !== "1080p" || typeof cell.aspect_ratio !== "string") return undefined;
	const frames: Readonly<Record<string, TextFrame>> = textFrameProfiles[model].frames;
	return Object.hasOwn(frames, cell.aspect_ratio) ? frames[cell.aspect_ratio] : undefined;
}

export function textFrameForAllowance(allowance: unknown): TextFrame | undefined {
	return [...Object.values(seedance), ...Object.values(flux)].find(({ id }) => id === allowance);
}

export type TextFrameIssuer = {
	readonly model: TextFrameModel;
	readonly digest: string;
	readonly allowances: readonly TextFrameAllowance[];
	/** G14b jobs predate the separate stored wire cell. */
	readonly legacy?: true;
};

/** A G14c issuance covers the entire measured set of exceptional frames. */
export function matchesTextFrameIssuer(
	issuer: TextFrameIssuer,
	model: TextFrameModel,
	digest: string,
) {
	if (issuer.legacy || issuer.model !== model || issuer.digest !== digest) return false;
	const frames = Object.values(textFrameProfiles[model].frames);
	return (
		issuer.allowances.length === frames.length &&
		frames.every(({ id }) => issuer.allowances.includes(id))
	);
}
