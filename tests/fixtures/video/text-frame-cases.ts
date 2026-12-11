import {
	type TextFrameAllowance,
	type TextFrameModel,
	textFrameProfiles,
	textFrameRoute,
} from "../../../src/lib/server/providers/poyo/text-frame-qualification";
import type { ClipShape } from "./text-frame-mp4";

export const textFrameModels = Object.keys(textFrameProfiles) as TextFrameModel[];

export const textFrameKey = (model: TextFrameModel) =>
	({
		provider: "poyo",
		model,
		route: textFrameRoute,
		operation: "text-to-video",
	}) as const;

export const textFrameCases = textFrameModels.flatMap((model) =>
	Object.entries(textFrameProfiles[model].frames).map(([ratio, frame]) => ({
		model,
		ratio,
		allowance: frame.id,
		shape: {
			width: frame.width,
			height: frame.height,
			seconds: textFrameProfiles[model].seconds,
			fps: 24 as const,
		},
		historical: model === "seedance-2" && ratio !== "21:9",
	})),
);

export function allMaxima(model: TextFrameModel, ordinary = false) {
	const widest = textFrameProfiles[model].frames["21:9"];
	return {
		model,
		ratio: ordinary ? "1:1" : "21:9",
		allowance: ordinary ? undefined : widest.id,
		shape: {
			width: ordinary ? 1440 : widest.width,
			height: ordinary ? 1440 : widest.height,
			seconds: textFrameProfiles[model].seconds + 1,
			fps: 60,
		} satisfies ClipShape,
	};
}

export type TextFrameScenario = {
	model: TextFrameModel;
	ratio: string;
	allowance?: TextFrameAllowance;
	shape: ClipShape;
};
