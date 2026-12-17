import { fieldLabel } from "../../../../shared/image-studio/derived";
import { redactPrompt } from "../../../../shared/image-studio/review";
import { isHailuoFrame, isHailuoText } from "../../../../shared/media-catalog/hailuo";
import { isKlingNegativePrompt } from "../../../../shared/media-catalog/legacy-kling-frames";
import { isKlingOmniFrame } from "../../../../shared/media-catalog/toapis-kling-omni";
import { isWan26Generation } from "../../../../shared/media-catalog/toapis-wan26";
import { frameValueLabel } from "../../../../shared/video-studio/derived-video";
import type { c2Profile } from "../../../providers/poyo/c2-qualification";
import {
	type TextFrameIssuer,
	textFrameCell,
	textFrameModel,
	textFrameProfiles,
} from "../../../providers/poyo/text-frame-qualification";
import type { DerivedVideoWording } from "./review/common";
import { wan26AudioDisclosures } from "./review/toapis/wan26";
import type { ResolvedVideo } from "./rows";

/** The statements a claim stores beside the job, as a shipped video job stores its disclosures. */
export const statements = (bound: DerivedVideoWording) =>
	[
		bound.selection,
		bound.samePath,
		bound.routing,
		...bound.d4,
		bound.save,
		bound.output,
		bound.access,
		bound.framing,
		...(bound.references ?? []),
		...(bound.scalarOptions ?? []),
		bound.price,
		// The accepted transfer acknowledgement, which the claim's binding also covers (G11c).
		bound.terms,
	].filter((statement): statement is string => !!statement);

function c2Wording(
	written: DerivedVideoWording,
	scope: typeof c2Profile | "literal",
): DerivedVideoWording {
	const settings = "Poyo.ai Seedance 2.5 text to video at 1080p, 16:9, 4 seconds, audio off.";
	if (scope === "literal")
		return {
			...written,
			samePath: settings,
			routing:
				"Only this exact request was checked for 8-bit AVC SDR. A different result can still incur a charge and stay with Poyo.ai.",
		};
	return {
		...written,
		samePath: settings,
		routing:
			"BytePlus and Runware list 1,920 × 1,080 for this setting. Gallery checks HEVC Main 10 with limited-range BT.709 SDR or ordinary 8-bit AVC SDR, with optional AAC-LC audio. If your browser cannot play HEVC, download the original.",
		save: "Gallery saves up to 64 MiB and 30 seconds plus 1 second for rounding. Poyo.ai may charge for a result outside these limits or in an unsupported format.",
	};
}

export function reviewWording(
	resolved: ResolvedVideo,
	written: DerivedVideoWording,
	access: string | undefined,
	frameIssuers: readonly TextFrameIssuer[],
) {
	const { row } = resolved;
	const model = textFrameModel(row.key);
	const frameInput = resolved.provider === "poyo" ? resolved.input : undefined;
	const frame = model && frameInput && textFrameCell(model, frameInput);
	const issuer =
		model && row.save?.seconds === textFrameProfiles[model].seconds
			? frameIssuers.find((issuer) => issuer.model === model && issuer.digest === row.contract)
			: undefined;
	const allowance = frame && issuer?.allowances.find((id) => id === frame.id);
	const frameCell =
		allowance && !issuer?.legacy && typeof frameInput?.aspect_ratio === "string"
			? { resolution: "1080p" as const, aspect_ratio: frameInput?.aspect_ratio }
			: undefined;

	const frameRouting =
		allowance && frame && model
			? `${textFrameProfiles[model].source} lists an expected ${frame.width.toLocaleString("en-US")} × ${frame.height.toLocaleString("en-US")} frame for ${textFrameProfiles[model].label} at 1080p and ${frameInput?.aspect_ratio}. Gallery can save that exact frame.${frameCell ? " Gallery checks for 8-bit SDR AVC in MP4 with optional AAC-LC audio, up to 64 MiB." : ""} A different oversized or unsupported result can still incur a charge and stays with Poyo.ai.`
			: undefined;
	const scope = resolved.provider === "poyo" ? resolved.scope : undefined;
	const jobWording = scope
		? c2Wording(written, scope)
		: access !== undefined
			? { ...written, access }
			: frameRouting
				? { ...written, routing: frameRouting }
				: written;
	// Review signs the hold notice, while Jobs records the selected clip's terms.
	const disclosed =
		model === "seedance-2" && frameInput?.resolution === "1080p" && !issuer
			? {
					...jobWording,
					routing: [
						jobWording.routing,
						"The 4:3 and 3:4 options at 1080p await Gallery qualification.",
					]
						.filter(Boolean)
						.join(" "),
				}
			: jobWording;

	// Sign the exact settings for Review only. Jobs retain their disclosures even with prompt storage off.
	const hailuo = isHailuoFrame(row.key) || isHailuoText(row.key);
	const wan26 = isWan26Generation(row.key);
	const audio = wan26 && resolved.provider === "toapis" && resolved.body.metadata?.audio_url;
	const kling = isKlingNegativePrompt(row.key);
	const prompt = (wan26 || kling) && resolved.provider === "toapis" && resolved.body.prompt;
	const template = wan26 && resolved.options["metadata.template"];
	const negative =
		(wan26 || kling || isKlingOmniFrame(row.key)) && resolved.options["metadata.negative_prompt"];
	const settings = row.fields.filter(
		(field) =>
			field.kind === "number" ||
			field.wire === "metadata.shot_type" ||
			field.wire === "metadata.movement_amplitude" ||
			field.wire === "metadata.audio_type" ||
			field.wire === "metadata.extra.prompt_expansion_mode" ||
			(hailuo && field.kind === "boolean"),
	);
	const fasterWithoutOptimization =
		hailuo &&
		resolved.options["metadata.prompt_optimizer"] === false &&
		resolved.options["metadata.fast_pretreatment"] === true;

	const bound =
		settings.length || prompt || negative || template || audio
			? {
					...disclosed,
					...(audio && {
						references: [...(disclosed.references ?? []), ...wan26AudioDisclosures],
					}),
					scalarOptions: [
						...(disclosed.scalarOptions ?? []),
						...(typeof prompt === "string" ? [`Prompt: ${redactPrompt(prompt)}`] : []),
						...(typeof negative === "string" ? [`Negative prompt: ${redactPrompt(negative)}`] : []),
						...(typeof template === "string" ? [`Effect template: ${redactPrompt(template)}`] : []),
						...settings.map(({ wire, omitted }) => {
							const label = fieldLabel(wire).replace(/^./, (first) => first.toUpperCase());
							const value = resolved.options[wire];
							if (wire === "metadata.audio_type" && resolved.options.audio === false)
								return "Audio type omitted because audio is off.";
							if (value === undefined) return `${label} omitted (${omitted}).`;
							if (wire === "metadata.shot_type" || wire === "metadata.audio_type")
								return `${label} ${value} (${frameValueLabel(wire, value).toLowerCase()}).`;
							if (wire === "metadata.extra.prompt_expansion_mode") {
								const effect =
									value === "quality"
										? "stronger expansion"
										: value === "balanced"
											? "moderate expansion"
											: "original prompt";
								return `Prompt expansion set to ${value} (${effect}).`;
							}
							if (typeof value === "boolean") return `${label} set to ${value ? "on" : "off"}.`;
							return `${label} ${value}.`;
						}),
						...(fasterWithoutOptimization
							? [
									"The provider does not document what faster processing does when prompt optimization is off.",
								]
							: []),
					],
				}
			: disclosed;
	const frameProblem =
		frame && !allowance ? "This 1080p frame awaits Gallery qualification." : null;
	return { bound, jobWording, allowance, frameCell, frameProblem, scope };
}
