import { createHash } from "node:crypto";
import inventory from "./video-rows-inventory.json";

export type KlingModel = "kling-v2-6" | "kling-v3";
const observedOn = "2026-12-06";

type KlingKey<Operation extends string> = {
	readonly provider: "toapis";
	readonly model: KlingModel;
	readonly route: "POST /v1/videos/generations";
	readonly operation: Operation;
};

function key<Operation extends string>(
	model: KlingModel,
	operation: Operation,
): KlingKey<Operation> {
	return { provider: "toapis", model, route: "POST /v1/videos/generations", operation };
}

type Source = { readonly url: string; readonly sha256: string; readonly observedOn: string };
type Excerpt = { readonly line: number; readonly quote: string };

type Verdict =
	| {
			readonly key: KlingKey<"image-reference-to-video">;
			readonly state: "alias";
			readonly target: KlingKey<"first-frame-to-video">;
			readonly reason?: never;
	  }
	| {
			readonly key: KlingKey<"frame-and-image-reference-to-video">;
			readonly state: "unsupported";
			readonly reason: string;
			readonly target?: never;
	  }
	| {
			readonly key: KlingKey<"image-and-motion-video-to-video" | "multi-shot-video-generation">;
			readonly state: "pending";
			readonly reason: string;
			readonly target?: never;
	  };

export type KlingOperationEvidence = Verdict & {
	readonly source: Source;
	readonly excerpts: readonly Excerpt[];
};

// These are the reviewed spec's pins. An inventory re-pin must be reviewed independently.
export const klingGuideSources = {
	"kling-v2-6": {
		url: "https://docs.toapis.com/docs/en/api-reference/videos/kling-2-6/generation.md",
		sha256: "af355606f526f70ef7180d854f4d440a0660e3f570be22c541b8e206ba451456",
		observedOn,
	},
	"kling-v3": {
		url: "https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation.md",
		sha256: "1bbcf7180c8678a9fafa44be910b468ebd1c0072f78f504ca8fcc68c2e77d101",
		observedOn,
	},
} as const satisfies Record<KlingModel, Source>;

const klingModels = ["kling-v2-6", "kling-v3"] as const;

export function assertKlingInventoryPins(
	pins: readonly { model: string; source: string; sha256?: string }[] = inventory.text,
): void {
	for (const model of klingModels) {
		const expected = klingGuideSources[model];
		const [pin, duplicate] = pins.filter((row) => row.model === model);
		if (!pin || duplicate || `${pin.source}.md` !== expected.url || pin.sha256 !== expected.sha256)
			throw new Error(`The ToAPIs video inventory pin for ${model} needs evidence re-review.`);
	}
}

const unsupported = "ToAPIs only accepts starting and ending frames on this model";
const precedence =
	"`last_frame` is only sent when explicitly declared in `image_with_roles`; the system never infers it from `reference_images[1]`. If both `reference_images` and `image_with_roles` are provided, `reference_images[0]` takes precedence over `first_frame`.";

const reviewedLines: Record<KlingModel, Readonly<Partial<Record<number, string>>>> = {
	"kling-v2-6": {
		81: "- `kling-v2-6` only has first-frame and last-frame slots; only the first image is used as the primary/first frame",
		102: "- `reference` / `reference_image`: accepted as primary/start image",
		106: precedence,
		151: "| `reference_images` / `image_urls` | Uses the first image as the image-to-video start frame; never infers last frame |",
	},
	"kling-v3": {
		82: "- `kling-v3` (non-Omni) only has first-frame and last-frame slots; only the first image is used as `first_frame` (or the character appearance image for motion control)",
		103: "- `reference` / `reference_image`: accepted as primary/start frame",
		107: precedence,
		111: "Motion control reference video list (also accepted in `metadata.video_list`). Combine with a single appearance image (without `last_frame`) to trigger motion transfer.",
		129: "Enable multi-shot generation (also accepted in `metadata.multi_shot`). Passing `multi_shot=true` alone enables automatic multi-shot generation; pair with `shot_type` to choose a storyboarding mode.",
		133: "Multi-shot mode (also accepted in `metadata.shot_type`), used when `multi_shot=true`:",
		135: "- `intelligence`: automatic AI shot segmentation",
		136: "- `customize`: custom shot list (requires `multi_prompt`)",
		203: "| `reference_images` / `image_urls` | Uses the first image as `first_frame`; never infers `last_frame` |",
		205: "| Single appearance image + `video_list` | Motion control (output duration follows reference video) |",
	},
};

function excerpt(model: KlingModel, line: number): Excerpt {
	const quote = reviewedLines[model][line];
	if (quote === undefined) throw new Error(`Missing reviewed quote for ${model} line ${line}.`);
	return { line, quote };
}

type Operation = Verdict["key"]["operation"];
type EvidenceRule = { state: Verdict["state"]; lines: readonly number[] };

// The approved spec requires these tuples and line bindings even if a record or quote is removed.
const requiredEvidence: Record<KlingModel, Partial<Record<Operation, EvidenceRule>>> = {
	"kling-v2-6": {
		"image-reference-to-video": { state: "alias", lines: [102, 106, 151] },
		"frame-and-image-reference-to-video": { state: "unsupported", lines: [81] },
	},
	"kling-v3": {
		"image-reference-to-video": { state: "alias", lines: [103, 107, 203] },
		"frame-and-image-reference-to-video": { state: "unsupported", lines: [82] },
		"image-and-motion-video-to-video": { state: "pending", lines: [111, 205] },
		"multi-shot-video-generation": { state: "pending", lines: [129, 133, 135, 136] },
	},
};

/** Reviewed operation verdicts for these two exact video-guide pins. */
export const klingOperationEvidence: readonly KlingOperationEvidence[] = [
	{
		key: key("kling-v2-6", "image-reference-to-video"),
		state: "alias",
		target: key("kling-v2-6", "first-frame-to-video"),
		source: klingGuideSources["kling-v2-6"],
		excerpts: [excerpt("kling-v2-6", 102), excerpt("kling-v2-6", 106), excerpt("kling-v2-6", 151)],
	},
	{
		key: key("kling-v2-6", "frame-and-image-reference-to-video"),
		state: "unsupported",
		reason: unsupported,
		source: klingGuideSources["kling-v2-6"],
		excerpts: [excerpt("kling-v2-6", 81)],
	},
	{
		key: key("kling-v3", "image-reference-to-video"),
		state: "alias",
		target: key("kling-v3", "first-frame-to-video"),
		source: klingGuideSources["kling-v3"],
		excerpts: [excerpt("kling-v3", 103), excerpt("kling-v3", 107), excerpt("kling-v3", 203)],
	},
	{
		key: key("kling-v3", "frame-and-image-reference-to-video"),
		state: "unsupported",
		reason: unsupported,
		source: klingGuideSources["kling-v3"],
		excerpts: [excerpt("kling-v3", 82)],
	},
	{
		key: key("kling-v3", "image-and-motion-video-to-video"),
		state: "pending",
		reason: "the documented motion-control mode needs a Phase 3 path",
		source: klingGuideSources["kling-v3"],
		excerpts: [excerpt("kling-v3", 111), excerpt("kling-v3", 205)],
	},
	{
		key: key("kling-v3", "multi-shot-video-generation"),
		state: "pending",
		reason: "the documented multi-shot mode needs a Phase 3 path",
		source: klingGuideSources["kling-v3"],
		excerpts: [
			excerpt("kling-v3", 129),
			excerpt("kling-v3", 133),
			excerpt("kling-v3", 135),
			excerpt("kling-v3", 136),
		],
	},
];

function ruleFor({ provider, model, route, operation }: KlingOperationEvidence["key"]) {
	const rules = requiredEvidence[model];
	if (
		provider === "toapis" &&
		route === "POST /v1/videos/generations" &&
		rules &&
		Object.hasOwn(rules, operation)
	)
		return rules[operation];
}

/** Verify the exact operation, verdict, source and excerpt bindings, with mirror bytes when available. */
export function klingEvidenceProblems(record: KlingOperationEvidence, markdown?: string): string[] {
	const {
		key: { provider, model, route },
		source,
		state,
		excerpts,
	} = record;
	const rule = ruleFor(record.key);
	if (!rule) return ["unexpected operation key"];
	if (state !== rule.state) return [`expected verdict state ${rule.state}, found ${state}`];
	if (state === "alias") {
		const { target } = record;
		if (
			target?.provider !== provider ||
			target.model !== model ||
			target.route !== route ||
			target.operation !== "first-frame-to-video"
		)
			return ["alias must target this model's first-frame-to-video operation"];
	} else if (!record.reason?.trim()) {
		return ["missing verdict reason"];
	}
	const expected = klingGuideSources[model];
	if (
		source.url !== expected.url ||
		source.observedOn !== expected.observedOn ||
		source.sha256 !== expected.sha256
	)
		return [
			`expected guide ${expected.url} (sha256 ${expected.sha256}), observed ${expected.observedOn}`,
		];
	if (
		markdown !== undefined &&
		createHash("sha256").update(markdown).digest("hex") !== expected.sha256
	)
		return ["source hash does not match the reviewed pin"];

	const problems: string[] = [];
	const seen = new Set<number>();
	const lines = markdown?.split(/\r?\n/);
	for (const { line, quote } of excerpts) {
		if (!rule.lines.includes(line)) problems.push(`unexpected evidence line ${line}`);
		else if (seen.has(line)) problems.push(`duplicate evidence line ${line}`);
		else if (
			!quote.trim() ||
			quote !== reviewedLines[model][line] ||
			(lines && quote !== lines[line - 1])
		)
			problems.push(`line ${line} does not match its full reviewed quote`);
		seen.add(line);
	}
	for (const line of rule.lines)
		if (!seen.has(line)) problems.push(`missing required evidence line ${line}`);
	return problems;
}

type EvidenceProblem = { change: "unprojectable" | "changed"; detail: string };

/** Require exactly one verdict per approved tuple, across both guides or on a single watched guide. */
export function klingEvidenceSetProblems(
	records: readonly KlingOperationEvidence[],
	guide?: { model: KlingModel; markdown?: string },
): EvidenceProblem[] {
	const models = guide ? [guide.model] : klingModels;
	const required = new Set(
		models.flatMap((model) =>
			Object.keys(requiredEvidence[model]).map(
				(operation) => `toapis ${model} POST /v1/videos/generations ${operation}`,
			),
		),
	);
	const seen = new Set<string>();
	const problems: EvidenceProblem[] = [];
	if (records.length !== required.size)
		problems.push({
			change: "unprojectable",
			detail: `expected ${required.size} Kling operation records, found ${records.length}`,
		});
	for (const record of records) {
		const { provider, model, route, operation } = record.key;
		const label = `${provider} ${model} ${route} ${operation}`;
		if (!required.has(label) || (guide && model !== guide.model)) {
			problems.push({
				change: "unprojectable",
				detail: `unexpected Kling operation key: ${label}`,
			});
			continue;
		}
		if (seen.has(label))
			problems.push({ change: "unprojectable", detail: `duplicate Kling operation key: ${label}` });
		seen.add(label);
		for (const problem of klingEvidenceProblems(record, guide?.markdown))
			problems.push({ change: "changed", detail: `${label}: ${problem}` });
	}
	for (const label of required)
		if (!seen.has(label))
			problems.push({ change: "unprojectable", detail: `missing Kling operation key: ${label}` });
	return problems;
}
