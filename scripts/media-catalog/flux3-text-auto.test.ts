import { expect, test } from "bun:test";
import {
	flux3TextBounds,
	flux3TextSources,
} from "../../src/lib/server/providers/poyo/catalog/frames/flux3-text";
import {
	g14cTextFrameIssuers,
	textFrameIssuer,
} from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { textFrameProfiles } from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import {
	contractFrameAllowance,
	videoJobContract,
} from "../../src/lib/server/services/queue/contract";
import { documentedFrame } from "../../src/lib/server/services/queue/derived-video/review/poyo/frames";
import { flux3AutoDigest } from "../../tests/fixtures/video/flux3-auto";
import { flux3AutoFixture } from "../../tests/fixtures/video/text-frame-candidate";
import { textFrameKey } from "../../tests/fixtures/video/text-frame-cases";
import { textFrameMeasurementLimits } from "../gallery/text-frame-measurement";
import { deriveRows } from "./derive";
import { committedBaseline } from "./drift";
import { flux3AutoCandidate, queueRow, shippedRow, textFrameCandidate } from "./queue-build";

const model = "flux-3/text-to-video";
const source = deriveRows().find((row) => row.model === model);
if (!source) throw Error("Missing FLUX 3 text derivation");
const fixed = textFrameCandidate(source);
if (!fixed?.cells) throw Error("Missing FLUX 3 fixed row");

test("G14c measures FLUX 3 Auto only at 720p without losing any fixed choice or issuing it in production", () => {
	const expanded = flux3AutoCandidate(source);
	if (!fixed.cells || !expanded?.cells) throw Error("Missing FLUX 3 Auto candidate");
	expect(fixed.contract).toBe("0114e7dd5a100be5ee65b6aefe5ad0bb7d49849ec26823d702ec5edcbf9f1423");
	const live = videoQueueRowFor(textFrameKey(model));
	if (!live) throw Error("Missing live FLUX 3 row");
	expect(shippedRow(fixed)).toEqual(live);
	expect(g14cTextFrameIssuers).toContainEqual(textFrameIssuer(model, fixed.contract));
	expect(g14cTextFrameIssuers).not.toContainEqual(textFrameIssuer(model, expanded.contract));
	expect(fixed.cells.offered).toHaveLength(14);
	expect(expanded).toEqual({
		...fixed,
		contract: flux3AutoDigest,
		cells: {
			...fixed.cells,
			offered: [{ aspect_ratio: "auto", resolution: "720p" }, ...fixed.cells.offered],
			held: [fixed.cells.held[1]],
		},
	});
	expect(expanded.cells.held.map(({ cell }) => cell)).toEqual([
		{ aspect_ratio: "auto", resolution: "1080p" },
	]);
});

test("FLUX 3 Auto depends on both schemas, the exact manual and all four guide pins", () => {
	const { guides } = flux3TextSources;
	expect(flux3AutoCandidate(source, committedBaseline().pages)?.contract).toBe(flux3AutoDigest);
	expect(flux3AutoCandidate({ ...source, spec: null })).toBeUndefined();
	const changed = { "/api-manual/video-series/flux-3.json": "0".repeat(64) };
	expect(flux3AutoCandidate(source, guides, flux3TextBounds, {})).toBeUndefined();
	expect(flux3AutoCandidate(source, guides, flux3TextBounds, changed)).toBeUndefined();
	for (const field of ["catalog", "rest"]) {
		for (const value of [null, "0".repeat(64)])
			expect(flux3AutoCandidate({ ...source, [field]: value })).toBeUndefined();
	}
	for (const guide of guides) {
		expect(
			flux3AutoCandidate(
				source,
				guides.filter((g) => g !== guide),
			),
		).toBeUndefined();
		expect(
			flux3AutoCandidate(
				source,
				guides.map((g) => (g === guide ? { ...g, sha256: "f".repeat(64) } : g)),
			),
		).toBeUndefined();
	}
	expect(flux3TextBounds.map(({ tier, edge, area }) => [tier, edge, area])).toEqual([
		["720p", 1440, 921600],
	]);
	expect(flux3AutoCandidate(source, guides, [])).toBeUndefined();
	expect(
		flux3AutoCandidate(source, guides, [{ ...flux3TextBounds[0], area: 921601 }]),
	).toBeUndefined();
});

test("only the unissued FLUX 3 candidate can run without calibrated peaks and the verifier stays capped", () => {
	for (const scenario of ["verifier", "automaticSave", "videoDelivery", "mixedDelivery"] as const) {
		expect(textFrameMeasurementLimits(model, flux3AutoDigest, scenario)).toEqual({
			calibrated: false,
			budgetBytes: scenario === "verifier" ? 128 * 1024 * 1024 : null,
		});
		expect(() => textFrameMeasurementLimits(model, "0".repeat(64), scenario)).toThrow(
			"Missing G14c calibration",
		);
		expect(() => textFrameMeasurementLimits("seedance-2", flux3AutoDigest, scenario)).toThrow(
			"Missing G14c calibration",
		);
	}
});

test("FLUX 3 fixture and production issuers accept only their own four fixed exceptions", () => {
	const { row, issuer } = flux3AutoFixture();
	const key = textFrameKey(model);
	for (const [aspect_ratio, frame] of Object.entries(textFrameProfiles[model].frames)) {
		const saved = (digest: string) => ({
			...key,
			save_seconds: 20,
			contract: videoJobContract(key, digest, {
				frameCell: { resolution: "1080p", aspect_ratio },
				frameAllowance: frame.id,
			}),
		});
		expect(contractFrameAllowance(saved(fixed.contract))).toBe(frame.id);
		expect(contractFrameAllowance(saved(fixed.contract), [issuer])).toBeUndefined();
		expect(contractFrameAllowance(saved(row.contract))).toBeUndefined();
		expect(contractFrameAllowance(saved(row.contract), [issuer])).toBe(frame.id);
		const job = saved(row.contract);
		const contract = JSON.stringify({
			...JSON.parse(job.contract),
			frameCell: { resolution: "720p", aspect_ratio: "auto" },
		});
		expect(contractFrameAllowance({ ...job, contract }, [issuer])).toBeUndefined();
	}
});

test("FLUX 3 Auto bounds cannot enter fixed derivations or restore Auto after withdrawal", () => {
	const records = { bounds: flux3TextBounds };
	expect(textFrameCandidate(source, records)?.contract).toBe(fixed.contract);
	expect(queueRow(source, "text-to-video", { records })).toEqual(fixed);
	const rerouted = { ...source, route: "POST /changed" };
	expect(queueRow(rerouted, "text-to-video", { records })).toEqual(
		queueRow(rerouted, "text-to-video"),
	);
	expect(queueRow(source, "text-to-video", { records, textFrameIssuers: [] })).toEqual(
		queueRow(source, "text-to-video", { textFrameIssuers: [] }),
	);
});

test("FLUX 3 Auto Review discloses the inferred HD limits and charge risk", () => {
	const { row } = flux3AutoFixture();
	const note = documentedFrame(row, { resolution: "720p", aspect_ratio: "auto" });
	expect(note).toContain("assumes 720p means HD");
	expect(note).toContain("the prompt selects one of eight sizes listed by Black Forest Labs");
	expect(note).toContain("1,440 px per edge and 921,600 pixels in total");
	expect(note).toContain("A clip outside Gallery's limits is still charged");
});
