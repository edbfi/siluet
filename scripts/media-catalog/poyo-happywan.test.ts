import { expect, test } from "bun:test";
import bundled from "../../pricing/v1/poyo.json";
import bundledBasis from "../../pricing/v1/poyo-basis.json";
import { statedFrames } from "../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { poyoLayerEvidence } from "../../src/lib/server/providers/poyo/layer-evidence";
import { videoQueueRows } from "../../src/lib/server/providers/poyo/video-queue";
import { poyoBasisPairs } from "../../src/lib/server/services/pricing/local-feed";
import { videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import {
	happyWanOperations,
	isPoyoHappyWan,
} from "../../src/lib/shared/media-catalog/poyo-happywan";
import { estimateDerivedPrice } from "../../src/lib/shared/pricing/derived-estimate";
import { pricingMaxAgeMs } from "../../src/lib/shared/pricing/feed";
import { decodePoyoBasis } from "../../src/lib/shared/pricing/poyo-basis";
import { decodePoyoPricingFeed } from "../../src/lib/shared/pricing/poyo-feed";
import { deriveRows } from "./derive";
import { happyWanEvidence } from "./providers/poyo/happywan";
import { queueRow } from "./queue-build";

const rows = deriveRows().filter((row) => ["happywan", "happywan-prime"].includes(row.model));
for (const row of rows)
	for (const operation of happyWanOperations)
		test(`${row.model} ${operation} offers 18 fixed and three adaptive sizes for one MP4`, () => {
			const built = queueRow(row, operation);
			if (typeof built === "string") throw new Error(built);
			expect(built.price).toEqual({ dims: ["resolution"] });
			expect(built.save).toMatchObject({ seconds: 45, basis: "provider" });
			expect(built.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
			expect(built.fixed).toEqual({
				output_format: "mp4",
				return_last_frame: false,
				reference_task_type: operation === "reference-to-video" ? "reference" : "auto",
			});
			expect(built.fields.map((f) => f.wire).sort()).toEqual([
				"aspect_ratio",
				"duration",
				"generate_audio",
				"resolution",
			]);
			expect(built.prompt).toMatchObject({ min: 1, max: 25000, maxBytes: 100000 });
			expect(!!built.prompt.optional).toBe(operation !== "text-to-video");
			expect(built.localFrames).toBeUndefined();
			expect(built.fields.find((f) => f.wire === "duration")).toMatchObject({
				kind: "integer",
				min: 2,
				max: 45,
				preselect: 5,
			});
			expect(built.fields.find((f) => f.wire === "aspect_ratio")?.preselect).toBe("16:9");
			expect(built.fields.find((f) => f.wire === "resolution")?.preselect).toBe("1080p");
			expect(built.cells?.offered).toEqual(
				["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"].flatMap((aspect_ratio) =>
					["480p", "720p", "1080p"].map((resolution) => ({ aspect_ratio, resolution })),
				),
			);
			expect(built.cells?.held).toEqual([]);
			// Alibaba API, Video aspect ratios and pixel dimensions. Only fixed ratios have published dimensions.
			const quoted = statedFrames
				.filter(
					(frame) => frame.models.includes(row.model) && frame.operations?.includes(operation),
				)
				.map((frame) => [frame.tier, frame.ratio, frame.width, frame.height].join(" "));
			expect(quoted).toEqual([
				"480p 16:9 854 480",
				"480p 4:3 752 560",
				"480p 1:1 640 640",
				"480p 3:4 560 752",
				"480p 9:16 480 854",
				"480p 21:9 992 432",
				"720p 16:9 1280 720",
				"720p 4:3 1112 834",
				"720p 1:1 960 960",
				"720p 3:4 834 1112",
				"720p 9:16 720 1280",
				"720p 21:9 1470 630",
				"1080p 16:9 1920 1080",
				"1080p 4:3 1664 1248",
				"1080p 1:1 1440 1440",
				"1080p 3:4 1248 1664",
				"1080p 9:16 1080 1920",
				"1080p 21:9 2206 946",
			]);
			if (operation === "reference-to-video")
				expect(built.references).toMatchObject({
					wire: "reference_image_urls",
					min: 1,
					max: row.model === "happywan" ? 50 : 10,
					documentedMax: 50,
					hint: { template: "Image{n}", first: 1 },
					order: { promised: true },
				});
			else expect(built.references).toBeUndefined();
		});
test("The shared status pin and every maker section gate both HappyWan editions", () => {
	for (const example of [
		poyoLayerEvidence.status,
		...happyWanEvidence.api.sections,
		...happyWanEvidence.guide.sections,
	]) {
		const previous = example.sha256;
		try {
			Object.assign(example, { sha256: "0".repeat(64) });
			for (const row of rows)
				for (const operation of happyWanOperations)
					expect(queueRow(row, operation)).toBe("HappyWan generation evidence is stale");
		} finally {
			Object.assign(example, { sha256: previous });
		}
	}
});

test("Poyo HappyWan admits exactly four generation operations per edition", () => {
	for (const model of ["happywan", "happywan-prime"]) {
		expect(
			videoQueueRows
				.filter((row) => row.key.model === model)
				.map((row) => row.key.operation)
				.sort(),
		).toEqual([
			"first-and-last-frame-to-video",
			"first-frame-to-video",
			"reference-to-video",
			"text-to-video",
		]);
	}
});

test("HappyWan advertises only the selected output rate from the bundled pair", () => {
	const poyo = decodePoyoPricingFeed(bundled);
	const poyoBasis = decodePoyoBasis(bundledBasis);
	if (!poyo || !poyoBasis || !poyoBasisPairs(poyo, poyoBasis))
		throw new Error("Missing paired HappyWan pricing");
	const paired = { poyo, poyoBasis };
	const now = Date.parse(poyo.confirmedAt);
	const targets = videoQueueRows.filter((row) => isPoyoHappyWan(row.key));
	expect(targets).toHaveLength(8);
	for (const row of targets) {
		const rates = row.key.model === "happywan" ? ["8", "16", "32"] : ["12.24", "25.2", "50.4"];
		for (const [tier, resolution] of ["480p", "720p", "1080p"].entries())
			for (const duration of [2, 5, 45])
				expect(estimateDerivedPrice(paired, row, { resolution, duration }, now)).toEqual({
					status: "unknown",
					reason: "billed-seconds-unknown",
					maxAttempts: 1,
					advertisedSecondRate: {
						unit: "output-second",
						credits: rates[tier],
						sourceDate: poyo.sourceDate,
						revision: poyo.revision,
						expiresAt: new Date(now + pricingMaxAgeMs).toISOString(),
					},
				});
		const input = { resolution: "720p", duration: 45 };
		for (const quote of [
			...[
				undefined,
				{ dims: ["duration"] },
				{ dims: ["resolution", "duration"] },
				{ dims: ["resolution"], seconds: "duration" },
				{ dims: ["resolution"], maximum: "reserve" as const },
			].map((price) => estimateDerivedPrice(paired, { ...row, price }, input, now)),
			estimateDerivedPrice(paired, row, input, now + pricingMaxAgeMs),
			estimateDerivedPrice(paired, row, { ...input, resolution: "4K" }, now),
			estimateDerivedPrice({ poyo }, row, input, now),
			estimateDerivedPrice(paired, { ...row, basis: "bad" }, input, now),
			estimateDerivedPrice(
				paired,
				{
					...row,
					key: { ...row.key, model: row.key.model === "happywan" ? "happywan-prime" : "happywan" },
				},
				input,
				now,
			),
		])
			expect(quote).toEqual({ status: "unknown", reason: expect.any(String), maxAttempts: 1 });
	}
});

test("Only a reviewed ordered image wire can admit HappyWan references", () => {
	for (const row of rows) {
		if (!row.references) throw new Error("Missing reference binding");
		if (row.model === "happywan") {
			for (const wire of ["reference_audio_urls", "reference_image_urls"])
				expect(
					queueRow(
						{ ...row, inputs: row.inputs.filter((value) => value !== wire) },
						"reference-to-video",
					),
				).toBe("HappyWan generation evidence is stale");
		}
		for (const changed of [
			{ wire: "image_urls" as const },
			{ documentedMax: 49 },
			{ max: 11 },
			{ hint: undefined },
			{ order: { caveat: true as const } },
		]) {
			const altered = { ...row, references: { ...row.references, ...changed } };
			expect(queueRow(altered, "reference-to-video")).toBe("HappyWan generation evidence is stale");
			expect(queueRow(altered, "text-to-video")).toBeObject();
		}
	}
});

test("Only Standard reference mode needs both new family qualifications", () => {
	for (const name of ["reference audio", "more than 10 references"]) {
		const classes = videoQualifiedClasses().filter((value) => value !== name);
		for (const row of rows) {
			const result = queueRow(row, "reference-to-video", { classes });
			if (row.model === "happywan") expect(result).toBe(`class not yet qualified: ${name}`);
			else expect(result).toBeObject();
			expect(queueRow(row, "first-frame-to-video", { classes })).toBeObject();
		}
	}
});
