import { expect, test } from "bun:test";
import { standardTextBounds } from "../../src/lib/server/providers/poyo/catalog/frames/seedance2-text";
import { textFrameIssuers } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { textFrameProfiles } from "../../src/lib/server/providers/poyo/text-frame-qualification";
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
import { standardAutoFixture } from "../../tests/fixtures/video/text-frame-candidate";
import { textFrameKey } from "../../tests/fixtures/video/text-frame-cases";
import { textFrameMeasurementLimits } from "../gallery/text-frame-measurement";
import { deriveRows } from "./derive";
import { committedBaseline } from "./drift";
import { seedance2TextSources } from "./providers/poyo/text-auto";
import { composerRow } from "./queue";
import { standardAutoCandidate } from "./standard-text-auto";

const model = "seedance-2";

test("G14c Auto adds only the two lower tiers while retaining all six fixed 1080p choices", () => {
	const { row: expanded, issuer } = standardAutoFixture();
	const fixed = videoQueueRowFor(textFrameKey(model));
	if (!fixed?.cells) throw Error("Missing Seedance 2 rows");
	const auto = [
		{ aspect_ratio: "auto", resolution: "480p" },
		{ aspect_ratio: "auto", resolution: "720p" },
	];
	expect(expanded.cells?.offered).toEqual([...auto, ...fixed.cells.offered]);
	expect(expanded).toEqual({
		...fixed,
		contract: expanded.contract,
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
	expect(textFrameIssuers.some(({ digest }) => digest === expanded.contract)).toBeFalse();
	expect(issuer.allowances).toEqual([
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

test("Run again on the production row drops a saved Auto choice while keeping its tier", () => {
	for (const resolution of ["480p", "720p", "1080p"]) {
		const options = { resolution, aspect_ratio: "auto", duration: 4, generate_audio: false };
		const restored = videoPrefill(
			{ v: 1, provider: "poyo", model, operation: "text-to-video", options, text: {} },
			"Morning mist",
		);
		expect(restored.options).toEqual({ ...options, aspect_ratio: "1:1" });
		expect(restored.message).toContain("changed back to their defaults");
	}
});

test("G14c Auto requires both input pins, all three watched pages and both bounds", () => {
	const source = deriveRows().find((row) => row.model === model);
	if (!source) throw Error("Missing Seedance 2 derivation");
	const { guides } = seedance2TextSources;
	expect(standardAutoCandidate(source, committedBaseline().pages)?.contract).toBe(
		standardAutoFixture().row.contract,
	);
	for (const field of ["catalog", "rest"])
		for (const digest of [null, "0".repeat(64)])
			expect(standardAutoCandidate({ ...source, [field]: digest })).toBeUndefined();
	for (const guide of guides) {
		expect(
			standardAutoCandidate(
				source,
				guides.filter((g) => g !== guide),
			),
		).toBeUndefined();
		expect(
			standardAutoCandidate(
				source,
				guides.map((g) => (g === guide ? { ...g, sha256: "f".repeat(64) } : g)),
			),
		).toBeUndefined();
	}
	expect(standardTextBounds.map(({ tier, edge, area }) => [tier, edge, area])).toEqual([
		["480p", 992, 428544],
		["720p", 1470, 927408],
	]);
	for (const bound of standardTextBounds) {
		expect(
			standardAutoCandidate(
				source,
				guides,
				standardTextBounds.filter((b) => b !== bound),
			),
		).toBeUndefined();
		expect(
			standardAutoCandidate(
				source,
				guides,
				standardTextBounds.map((b) => (b === bound ? { ...b, area: b.area + 1 } : b)),
			),
		).toBeUndefined();
	}
});

test("only the fixture can grant the expanded digest its three exact stored allowances", () => {
	const { row, issuer } = standardAutoFixture();
	const key = textFrameKey(model);
	const previous = videoQueueRowFor(row.key);
	if (!previous?.contract) throw Error("Missing prior issuance");
	for (const [ratio, frame] of Object.entries(textFrameProfiles[model].frames)) {
		const saved = (aspect_ratio: string, digest = issuer.digest) => ({
			...key,
			save_seconds: 15,
			contract: videoJobContract(key, digest, {
				frameCell: { resolution: "1080p", aspect_ratio },
				frameAllowance: frame.id,
			}),
		});
		expect(contractFrameAllowance(saved(ratio))).toBeUndefined();
		expect(contractFrameAllowance(saved(ratio), [issuer])).toBe(frame.id);
		expect(
			contractFrameAllowance(saved(ratio === "4:3" ? "3:4" : "4:3"), [issuer]),
		).toBeUndefined();
		const historical = saved(ratio, previous.contract);
		expect(contractFrameAllowance(historical, [...textFrameIssuers, issuer])).toBe(frame.id);
	}
});

test("G14c Auto retains the verifier cap without borrowing the fixed row's calibration", () => {
	const { issuer } = standardAutoFixture();
	const fixed = videoQueueRowFor(textFrameKey(model));
	if (!fixed?.contract) throw Error("Missing Seedance 2 production contract");
	for (const scenario of ["automaticSave", "videoDelivery", "mixedDelivery", "verifier"] as const) {
		expect(textFrameMeasurementLimits(model, issuer.digest, scenario)).toEqual({
			calibrated: false,
			budgetBytes: scenario === "verifier" ? 128 * 1024 * 1024 : null,
		});
		expect(textFrameMeasurementLimits(model, fixed.contract, scenario).calibrated).toBeTrue();
	}
});
