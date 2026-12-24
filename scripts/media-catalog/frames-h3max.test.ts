// G8 T4: H3 Max's frames run on the derived path beside its shipped text, gated by the `frames`
// class its two registrations qualify, and every other frame key is held until its record lands.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { codecReason } from "../../src/lib/server/providers/poyo/catalog/frames/tiers";
import { derivedVerifiedOperations } from "../../src/lib/shared/media-catalog/derived-verified";
import { videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { priceFormFor } from "../pricing/providers/poyo/forms";
import { coverage } from "./coverage";
import { deriveRows } from "./derive";
import { cellVerdicts, holdSentences, holds } from "./holds";
import { pickerRows, reviewOnlyReason } from "./picker";
import { queueProjection, queueRow, videoQueuePath } from "./queue";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const ff = "first-frame-to-video";
const flf = "first-and-last-frame-to-video";

describe("H3 Max's frames derive beside its shipped text", () => {
	test("the projection queues h3-max's two frame operations and never its text", () => {
		// G8b adds its reference mode beside them (derived-video-references.test.ts).
		const h3 = queueProjection(rows).rows.filter(
			({ key }) => key.model === "h3-max" && key.operation !== "reference-to-video",
		);
		expect(h3.map(({ key }) => key.operation)).toEqual([ff, flf]);
		for (const entry of h3) {
			expect(entry.following).toBe(true);
			expect(entry.cells?.offered).toEqual([{ resolution: "480p" }, { resolution: "768p" }]);
			expect(entry.cells?.held).toMatchObject([
				{ cell: { resolution: "1080p" }, state: "unknown" },
			]);
			expect(entry.fields.map(({ wire }) => wire)).toEqual(["duration", "resolution"]);
			expect(entry.save?.seconds).toBe(15);
			expect(entry.price).toEqual({ dims: ["resolution"], seconds: "duration" });
		}
		const picker = pickerRows(rows).find((entry) => entry.model === "h3-max");
		// G8b T5 queues its reference mode too: every derived operation queues, so no reason is read.
		expect(picker).toMatchObject({
			operations: [ff, flf, "reference-to-video"],
			queue: [ff, flf, "reference-to-video"],
		});
	});

	test("videoQualifiedClasses with and without the h3-max entries: without them every frame key is pending", () => {
		expect(videoQualifiedClasses()).toContain("frames");
		const without = derivedVerifiedOperations.filter(({ key }) => key.model !== "h3-max");
		expect(videoQualifiedClasses(without)).not.toContain("frames");
		const frameKeys = rows.flatMap((candidate) =>
			candidate.operations
				.filter(isFrameOperation)
				.map((operation) => [candidate, operation] as const),
		);
		// 96 at 31c3c39: HappyWan, HappyWan Prime and MAGI-2 add two each. 97 with Flux 3.1's
		// (2026-12-10).
		expect(frameKeys).toHaveLength(104);
		for (const [candidate, operation] of frameKeys)
			expect(
				typeof queueRow(candidate, operation, { classes: videoQualifiedClasses(without) }),
			).toBe("string");
		expect(queueRow(row("h3-max"), ff, { classes: videoQualifiedClasses(without) })).toBe(
			"class not yet qualified: frames",
		);
	});

	test("local frames: registered in place on H3 Max's two frame entries, and on every queued frame key except HappyWan (G8c)", () => {
		const h3 = derivedVerifiedOperations.filter(
			({ key }) => key.model === "h3-max" && key.operation !== "reference-to-video",
		);
		expect(h3.map(({ classes }) => classes)).toEqual([
			["frames", "local frames"],
			["frames", "local frames"],
		]);
		expect(videoQualifiedClasses()).toContain("local frames");
		const without = derivedVerifiedOperations.map((entry) =>
			entry.key.model === "h3-max" ? { ...entry, classes: ["frames"] } : entry,
		);
		expect(videoQualifiedClasses(without)).not.toContain("local frames");
		// 36 until Seedance 1.5 Pro's two left at its retirement (31c3c39), 34 until Veo 3.1 Fast's and
		// Quality's first and last frames left at theirs (2026-12-10).
		const projected = queueProjection(rows).rows;
		const framed = projected.filter(({ frames }) => frames);
		expect(framed).toHaveLength(56);
		expect(projected.filter(({ localFrames }) => localFrames)).toEqual(
			framed.filter((row) => !["happywan", "happywan-prime"].includes(row.key.model)),
		);
		const built = queueRow(row("h3-max"), ff, { classes: videoQualifiedClasses(without) });
		expect(typeof built === "object" && built.localFrames).toBeFalsy();
		expect(typeof built === "object" && built.frames?.length).toBe(1);
	});

	test("the projected text-to-video contract digests match the reviewed set", () => {
		const server = JSON.parse(readFileSync(videoQueuePath, "utf8")) as {
			rows: { key: { operation: string }; contract: string }[];
		};
		const text = server.rows.filter(({ key }) => key.operation === "text-to-video");
		expect(text).toHaveLength(50);
		// The contract digests of the rows, joined in order: main's at 7ab9d54a, then G16 T4's,
		// which starts 18 of them on their largest tier (largest-output.test.ts lists them),
		// G14b, which qualifies two Seedance 2 text cells on a single row, and the five text rows
		// vendor frame bounds queue (`bdfd6dfd…`). At 31c3c39 Seedance 1.5 Pro's row leaves and both
		// LTX 2.5 rows read both schemas for D4. On 2026-12-10 MAGI-2's and Kling 3.0's and 3.0 Turbo's
		// Standard and Pro text rows join on their model pages, Standard and Pro with their price
		// forms (`f9872c6a…` before), and MAGI-2's text then drops `auto` (`b36acdb8…` before) and holds 21:9, 4:3 and 3:4
		// (`68a22f28…` before). On 2026-12-10 too, retired Veo 3.1 Fast's and Quality's text rows leave,
		// and Lite's contract binds its own spec input, which sends the same 8 s (`a2c7455f…` before).
		// The four rows whose WebM example hold lifted on documentation then join (`9824cf78…` before),
		// and their Review names Google's statement for Omni Flash and Lite's checked request
		// (`67fdfbc8…` before), then words Omni Flash's as far as Google's inline delivery goes and
		// names Lite's check as text-to-video (`2e4369d9…` before). Host documentation's frame sizes
		// then queue Hailuo 02's and Kling O3 Standard's and Pro's text (`0e8045a6…` before).
		// G14c opens five text cells on the Seedance 2 and FLUX 3 contracts (`bfd840e7…` before).
		// ecfa180 rebinds Omni 1.1’s text contract to the narrower REST input.
		// Wan 2.2 Fast, Flux 3.1 and Flux 3.1 Fast add their text contracts under G7 (f9086559… before).
		// C2 changes the Seedance 2.5 text contract (94e9bf53… before).
		// MAGI-2 now offers 1080p 4:3 and 3:4 alongside its other fixed settings.
		// The Runware re-pin changes only the Seedance 2.5 text contract.
		// HappyWan adds Standard and Prime, bound to the reviewed Alibaba sections.
		// Kling 4.0 adds SDR text with provider and maker guidance (9a780b07… before).
		// MAGI-2 and both Kling Turbo text contracts bind requested seconds (4ab221b2… before).
		// HappyWan Standard and Prime add six choices each (cd6fd230… before).
		// Seedance 2.5 Flash text offers Auto at both tiers (62d48f42… before).
		// Seedance 2 Fast and Mini text offer it too (8fd18882… before).
		// Seedance 2 Standard text adds both tiers under its own G14c digest (39430179… before).
		// Both FLUX 3.1 text rows add Auto at 720p (a86277bf… before).
		expect(
			createHash("sha256")
				.update(text.map(({ contract }) => contract).join(""))
				.digest("hex"),
		).toBe("1780d87b8d7d71715f15ddb2a0ee4f2aebd9c64a4f2791deeda7f5fda867c94b");
	});

	test("its forms price each frame operation at reference_tokens 0", () => {
		for (const operation of [ff, flf] as const) {
			const form = priceFormFor("h3-max", operation);
			expect(form?.quote).toBe("reference_tokens");
			expect(
				(form?.rule.parameters as Record<string, string> | undefined)?.reference_tokens,
			).toContain("zero outside reference mode");
		}
		expect(priceFormFor("h3-max", "text-to-video")).toBeUndefined();
	});
});

describe("the frame hold covers G8's keys", () => {
	test("seedance-2.5 follows on BytePlus' words: 480p and 720p offered at auto, 1080p and 4k a codec", () => {
		for (const operation of [ff, flf]) {
			expect(holds(row("seedance-2.5"), operation)).toEqual({});
			const verdicts = cellVerdicts(row("seedance-2.5"), operation).cells.map(
				({ cell, verdict }) => [cell.resolution, cell.aspect_ratio, verdict.state],
			);
			expect(verdicts).toEqual([
				["480p", "auto", "offered"],
				["720p", "auto", "offered"],
				["1080p", "auto", "codec"],
				["4k", "auto", "codec"],
			]);
		}
		expect(codecReason).toBe("D6 codec: 10-bit HEVC or HDR");
	});

	test("the held keys with no frame field are unknown with question 11 in coverage, through the frame hold", () => {
		const { items } = coverage({ rows });
		for (const [model, operation] of [
			["kling-2.1/pro", ff],
			["kling-2.1/pro", flf],
			["kling-2.5-turbo-pro", ff],
			["kling-2.5-turbo-pro", flf],
			["kling-3.0/4K", ff],
			["kling-3.0/4K", flf],
		])
			expect(
				items.find((item) => item.model === model && item.operation === operation && !item.option),
			).toMatchObject({ state: "unknown", question: 11, reason: holdSentences.frame });
	});

	test("the picker's plain sentences for a frame refusal", () => {
		const reason = (model: string, refusal: string) =>
			reviewOnlyReason({ ...row(model), operations: [ff], pending: [], operationPending: {} }, [
				{ model, operation: ff, reason: refusal },
			]);
		// With no hold and no output reason, the Queue refusal names the reason.
		const quiet = {
			...row("h3-max"),
			operations: [ff],
			outputPending: undefined,
		};
		const plain = (refusal: string) =>
			reviewOnlyReason(quiet, [{ model: "h3-max", operation: ff, reason: refusal }]);
		expect(plain("role not quoted")).toBe("Poyo.ai does not say which frame each image sets");
		expect(plain("role not quoted: one image")).toBe(
			"Poyo.ai names a starting frame only beside an ending frame",
		);
		expect(plain("no offered cell")).toBe(
			"Poyo.ai documents no frame size Gallery can save for it",
		);
		expect(reason("hailuo-02", "role not quoted")).toBe(holdSentences.frame);
	});
});
