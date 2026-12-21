import type { PriceForm } from "./billing.ts";

// Each dynamic formula names the same literal rate as credits_per_unit.
function turbo(tier: "standard" | "pro", credits: number, basis: string): PriceForm {
	return {
		model: `kling-3.0-turbo/${tier}`,
		operation: "text-to-video",
		kind: "per-second",
		basis,
		rule: {
			type: "dynamic",
			unit: "second",
			credits: null,
			formula: `duration * ${credits}`,
			input_credits: null,
			output_credits: null,
		},
		prices: { field: "credits_per_unit", expected: credits, steps: [] },
		seconds: "duration",
	};
}

const standard = turbo(
	"standard",
	17,
	"a9a19f99be3084f2ae4889120453bffe274b900a4b5432e3138c46a6de88feaf",
);

// The acf5d25 and ecfa180 catalog entries agree. Model guides checked 2026-12-14:
// https://poyo.ai/models/magi-2/llms.txt line 20 (4dd16415…)
// https://poyo.ai/models/kling-3-0-turbo/llms.txt lines 20–21 (9c1d248b…)
export const requestedSecondForms: readonly PriceForm[] = [
	{
		model: "magi-2",
		operation: "text-to-video",
		kind: "per-second",
		basis: "bf7ca0fa16606d375daceecf6b254cecdc36f0e734212d9d1daec77daa2b635c",
		rule: {
			type: "parameterized",
			unit: "second",
			credits: null,
			formula: "duration * credits_per_second",
			parameters: {
				duration: "Output seconds from 4 to 30; defaults to 5.",
				other_options:
					"Text-to-video, first/last frames and references, aspect_ratio and generate_audio keep the same price per second.",
			},
			input_credits: null,
			output_credits: null,
		},
		prices: { field: "credits_per_second", expected: 14, steps: [] },
		seconds: "duration",
	},
	standard,
	{
		...standard,
		operation: "first-frame-to-video",
		page: {
			url: "https://poyo.ai/models/kling-3-0-turbo/llms.txt",
			sha256: "9c1d248b16271c70008faea75ec1364f68e7b8f8a5636050e60836cbaf547bfe",
			accessed: "2026-12-10",
			lines: ["- 720p: 17 credits ($0.085) per second"],
		},
	},
	turbo("pro", 22, "ebb44ccef6ccd71c0f2f643e58a95419d35c16033f35dfaa7e3215789c24c510"),
];
