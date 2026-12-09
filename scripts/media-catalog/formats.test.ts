import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { offeredFormats } from "../../src/lib/shared/media-catalog/formats";
import { poyoFormatRows, poyoOutputFormats } from "../../src/lib/shared/media-catalog/poyo-formats";
import { seedreamRoutes } from "../../src/lib/shared/media-catalog/registry";
import { deriveRows } from "./derive";
import { formatRows, formatsPath, renderFormats } from "./formats";

const committed = readFileSync(formatsPath, "utf8");
const rows = deriveRows();
const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

test("the formats projection reproduces byte for byte, canonical and small", () => {
	expect(renderFormats()).toBe(committed);
	expect(`${canonicalJson(JSON.parse(committed))}\n`).toBe(committed);
	expect(Buffer.byteLength(committed)).toBeLessThan(8 * 1024);
});

test("the browser's formats projection ships only the row its one caller reads", () => {
	// `seedream.ts` reads Seedream 5.5's formats; no other browser code reads this projection.
	const shipped = poyoFormatRows;
	expect(shipped.map(({ model }) => model)).toEqual([seedreamRoutes.poyo.model]);
	expect(shipped[0]).toStrictEqual({
		model: "seedream-5.5",
		output_format: { default: "png", values: ["png", "jpeg"] },
	});
	expect(sha256(JSON.stringify(shipped[0]))).toBe(
		"b05cca34f1914fa87369ee82fed8285f87cd875b49e0c5d03c2b7c36158f0021",
	);
	expect(sha256(readFileSync(formatsPath))).toBe(
		"a7fd1ae0c44ccefcfabd31f72d1631aa495c105ef5714863f5c3e49e271d0db2",
	);
	expect(poyoOutputFormats("seedream-5.5")).toEqual({
		state: "offered",
		values: ["png", "jpeg"],
		preselected: "png",
	});
});

test("every derived row with the option offers its formats from its own row", () => {
	const projected = formatRows(rows);
	const formatsOf = (model: string) => {
		const row = projected.find((entry) => entry.model === model);
		if (!row) throw new Error(`${model} is not a derived image row.`);
		return offeredFormats(row.output_format);
	};
	const offered = (values: string[], preselected: string) => ({
		state: "offered" as const,
		values,
		preselected,
	});
	expect(formatsOf("seedream-5.5")).toEqual(offered(["png", "jpeg"], "png"));
	expect(formatsOf("seedream-5.0-pro")).toEqual(offered(["jpeg", "png"], "jpeg"));
	expect(formatsOf("flux-kontext-pro")).toEqual(offered(["png", "jpg"], "png"));
	expect(formatsOf("flux-3-klein")).toEqual(offered(["jpeg", "png", "webp"], "png"));
	const values = (model: string) => {
		const formats = formatsOf(model);
		return formats.state === "offered" ? formats.values : [];
	};
	// No resolved default: the composer preselects the first offered format and sends it.
	for (const model of [
		"seedream-5.0-flash",
		"seedream-5.0-flash-edit",
		"flux-kontext-max",
		"flux-kontext-max-edit",
		"flux-kontext-pro",
		"flux-kontext-pro-edit",
	])
		expect(Object.keys(projected.find((row) => row.model === model)?.output_format ?? {})).toEqual([
			"values",
		]);
	expect(formatsOf("seedream-5.0-flash")).toMatchObject({ preselected: "jpeg" });
	// The spec's recount found sixteen rows offering WebP. Nano Banana 2 New and its edit no
	// longer offer formats: their schema says "Nano Banana 2 Official only" (G4 exclusions).
	expect(projected.filter((row) => values(row.model).includes("webp"))).toHaveLength(14);
	expect(values("nano-banana-2-official")).toEqual(["png", "jpg", "jpeg", "webp"]);
	expect(formatsOf("nano-banana-2-new")).toEqual({ state: "none" });
	// The catalog lists gif here and the API schema does not: the shared domain never has it.
	expect(values("gpt-image-2.6-flare")).toEqual(["png", "jpeg", "webp"]);
	for (const row of projected) {
		const formats = formatsOf(row.model);
		if (!("output_format" in row)) expect(formats).toEqual({ state: "none" });
		else expect(formats).toMatchObject({ state: "offered" });
		expect(values(row.model)).not.toContain("gif");
	}
	// Z-Image has no output format option: it may return any type, and Review expects any.
	expect(formatsOf("z-image")).toEqual({ state: "none" });
	expect(() => formatsOf("not-a-derived-model")).toThrow();
});

test("every derived image row is listed once with its schema's output formats and resolved default", () => {
	const images = rows.filter((row) => row.media === "image");
	const projected = formatRows(rows);
	expect(projected.map(({ model }) => model)).toEqual(images.map(({ model }) => model));
	for (const row of images) {
		const option = row.options.find(({ field }) => field === "output_format");
		const entry = projected.find(({ model }) => model === row.model);
		if (!option) {
			expect(entry).toEqual({ model: row.model });
			continue;
		}
		expect(entry?.output_format).toEqual({
			values: option.domain.values as string[],
			...(option.default.state === "resolved" && { default: option.default.value as string }),
		});
	}
	// 36 rows document the option; Nano Banana 2, 2 New and their edits drop it under the
	// reviewed "Pro only" and "Official only" exclusions.
	expect(projected.filter((entry) => entry.output_format)).toHaveLength(32);
	for (const model of [
		"nano-banana-2",
		"nano-banana-2-edit",
		"nano-banana-2-new",
		"nano-banana-2-new-edit",
	])
		expect(projected.find((entry) => entry.model === model)).toEqual({ model });
});

test("an output format with a gap is recorded as pending with its reason, never thrown", () => {
	const [row] = rows.filter((candidate) => candidate.model === "seedream-5.5");
	const gapped = {
		...row,
		options: row.options.map((option) =>
			option.field === "output_format"
				? { ...option, gap: { state: "pending" as const, reason: "fixture" } }
				: option,
		),
	};
	expect(formatRows([gapped])).toEqual([
		{ model: "seedream-5.5", output_format: { pending: "fixture" } },
	]);
});
