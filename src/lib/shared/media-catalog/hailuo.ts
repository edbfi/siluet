import { frameOperations } from "./frame-roles";

export const hailuo02Key = {
	provider: "toapis",
	model: "MiniMax-Hailuo-02",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;
export const hailuo23Key = { ...hailuo02Key, model: "MiniMax-Hailuo-2.3" } as const;

export function isHailuoModel(model?: string) {
	return model === hailuo02Key.model || model === hailuo23Key.model;
}

export function isHailuoText(
	selection:
		| { provider?: string; model?: string; operation?: string | null; route?: string }
		| undefined,
) {
	return (
		selection?.provider === "toapis" &&
		selection.route === hailuo02Key.route &&
		selection.operation === "text-to-video" &&
		isHailuoModel(selection.model)
	);
}

export function isHailuoFrame(selection: Parameters<typeof isHailuoText>[0]) {
	return (
		selection?.provider === "toapis" &&
		selection.route === hailuo02Key.route &&
		((selection.operation === frameOperations[0] && isHailuoModel(selection.model)) ||
			(selection.operation === frameOperations[1] && selection.model === hailuo02Key.model))
	);
}
