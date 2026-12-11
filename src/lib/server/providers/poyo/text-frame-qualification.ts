import { seedanceFrameAllowances } from "./seedance-frame-qualification";

export const textFrameRoute = "POST /api/generate/submit";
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
