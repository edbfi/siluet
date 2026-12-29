import { isObject } from "./json";
import type { OutputKind } from "./model";

/** The public part of the text connection. An empty base means no connection. */
export type EnhancerConfig = {
	base: string;
	model: string;
	revision: number;
	early: boolean;
};

export type EnhanceInput = {
	requestId: string;
	revision: number;
	output: OutputKind;
	action: "format" | "refine" | "suggest";
	prompt: string;
	instructions: string;
	images: number;
	videos: number;
	audio: number;
};

export type EnhanceResult =
	{ prompt: string } | { critique: string; ideas: string[] } | { error: string; changed?: true };

export const promptLimit = 32_000;
export const instructionLimit = 4_000;

export function isEnhanceInput(input: unknown): input is EnhanceInput {
	if (!isObject(input)) return false;
	const { requestId, revision, output, action, prompt, instructions, images, videos, audio } =
		input;
	return (
		typeof requestId === "string" &&
		/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId) &&
		typeof revision === "number" &&
		Number.isSafeInteger(revision) &&
		revision > 0 &&
		(output === "video" || output === "image") &&
		(action === "format" || action === "refine" || action === "suggest") &&
		typeof prompt === "string" &&
		!!prompt.trim() &&
		prompt.length <= promptLimit &&
		typeof instructions === "string" &&
		instructions.length <= instructionLimit &&
		(action !== "refine" || !!instructions.trim()) &&
		(action !== "suggest" || instructions === "") &&
		[images, videos, audio].every(
			(n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1000,
		)
	);
}
