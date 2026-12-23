import { expect, test } from "bun:test";
import { c2AutoCalibration } from "../../src/lib/server/providers/poyo/c2-calibration";
import { c2Evidence } from "../../src/lib/server/providers/poyo/c2-evidence";
import {
	c2Admission,
	c2Issuers,
	c2Options,
	c2Selection,
} from "../../src/lib/server/providers/poyo/c2-qualification";
import { currentC2 } from "../../src/lib/server/providers/poyo/video-queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { c2AutoFixture, c2ProductionRows } from "../../tests/fixtures/video/c2-qualification";
import { deriveRows } from "./derive";
import { committedBaseline } from "./drift";
import { sha256 } from "./project";
import { c2AutoEvidence } from "./providers/poyo/text-auto";
import { composerRow } from "./queue";
import { c2AutoRow, queueRow, shippedRow } from "./queue-build";

test("C2 Auto binds both schemas, the two Poyo.ai pages and the maker’s lower tiers", () => {
	const { guides, bounds } = c2AutoEvidence;
	const { pages, catalog, openapi } = committedBaseline();
	const row = deriveRows().find((row) => row.model === "seedance-2.5");
	if (!row?.catalog || !row.rest) throw Error("Missing Seedance 2.5 schemas");
	const entries: { model_id: string; input_schema: unknown }[] = JSON.parse(catalog).entries;
	expect(
		sha256(canonicalJson(entries.find(({ model_id }) => model_id === row.model)?.input_schema)),
	).toBe(row.catalog);
	expect(JSON.parse(openapi).models[row.model]).toMatchObject({ input: row.rest, spec: row.spec });
	for (const field of ["catalog", "rest"])
		for (const digest of [null, "e".repeat(64)])
			expect(c2AutoRow({ row: { ...row, [field]: digest } })).toBeUndefined();

	for (const { url, sha256 } of guides) {
		expect(pages.some((page) => page.url === url && page.sha256 === sha256)).toBeTrue();
	}
	expect(bounds.map(({ tier, edge, area }) => [tier, edge, area])).toEqual([
		["480p", 992, 428544],
		["720p", 1470, 927408],
	]);
});

test("only Auto is withdrawn on loss of its independent evidence or calibration", () => {
	const row = deriveRows().find((row) => row.model === "seedance-2.5");
	if (!row) throw Error("Missing Seedance 2.5");
	const { fixed, held, qualified } = c2ProductionRows();
	const build = (options: Parameters<typeof queueRow>[2]) => {
		const value = queueRow(row, "text-to-video", options);
		if (typeof value === "string") throw Error(value);
		return shippedRow(value);
	};
	const { guides, bounds } = c2AutoEvidence;
	for (const guide of guides) {
		const expected = guide === guides[0] ? held : fixed;
		expect(build({ pages: guides.filter((g) => g !== guide) })).toEqual(expected);
		expect(
			build({ pages: guides.map((g) => (g === guide ? { ...g, sha256: "e".repeat(64) } : g)) }),
		).toEqual(expected);
	}
	for (const bound of bounds)
		for (const changed of [
			bounds.filter((b) => b !== bound),
			bounds.map((b) => (b === bound ? { ...b, edge: b.edge + 1 } : b)),
		])
			expect(build({ records: { bounds: changed } })).toEqual(fixed);
	for (const calibration of [null, { ...c2AutoCalibration, heldDigest: held.contract }]) {
		const qualification = c2Evidence(currentC2.pins.provider, calibration);
		expect(build({ qualification })).toEqual(fixed);
		expect(c2Selection(qualified, qualification, "720p")).toBeNull();
	}
	expect(
		build({ qualification: { ...currentC2, issuers: currentC2.issuers.slice(0, 1) } }),
	).toEqual(held);
	expect(build({ qualification: { ...currentC2, contradiction: "f".repeat(64) } })).toEqual(held);
});

test("production authorizes only the real expanded issuer and preserves the fixed fallback", () => {
	const { held, qualified, qualification, admission } = c2AutoFixture();
	const production = c2ProductionRows();
	expect(c2Selection(held, currentC2, "720p")).toBeNull();
	expect(c2Selection(production.held, currentC2, "720p")?.row).toEqual(production.held);
	expect(createDerivedVideoDraft(held).options).toEqual({
		...c2Options,
		resolution: "720p",
		aspect_ratio: "21:9",
	});
	expect(qualified).toEqual({ ...admission, contract: qualified.contract });
	expect(
		new Set([
			held.contract,
			qualified.contract,
			admission.contract,
			production.held.contract,
			c2Admission.digest,
		]).size,
	).toBe(5);
	expect(c2Issuers.some(({ digest }) => digest === qualified.contract)).toBeFalse();
	expect(c2Selection(qualified, currentC2, "1080p")).toBeNull();
	expect(c2Issuers.some(({ digest }) => digest === admission.contract)).toBeTrue();
	expect(production.qualified).toEqual(admission);
	expect(c2Selection(qualified, qualification, "1080p")?.scope).toBeDefined();
	expect(c2Selection(qualified, qualification, "720p")?.scope).toBeUndefined();
	expect(
		c2Selection(
			qualified,
			{
				...qualification,
				issuers: qualification.issuers.map((issuer) => ({
					...issuer,
					heldDigest: production.held.contract,
				})),
			},
			"1080p",
		),
	).toBeNull();
	expect(c2Selection(production.qualified, qualification, "1080p")).toBeNull();
	expect(c2Selection(production.qualified, currentC2, "1080p")?.scope).toBeDefined();
});

test("the expanded candidate adds two Auto cells without changing the sampled 1080p setting", () => {
	const { fixed: old, qualified } = c2ProductionRows();
	const row = composerRow(qualified);
	const draft = createDerivedVideoDraft(row, "Clouds");
	expect(draft.options).toEqual(c2Options);
	expect(qualified.cells?.offered).toEqual([
		{ aspect_ratio: "auto", resolution: "480p" },
		{ aspect_ratio: "auto", resolution: "720p" },
		...(old.cells?.offered ?? []),
	]);
	const { options, changes } = chooseVideoOption(row, draft.options, "aspect_ratio", "auto");
	expect(options).toEqual({ ...c2Options, aspect_ratio: "auto", resolution: "720p" });
	expect(changes).toEqual([{ wire: "resolution", from: "1080p", to: "720p" }]);
	expect(selectableValue(row, options, "resolution", "1080p")).toBeFalse();
	for (const resolution of ["480p", "720p", "1080p", "4k"]) {
		const auto = { ...draft, options: { ...options, resolution } };
		expect(validateDerivedVideoDraft(row, auto).ok).toBe(["480p", "720p"].includes(resolution));
		expect(validateDerivedVideoDraft(old, auto).ok).toBeFalse();
	}
	for (let duration = 4; duration <= 30; duration++)
		for (const generate_audio of [true, false]) {
			const options = { ...c2Options, duration, generate_audio };
			expect(validateDerivedVideoDraft(row, { ...draft, options }).ok).toBe(
				duration === 4 && !generate_audio,
			);
		}
});
