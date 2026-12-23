import { expect, test } from "bun:test";
import { standardTextBounds } from "../../src/lib/server/providers/poyo/catalog/frames/seedance2-text";
import {
	g14cTextFrameIssuers,
	textFrameIssuer,
	textFrameIssuers,
} from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import {
	seedance2TextSources,
	textFrameProfiles,
} from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { videoPrefill } from "../../src/lib/server/services/prompts/video-prefill";
import {
	contractFrameAllowance,
	videoJobContract,
} from "../../src/lib/server/services/queue/contract";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { standardFixedFixture } from "../../tests/fixtures/video/text-frame-candidate";
import { textFrameKey } from "../../tests/fixtures/video/text-frame-cases";
import { textFrameMeasurementLimits } from "../gallery/text-frame-measurement";
import { deriveRows } from "./derive";
import { committedBaseline } from "./drift";
import { composerRow } from "./queue";
import { queueRow, shippedRow, standardAutoCandidate, textFrameCandidate } from "./queue-build";

const model = "seedance-2";
const source = deriveRows().find((row) => row.model === model);
if (!source) throw Error("Missing Seedance 2 derivation");
const fixedOnly = textFrameCandidate(source);
const autoCandidate = standardAutoCandidate(source);
if (!fixedOnly || !autoCandidate) throw Error("Missing Seedance 2 candidates");
const fixed = standardFixedFixture();
const expandedDigest = "d3a22e9cbc3e6eca8f27d28ff42132019d90a6aa78c5d99d348188424e7861ac";
const fixedIssuer = textFrameIssuer(model, fixed.contract);
const expandedIssuer = textFrameIssuer(model, expandedDigest);
const project = (options?: Parameters<typeof queueRow>[2]) =>
	queueRow(source, "text-to-video", options);

test("G14c Auto adds only the two lower tiers while retaining all six fixed 1080p choices", () => {
	const expanded = videoQueueRowFor(textFrameKey(model));
	const built = project();
	if (!fixed.cells || !expanded?.cells || typeof built === "string")
		throw Error("Missing Seedance 2 rows");
	expect(built).toEqual(autoCandidate);
	expect(shippedRow(built)).toEqual(expanded);
	expect(fixed.cells.offered).toHaveLength(18);
	expect(fixed.cells.held).toHaveLength(10);
	expect(expanded.cells.offered).toHaveLength(20);
	expect(expanded.cells.held).toHaveLength(8);
	const auto = [
		{ aspect_ratio: "auto", resolution: "480p" },
		{ aspect_ratio: "auto", resolution: "720p" },
	];
	expect(expanded).toEqual({
		...fixed,
		contract: expandedDigest,
		cells: {
			...fixed.cells,
			offered: [...auto, ...fixed.cells.offered],
			held: fixed.cells.held.filter(
				({ cell }) =>
					!auto.some(
						(entry) =>
							entry.aspect_ratio === cell.aspect_ratio && entry.resolution === cell.resolution,
					),
			),
		},
	});
	expect(fixed.contract).toBe("c896ade93f1dd953bf572d2eb16bd35ffa7b0b5f0b9f38b006d1b6f3223f3a41");
	expect(g14cTextFrameIssuers).toContainEqual(expandedIssuer);
	expect(expandedIssuer.allowances).toEqual([
		"seedance-2-1080p-4x3-v1",
		"seedance-2-1080p-3x4-v1",
		"seedance-2-1080p-21x9-v1",
	]);
	const row = composerRow(expanded);
	const draft = createDerivedVideoDraft(row, "Morning mist");
	expect(draft.options).toEqual({
		resolution: "1080p",
		aspect_ratio: "1:1",
		duration: 4,
		generate_audio: false,
	});
	expect(selectableValue(row, draft.options, "aspect_ratio", "auto")).toBeFalse();
	for (const resolution of ["480p", "720p", "1080p", "4k"]) {
		const options = { ...draft.options, resolution, aspect_ratio: "auto" };
		expect(validateDerivedVideoDraft(row, { ...draft, options }).ok).toBe(
			["480p", "720p"].includes(resolution),
		);
		expect(validateDerivedVideoDraft(fixed, { ...draft, options }).ok).toBeFalse();
	}
	expect(chooseVideoOption(row, auto[1], "resolution", "1080p").changes).toEqual([
		{ wire: "aspect_ratio", from: "auto", to: "1:1" },
	]);
});

test("Run again restores Auto only at the two admitted tiers", () => {
	for (const resolution of ["480p", "720p", "1080p"]) {
		const options = { resolution, aspect_ratio: "auto", duration: 4, generate_audio: false };
		const restored = videoPrefill(
			{ v: 1, provider: "poyo", model, operation: "text-to-video", options, text: {} },
			"Morning mist",
		);
		if (resolution === "1080p") {
			expect(restored.options).toEqual({ ...options, aspect_ratio: "1:1" });
			expect(restored.message).toContain("changed back to their defaults");
		} else {
			expect(restored.options).toEqual(options);
			expect(restored.message).toBe("");
		}
	}
});

test("G14c Auto requires both input pins, all three watched pages and both bounds", () => {
	const { guides } = seedance2TextSources;
	expect(standardAutoCandidate(source, committedBaseline().pages)?.contract).toBe(expandedDigest);
	for (const field of ["catalog", "rest"])
		for (const digest of [null, "0".repeat(64)])
			expect(standardAutoCandidate({ ...source, [field]: digest })).toBeUndefined();
	const held = project({ textFrameIssuers: [] });
	expect(project({ pages: guides })).toEqual(autoCandidate);
	for (const guide of guides) {
		for (const pages of [
			guides.filter((g) => g !== guide),
			guides.map((g) => (g === guide ? { ...g, sha256: "f".repeat(64) } : g)),
		]) {
			expect(standardAutoCandidate(source, pages)).toBeUndefined();
			// The shared manual also underwrites G14c's 1080p frames.
			expect(project({ pages })).toEqual(guide === guides[0] ? held : fixedOnly);
		}
	}
	expect(standardTextBounds.map(({ tier, edge, area }) => [tier, edge, area])).toEqual([
		["480p", 992, 428544],
		["720p", 1470, 927408],
	]);
	for (const bounds of [
		[],
		...standardTextBounds.flatMap((bound) => [
			standardTextBounds.filter((b) => b !== bound),
			standardTextBounds.map((b) => (b === bound ? { ...b, area: b.area + 1 } : b)),
		]),
	]) {
		expect(standardAutoCandidate(source, guides, bounds)).toBeUndefined();
		expect(project({ records: { bounds } })).toEqual(fixedOnly);
		expect(project({ records: { bounds }, textFrameIssuers: [] })).toEqual(held);
	}
});

test("injected Standard bounds cannot bypass either measured issuer or reach the narrower rows", () => {
	const records = { bounds: standardTextBounds };
	expect(textFrameCandidate(source, records)).toEqual(fixedOnly);
	expect(project({ records })).toEqual(autoCandidate);
	for (const seedanceDigests of [undefined, []]) {
		const narrower = project({ textFrameIssuers: [], seedanceDigests });
		for (const textFrameIssuers of [[], [expandedIssuer]])
			expect(project({ records, textFrameIssuers, seedanceDigests })).toEqual(narrower);
	}
	for (const options of [{ largest: false }, { classes: [] }, { records: { stated: [] } }])
		expect(project(options)).toEqual(project({ ...options, textFrameIssuers: [] }));
	const { allowances } = expandedIssuer;
	for (const invalid of [
		{ ...expandedIssuer, digest: "0".repeat(64) },
		{ ...expandedIssuer, model: "flux-3/text-to-video" as const },
		{ ...expandedIssuer, legacy: true as const },
		{ ...expandedIssuer, allowances: allowances.slice(1) },
		{ ...expandedIssuer, allowances: [...allowances, allowances[0]] },
	]) {
		expect(project({ records, textFrameIssuers: [fixedIssuer, invalid] })).toEqual(fixedOnly);
	}
	expect(project({ records, textFrameIssuers: [fixedIssuer] })).toEqual(fixedOnly);
});

test("expanded and historical stored jobs independently keep their exact three allowances", () => {
	const key = textFrameKey(model);
	for (const [ratio, frame] of Object.entries(textFrameProfiles[model].frames)) {
		const saved = (aspect_ratio: string, digest = expandedDigest) => ({
			...key,
			save_seconds: 15,
			contract: videoJobContract(key, digest, {
				frameCell: { resolution: "1080p", aspect_ratio },
				frameAllowance: frame.id,
			}),
		});
		expect(contractFrameAllowance(saved(ratio))).toBe(frame.id);
		expect(contractFrameAllowance(saved(ratio), [fixedIssuer])).toBeUndefined();
		expect(contractFrameAllowance(saved(ratio === "4:3" ? "3:4" : "4:3"))).toBeUndefined();
		const historical = saved(ratio, fixed.contract);
		expect(contractFrameAllowance(historical, textFrameIssuers)).toBe(frame.id);
		expect(contractFrameAllowance(historical, [expandedIssuer])).toBeUndefined();
	}
});

test("G14c Auto uses its own Linux budgets while preserving the original ceilings", () => {
	const MiB = 1024 * 1024;
	for (const [scenario, auto, original] of [
		["verifier", 128, 128],
		["automaticSave", 320, 288],
		["videoDelivery", 288, 288],
		["mixedDelivery", 1184, 1376],
	] as const) {
		expect(textFrameMeasurementLimits(model, expandedDigest, scenario)).toEqual({
			calibrated: true,
			budgetBytes: auto * MiB,
		});
		expect(textFrameMeasurementLimits(model, fixed.contract, scenario)).toEqual({
			calibrated: true,
			budgetBytes: original * MiB,
		});
	}
});
