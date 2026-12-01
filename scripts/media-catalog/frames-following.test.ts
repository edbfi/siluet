// G8: the input-following frame rows queue with their records, each record's quote bound where it
// stands, within each tier's shape bound. T5: the rows without a ratio.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inputFollowing } from "../../src/lib/shared/video-studio/frames";
import { coverage } from "./coverage";
import { deriveRows, pinned } from "./derive";
import { pickerRows } from "./picker";
import { composerRow, queuePath, queueProjection, videoComposerPath } from "./queue";
import { rowSchemas } from "./queue-build";
import pageReviews from "./sources/page-reviews.json";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const ff = "first-frame-to-video";
const flf = "first-and-last-frame-to-video";
const queued = queueProjection(rows).rows;
const frameRow = (model: string, operation: string) => {
	const found = queued.find(({ key }) => key.model === model && key.operation === operation);
	if (!found) throw new Error(`${model} ${operation} does not queue.`);
	return found;
};

describe("each input-following record is bound where its quote stands", () => {
	test("a page record's quote stands in its page review at the pinned digest; a schema record's in its field", () => {
		for (const record of inputFollowing) {
			const { source } = record;
			if (source.kind === "page") {
				const page = pageReviews.pages.find((entry) => entry.url === source.url) as
					| { sha256: string; following?: Record<string, string> }
					| undefined;
				expect([record.model, page?.sha256]).toEqual([record.model, source.sha256]);
				expect(page?.following?.[record.model]).toContain(source.quote);
			} else {
				const schemas = rowSchemas(row(record.model));
				const schema = source.source === "catalog" ? schemas.catalog : schemas.rest;
				expect([record.model, schema?.sha256]).toEqual([record.model, source.sha256]);
				const properties = (schema?.schema.properties ?? {}) as Record<
					string,
					{ description?: string }
				>;
				const description = properties[source.field]?.description;
				expect(description).toContain(source.quote);
			}
			if (record.auto) {
				const schemas = rowSchemas(row(record.model));
				const declared = schemas.catalog.schema.properties as Record<
					string,
					{ description?: string }
				>;
				expect(declared.aspect_ratio?.description).toContain(record.auto);
			}
		}
		// Each page a record cites is watched by drift through page-reviews.json.
		const watched = new Set(Object.keys(pinned.pages ?? {}));
		for (const { source } of inputFollowing)
			if (source.kind === "page") expect(watched.has(source.url)).toBe(true);
	});
});

describe("T5: the input-following rows without a ratio", () => {
	test("exactly these six keys queue beside H3 Max's two, each on its in-bound tiers", () => {
		const frames = queued.filter(
			({ key }) =>
				key.operation !== "text-to-video" &&
				!key.operation.endsWith("-edit") &&
				key.operation !== "text-to-image" &&
				key.operation !== "image-background-removal",
		);
		expect(frames.map(({ key }) => `${key.model} ${key.operation}`)).toEqual([
			`h3-max ${ff}`,
			`h3-max ${flf}`,
			`h3-max-turbo ${ff}`,
			`h3-max-turbo ${flf}`,
			`kling-4.0-flash ${ff}`,
			`pixverse-v6-max ${ff}`,
			`seedance-2.5-flash ${ff}`,
			`seedance-2.5-flash ${flf}`,
		]);
		const offered = (model: string, operation: string) =>
			frameRow(model, operation).cells?.offered.map((cell) => cell.resolution);
		expect(offered("h3-max-turbo", ff)).toEqual(["480p", "768p"]);
		expect(offered("pixverse-v6-max", ff)).toEqual(["360p", "540p", "720p"]);
		expect(offered("kling-4.0-flash", ff)).toEqual(["720p"]);
		expect(offered("seedance-2.5-flash", flf)).toEqual(["480p", "720p"]);
		// 1080p is held on each row that documents it.
		for (const [model, operation] of [
			["h3-max-turbo", ff],
			["pixverse-v6-max", ff],
		])
			expect(frameRow(model, operation).cells?.held.map(({ cell }) => cell.resolution)).toEqual([
				"1080p",
			]);
		for (const entry of frames) expect(entry.following).toBe(true);
		const pixverse = pickerRows(rows).find((entry) => entry.model === "pixverse-v6-max");
		expect(pixverse?.queue).toEqual(["text-to-video", ff]);
	});

	test("the three closed-absent rows queue only after the D4 acknowledgement", () => {
		for (const model of ["pixverse-v6-max", "kling-4.0-flash", "seedance-2.5-flash"])
			expect(frameRow(model, ff).d4.d4).toBe("closed-absent");
		expect(frameRow("h3-max-turbo", ff).d4.d4).toBe("declared");
	});

	test("PixVerse's first frame takes 2,048 characters, its text-to-video 5,000", () => {
		expect(frameRow("pixverse-v6-max", ff).prompt).toMatchObject({
			max: 2048,
			maxBytes: 8192,
			documented: true,
		});
		expect(frameRow("pixverse-v6-max", "text-to-video").prompt).toMatchObject({ max: 5000 });
	});

	test("Kling 4.0 Flash's first-frame prompt is optional; LTX and text-to-video keep theirs required", () => {
		expect(frameRow("kling-4.0-flash", ff).prompt.optional).toBe(true);
		expect(frameRow("kling-4.0-flash", "text-to-video").prompt.optional).toBeUndefined();
		for (const model of ["h3-max-turbo", "pixverse-v6-max", "seedance-2.5-flash"])
			expect(frameRow(model, ff).prompt.optional).toBeUndefined();
	});

	test("single values are sent fixed: Seedance's auto and Kling's 720p, which the browser's cells omit", () => {
		const seedance = frameRow("seedance-2.5-flash", flf);
		expect(seedance.fixed).toEqual({ aspect_ratio: "auto" });
		expect(seedance.cells?.fields).toEqual(["aspect_ratio", "resolution"]);
		expect(composerRow(seedance as never).cells).toEqual({
			fields: ["resolution"],
			offered: [{ resolution: "480p" }, { resolution: "720p" }],
		});
		const kling = frameRow("kling-4.0-flash", ff);
		expect(kling.fixed).toEqual({ resolution: "720p" });
		expect(kling.fields.map(({ wire }) => wire)).toEqual(["duration"]);
		expect(kling.cells?.fields).toEqual(["resolution"]);
		expect(composerRow(kling as never).cells).toBeUndefined();
	});

	test("the five shipped single-value rows and the 25 text rows keep their projections and digests", () => {
		// No text-to-video or image row carries a fixed value from G8.
		for (const entry of queued.filter(({ key }) => key.operation === "text-to-video"))
			expect([entry.key.model, entry.fixed]).toEqual([entry.key.model, undefined]);
		const composer = JSON.parse(readFileSync(videoComposerPath, "utf8")) as {
			rows: {
				key: { model: string; operation: string };
				fields: { wire: string; values?: unknown[] }[];
			}[];
		};
		const kling = composer.rows.find(
			({ key }) => key.model === "kling-4.0-flash" && key.operation === "text-to-video",
		);
		expect(kling?.fields.find(({ wire }) => wire === "resolution")?.values).toEqual(["720p"]);
		// The image projection is unchanged since main (`ideogram-v4.6-edit` keeps its one-value enum).
		expect(createHash("sha256").update(readFileSync(queuePath)).digest("hex")).toBe(
			"34b4c3d065319971638575327e72331068ab414f5a44cb23d2f07a6351893646",
		);
	});

	test("T5's figure: 1,846", () => {
		expect(coverage({ rows }).tagBlocking).toBe(1846);
	});
});
