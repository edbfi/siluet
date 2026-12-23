import { expect, test } from "bun:test";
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
import { c2AutoEvidence, c2AutoRow } from "./c2-auto";
import { deriveRows } from "./derive";
import { committedBaseline } from "./drift";
import { sha256 } from "./project";
import { composerRow } from "./queue";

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
		expect(c2AutoRow({ row, pages: guides.filter((g) => g.url !== url) })).toBeUndefined();
		expect(
			c2AutoRow({
				row,
				pages: guides.map((g) => (g.url === url ? { ...g, sha256: "f".repeat(64) } : g)),
			}),
		).toBeUndefined();
	}
	expect(bounds.map(({ tier, edge, area }) => [tier, edge, area])).toEqual([
		["480p", 992, 428544],
		["720p", 1470, 927408],
	]);
	for (const bound of bounds) {
		expect(c2AutoRow({ row, bounds: bounds.filter((b) => b !== bound) })).toBeUndefined();
		expect(
			c2AutoRow({ row, bounds: bounds.map((b) => (b === bound ? { ...b, edge: b.edge + 1 } : b)) }),
		).toBeUndefined();
	}
});

test("only the isolated C2 fixture can authorize its expanded row", () => {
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
	for (const candidate of [qualified, admission]) {
		expect(c2Issuers.some(({ digest }) => digest === candidate.contract)).toBeFalse();
		expect(c2Selection(candidate, currentC2, "1080p")).toBeNull();
	}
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
	const { qualified } = c2AutoFixture();
	const old = c2ProductionRows().qualified;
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
