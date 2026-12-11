import { expect, test } from "bun:test";
import {
	historicalSeedanceIssuers,
	textFrameBudgets,
	textFrameIssuer,
} from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { textFrameEvidence } from "../../src/lib/server/providers/poyo/text-frame-evidence";
import { textFrameProfiles } from "../../src/lib/server/providers/poyo/text-frame-qualification";
import {
	contractFrameAllowance,
	videoJobContract,
} from "../../src/lib/server/services/queue/contract";
import { videoQueueOperations } from "../../src/lib/shared/media-catalog/queue-row";
import { createDerivedVideoDraft } from "../../src/lib/shared/video-studio/derived-video";
import {
	textFrameCases,
	textFrameKey,
	textFrameModels,
} from "../../tests/fixtures/video/text-frame-cases";
import { contractOptions, coverage } from "./coverage";
import { deriveRows } from "./derive";
import { committedBaseline, mirrorPath, quoteProblems } from "./drift";
import { queueRow, textFrameCandidate } from "./queue-build";

const rows = deriveRows();
const projected = textFrameModels.map((model) => {
	const row = rows.find((row) => row.model === model);
	if (!row) throw new Error(`Missing model ${model}.`);
	const candidate = textFrameCandidate(row);
	if (!candidate) throw new Error(`Missing candidate ${model}.`);
	const issuer = textFrameIssuer(model, candidate.contract);
	const held = queueRow(row, "text-to-video", { textFrameIssuers: [] });
	if (typeof held === "string") throw new Error(held);
	return { model, row, candidate, issuer, held };
});

test("G14c opens precisely five text cells and preserves every other coverage obligation", () => {
	const issuers = projected.map(({ issuer }) => issuer);
	for (const { row, model, candidate, held } of projected) {
		const opened = queueRow(row, "text-to-video", { textFrameIssuers: issuers });
		expect(opened).toEqual(candidate);
		expect(
			queueRow({ ...row, basis: "a".repeat(64) }, "text-to-video", { textFrameIssuers: issuers }),
		).not.toEqual(candidate);
		const expected = [17, 18, 11, 10];
		const [before, after, beforeHolds, afterHolds] =
			model === "seedance-2" ? expected : [10, 14, 6, 2];
		expect(held.cells?.offered.length).toBe(before);
		expect(candidate.cells?.offered.length).toBe(after);
		expect(held.cells?.held.length).toBe(beforeHolds);
		expect(candidate.cells?.held.length).toBe(afterHolds);
		const newCells = candidate.cells?.offered.filter(
			(cell) =>
				!held.cells?.offered.some(
					(other) =>
						other.aspect_ratio === cell.aspect_ratio && other.resolution === cell.resolution,
				),
		);
		expect(newCells).toEqual(
			textFrameCases
				.filter((entry) => entry.model === model && !entry.historical)
				.map(({ ratio }) => ({ aspect_ratio: ratio, resolution: "1080p" })),
		);
		const defaults = createDerivedVideoDraft({ ...candidate, key: textFrameKey(model) }).options;
		expect(defaults).toEqual(
			model === "seedance-2"
				? { aspect_ratio: "1:1", resolution: "1080p", duration: 4, generate_audio: false }
				: { aspect_ratio: "21:9", resolution: "1080p", duration: 5, sound: true },
		);
	}
	for (const row of rows)
		for (const operation of videoQueueOperations) {
			if (
				operation !== "text-to-video" &&
				row.operations.includes(operation) &&
				Object.hasOwn(textFrameProfiles, row.model)
			)
				expect(queueRow(row, operation, { textFrameIssuers: issuers })).toEqual(
					queueRow(row, operation, { textFrameIssuers: [] }),
				);
		}
	const contract = contractOptions(rows);
	const withCells = (opened: boolean) =>
		contract.map((entry) => {
			const matching = projected.find(
				({ candidate }) =>
					candidate.key.model === entry.key.model &&
					entry.key.provider === "poyo" &&
					entry.key.operation === "text-to-video",
			);
			return matching
				? { ...entry, cells: (opened ? matching.candidate : matching.held).cells }
				: entry;
		});
	const before = coverage({ rows, contract: withCells(false) });
	const after = coverage({ rows, contract: withCells(true) });
	expect(after.tag).toEqual(before.tag);
	const removed = textFrameCases.filter(({ historical }) => !historical);
	expect(after.items).toEqual(
		before.items.filter(
			(item) =>
				!removed.some(
					({ model, ratio }) =>
						item.model === model &&
						item.provider === "poyo" &&
						item.operation === "text-to-video" &&
						item.envelope &&
						item.values === `"${ratio}" × "1080p"`,
				),
		),
	);
	expect(before.items.length - after.items.length).toBe(5);
});

test("only a matching issued digest and wire cell give a stored job an exception", () => {
	const history = historicalSeedanceIssuers();
	for (const { model, candidate, issuer } of projected) {
		const key = textFrameKey(model);
		const seconds = textFrameProfiles[model].seconds;
		for (const [ratio, frame] of Object.entries(textFrameProfiles[model].frames)) {
			const frameCell = { resolution: "1080p" as const, aspect_ratio: ratio };
			const job = {
				...key,
				save_seconds: seconds,
				contract: videoJobContract(key, candidate.contract, {
					frameCell,
					frameAllowance: frame.id,
				}),
			};
			const saved = JSON.parse(job.contract);
			const authorized = [...history, issuer];
			expect(contractFrameAllowance(job, authorized)).toBe(frame.id);
			for (const contract of [
				{ ...saved, frameCell: undefined },
				{ ...saved, frameCell: { ...frameCell, aspect_ratio: "1:1" } },
				{ ...saved, frameAllowance: "h3-max-1080p-21x9-v1" },
				{
					...saved,
					frameAllowance: Object.values(textFrameProfiles[model].frames).find(
						(other) => other.id !== frame.id,
					)?.id,
				},
				{ ...saved, operationKey: { ...key, model: "seedance-2-fast" } },
				{ ...saved, operationKey: { ...key, operation: "first-frame-to-video" } },
				{ ...saved, rowDigest: null },
			])
				expect(
					contractFrameAllowance({ ...job, contract: JSON.stringify(contract) }, authorized),
				).toBeUndefined();
			expect(contractFrameAllowance(job, history)).toBeUndefined();
			expect(contractFrameAllowance({ ...job, save_seconds: null }, authorized)).toBeUndefined();
		}
	}
	const key = textFrameKey("seedance-2");
	for (const { digest } of history) {
		const job = { ...key, save_seconds: 15 };
		const old = videoJobContract(key, digest, { frameAllowance: "seedance-2-1080p-4x3-v1" });
		const forged = videoJobContract(key, digest, {
			frameAllowance: "seedance-2-1080p-21x9-v1",
			frameCell: { resolution: "1080p", aspect_ratio: "21:9" },
		});
		expect(contractFrameAllowance({ ...job, contract: old })).toBe("seedance-2-1080p-4x3-v1");
		expect(contractFrameAllowance({ ...job, contract: forged })).toBeUndefined();
	}
});

test("arm64 controls derive independent budgets, and missing or oversized verifier measurements fail", () => {
	const MiB = 1024 * 1024;
	const peaks = { linuxArm64: 65 * MiB, macOSArm64: 38 * MiB };
	const calibration = {
		model: "seedance-2",
		digest: "a".repeat(64),
		allowances: textFrameIssuer("seedance-2", "a".repeat(64)).allowances,
		verifier: peaks,
		automaticSave: { ...peaks, macOSArm64: 100 * MiB },
		videoDelivery: { linuxArm64: 50 * MiB, macOSArm64: 40 * MiB },
		mixedDelivery: { linuxArm64: 520 * MiB, macOSArm64: 530 * MiB },
	} as const;
	for (const allowances of [
		[],
		calibration.allowances.slice(0, -1),
		calibration.allowances.map(() => calibration.allowances[0]),
		textFrameIssuer("flux-3/text-to-video", calibration.digest).allowances.slice(0, 3),
	])
		expect(() => textFrameBudgets({ ...calibration, allowances })).toThrow("allowance scope");
	expect(textFrameBudgets(calibration)).toEqual({
		verifier: 128 * MiB,
		automaticSave: 160 * MiB,
		videoDelivery: 96 * MiB,
		mixedDelivery: 800 * MiB,
	});
	expect(() =>
		textFrameBudgets({ ...calibration, verifier: { ...peaks, linuxArm64: 86 * MiB } }),
	).toThrow("128 MiB");
	expect(() =>
		textFrameBudgets({ ...calibration, mixedDelivery: { ...peaks, macOSArm64: 0 } }),
	).toThrow("arm64");
});

test("drift watches the candidate pages and detects changes in the exact BytePlus table rows", () => {
	expect(() => mirrorPath("https://docs.bfl.ml/other")).toThrow("Refusing unsafe page URL");
	const { pages } = committedBaseline();
	for (const [model, { poyo, vendor }] of Object.entries(textFrameEvidence)) {
		expect(pages.find(({ url }) => url === poyo.url)?.sha256).toBe(poyo.sha256);
		for (const source of vendor) {
			const watched = pages.find(
				({ url, note }) => url === source.url && note === `G14c text frame qualification: ${model}`,
			);
			expect(mirrorPath(source.url)).toStartWith("pages/");
			if ("escapedRow" in source && watched?.quoted) {
				const [section] = watched.quoted.sections ?? [];
				if (!section?.within) throw new Error("Missing table scope.");
				const row = `${section.within.from} ${source.escapedRow}${section.within.to}`;
				expect(quoteProblems(row, watched.quoted)).toEqual([]);
				const mutated = row.replace(/1080p/, "1081p");
				expect(quoteProblems(mutated, watched.quoted)).not.toEqual([]);
			} else expect(watched?.sha256).toBe(source.sha256);
		}
	}
});
