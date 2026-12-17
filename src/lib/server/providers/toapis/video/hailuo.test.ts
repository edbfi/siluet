import { expect, test } from "bun:test";
import { hailuo02Key, hailuo23Key } from "../../../../shared/media-catalog/hailuo";
import { hailuoFrameRows } from "../../../../shared/media-catalog/toapis/video/hailuo";
import { videoComposerRows } from "../../../../shared/media-catalog/video-queue";
import {
	buildToapisDerivedVideoBody,
	chooseVideoOption,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { contractDigest } from "./frame-evidence";
import { hailuoEvidenceProblem } from "./hailuo";

const prompt = "A paper boat [Push in]";
const pairs = {
	"MiniMax-Hailuo-02": ["6/768P", "6/1080P", "10/512P", "10/768P"],
	"MiniMax-Hailuo-2.3": ["6/768P", "6/1080P", "10/768P"],
};

test.each(Object.entries(pairs))(
	"%s offers exactly its reviewed text tiers without a ratio",
	(model, expected) => {
		const key = {
			provider: "toapis",
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
			model,
		} as const;
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw new Error("Missing Hailuo text row");
		const draft = createDerivedVideoDraft(row, `  ${prompt}  `);
		expect(draft.options).toEqual({ duration: 6, resolution: "1080P" });
		for (const duration of [6, 8, 10, "6"]) {
			for (const resolution of ["512P", "768P", "1080P", "768p"]) {
				const options = { duration, resolution };
				const valid = validateDerivedVideoDraft(row, { ...draft, options });
				expect(valid.ok).toBe(
					typeof duration === "number" && expected.includes(`${duration}/${resolution}`),
				);
			}
		}
		const ten = chooseVideoOption(row, draft.options, "duration", 10);
		expect(ten.options).toEqual({ duration: 10, resolution: "768P" });
		expect(selectableValue(row, ten.options, "resolution", "1080P")).toBe(false);
		if (model === "MiniMax-Hailuo-02") {
			expect(selectableValue(row, draft.options, "resolution", "512P")).toBe(false);
			const low = chooseVideoOption(row, ten.options, "resolution", "512P");
			expect(low.options).toEqual({ duration: 10, resolution: "512P" });
			expect(chooseVideoOption(row, low.options, "duration", 6).options).toEqual({
				duration: 6,
				resolution: "768P",
			});
		}
		for (const n of [0, 2000, 2001])
			expect(validateDerivedVideoDraft(row, { ...draft, prompt: "🐳".repeat(n) }).ok).toBe(
				n === 2000,
			);
	},
);

test("the 512P refusal applies only to Hailuo 02", () => {
	const note = toapisVideoQueueRowFor(hailuo02Key)?.refusedTier;
	const row = toapisVideoQueueRowFor(hailuo23Key);
	if (!note || !row) throw Error("Missing Hailuo evidence");
	expect(hailuoEvidenceProblem(row)).toBeNull();
	expect(hailuoEvidenceProblem({ ...row, refusedTier: note })).not.toBeNull();
});

test("Hailuo 2.3 Fast has no text operation", () => {
	expect(
		toapisVideoQueueRowFor({ ...hailuo23Key, model: "MiniMax-Hailuo-2.3-Fast" }),
	).toBeUndefined();
});

for (const key of [hailuo02Key, hailuo23Key]) {
	test(`${key.model} sends exactly the chosen switches at every offered pair`, () => {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error(key.model);
		const draft = createDerivedVideoDraft(row, `  ${prompt}  `);
		const states = [undefined, false, true];
		for (const pair of pairs[key.model]) {
			const [seconds, resolution] = pair.split("/");
			const base = { duration: Number(seconds), resolution };
			for (const optimizer of states)
				for (const fast of states)
					for (const watermark of states) {
						const options = {
							...base,
							...(optimizer !== undefined && { "metadata.prompt_optimizer": optimizer }),
							...(fast !== undefined && { "metadata.fast_pretreatment": fast }),
							...(watermark !== undefined && { "metadata.aigc_watermark": watermark }),
						};
						const valid = validateDerivedVideoDraft(row, { ...draft, options });
						expect(valid.ok).toBe(true);
						if (!valid.ok) throw Error(key.model);
						const metadata = {
							...(optimizer !== undefined && { prompt_optimizer: optimizer }),
							...(fast !== undefined && { fast_pretreatment: fast }),
							...(watermark !== undefined && { aigc_watermark: watermark }),
						};
						expect(JSON.stringify(buildToapisDerivedVideoBody(row, valid.draft))).toBe(
							JSON.stringify({
								...base,
								disable_nsfw: false,
								model: key.model,
								prompt,
								...(Object.keys(metadata).length && { metadata }),
							}),
						);
					}
		}
	});
}

test("only Hailuo text and the three admitted frame keys expose the metadata switches", () => {
	const wires = [
		"metadata.prompt_optimizer",
		"metadata.fast_pretreatment",
		"metadata.aigc_watermark",
	];
	for (const wire of wires)
		expect(
			videoComposerRows
				.filter((row) => row.fields.some((field) => field.wire === wire))
				.map((row) => row.key),
		).toEqual([
			hailuo02Key,
			hailuo23Key,
			{ ...hailuo02Key, operation: "first-frame-to-video" },
			{ ...hailuo02Key, operation: "first-and-last-frame-to-video" },
			{ ...hailuo23Key, operation: "first-frame-to-video" },
		]);
});

for (const key of [hailuo02Key, hailuo23Key]) {
	test(`${key.model} holds changed metadata rules even under a recomputed row digest`, () => {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error(key.model);
		const { contract, ...descriptor } = row;
		expect(contractDigest(descriptor)).toBe(contract);
		for (const field of row.fields.filter((field) => field.kind === "boolean")) {
			for (const patch of [
				{ wire: "metadata.extra" },
				{ optional: undefined },
				{ kind: "integer" as const },
				{ omitted: "unknown" },
			]) {
				const changed = {
					...descriptor,
					fields: row.fields.map((f) => (f === field ? { ...f, ...patch } : f)),
				};
				expect(
					hailuoEvidenceProblem({ ...changed, contract: contractDigest(changed) }),
				).not.toBeNull();
			}
		}
		expect(
			hailuoEvidenceProblem({ ...row, key: { ...key, operation: "first-frame-to-video" } }),
		).not.toBeNull();
		expect(hailuoEvidenceProblem(row, "0".repeat(64))).not.toBeNull();
	});

	test(`${key.model} rejects crossed or withdrawn generation evidence independently`, () => {
		const guide = inventory.text.find((entry) => entry.model === key.model);
		const sibling = key === hailuo02Key ? hailuo23Key : hailuo02Key;
		const other = inventory.text.find((entry) => entry.model === sibling.model);
		if (!guide || !other) throw Error(key.model);
		const original = { ...guide };
		for (const change of [
			{ source: other.source },
			{ sha256: other.sha256 },
			{ disposition: "pending" },
			{ accessed: "2026-12-15" },
		]) {
			try {
				Object.assign(guide, change);
				expect(toapisVideoQueueRowFor(key)).toBeUndefined();
				for (const frame of hailuoFrameRows)
					if (frame.key.model === key.model)
						expect(toapisVideoQueueRowFor(frame.key)).toBeUndefined();
				expect(toapisVideoQueueRowFor(sibling)).toBeDefined();
			} finally {
				Object.assign(guide, original);
			}
		}
	});
}
