import { describe, expect, test } from "bun:test";
import catalog from "../../../../../../../scripts/media-catalog/sources/poyo-51e1b35.json";
import openapi from "../../../../../../../scripts/media-catalog/sources/poyo-openapi-2026-12-22.json";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import type { ImageQueueRow, QueueRow } from "../../../../../shared/media-catalog/queue-row";
import {
	boundRules,
	type ReviewedRule,
	type RowSchemas,
	type Schema,
	uncovered,
	validateBody,
} from "../../../../../shared/media-catalog/schema";
import { happyHorsePromptLimit } from "../../../../../shared/video-studio/prompt-limit";
import { reviewedRules } from "../rules";
import { dispositionBilling, videoDispositions } from "./dispositions";
import { ltxDurationProblem, videoRules } from "./rules";

const sha = async (value: unknown) =>
	new Bun.CryptoHasher("sha256").update(canonicalJson(value)).digest("hex");
const entry = (model: string) => {
	const found = catalog.entries.find((candidate) => candidate.model_id === model);
	if (!found) throw new Error(model);
	return found;
};
async function schemasOf(model: string): Promise<RowSchemas> {
	const input = entry(model).input_schema as Schema;
	const api = (openapi.models as Record<string, { input: string }>)[model];
	return {
		catalog: { schema: input, sha256: await sha(input) },
		rest: api
			? { schema: (openapi.schemas as Record<string, Schema>)[api.input], sha256: api.input }
			: null,
	};
}
const validate = async (
	model: string,
	body: Record<string, unknown>,
	operation = "text-to-video",
) =>
	validateBody(await schemasOf(model), body, reviewedRules, {
		model,
		operation,
		dispositions: videoDispositions,
	});

describe("rule domains and scoping", () => {
	test("models binds each hash sibling by name, and a model missing from it gets none", async () => {
		const pairs = [
			["seedream-4.5", "seedream-4.5-edit"],
			["seedream-5.0-lite", "seedream-5.0-lite-edit"],
			["gpt-image-2", "gpt-image-2-edit"],
			["seedream-4-edit", "seedream-4"],
			["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"],
			["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
			["mai-image-2.6", "mai-image-2.6-flash"],
			["mai-image-2.7", "mai-image-2.7-flash"],
		];
		for (const [model, sibling] of pairs) {
			const schemas = await schemasOf(model);
			for (const side of [schemas.catalog, schemas.rest].filter((s) => !!s)) {
				const source = side === schemas.catalog ? "catalog" : "rest";
				const binding = { sha256: side.sha256, source, rules: reviewedRules } as const;
				const own = boundRules(side.schema, { ...binding, model }).filter(
					(rule) => rule.model === model,
				);
				expect(own.length).toBeGreaterThan(0);
				expect(boundRules(side.schema, { ...binding, model: sibling }).map((r) => r.id)).toEqual(
					own.map((rule) => rule.id),
				);
				const narrowed = own.map((rule): ReviewedRule => ({ ...rule, models: [model] }));
				expect(boundRules(side.schema, { ...binding, rules: narrowed, model: sibling })).toEqual(
					[],
				);
			}
		}
	});
	test("operations keep a rule on a shared hash off a later slice's operation", async () => {
		const schemas = await schemasOf("veo3.1-fast-official");
		const binding = {
			sha256: schemas.catalog.sha256,
			source: "catalog",
			rules: reviewedRules,
			model: "veo3.1-lite-official",
		} as const;
		const ids = (operation: string) =>
			boundRules(schemas.catalog.schema, { ...binding, operation }).map((rule) => rule.id);
		expect(ids("text-to-video")).toContain("veo3.1-lite-official-1080p-duration-catalog");
		expect(ids("first-frame-to-video")).not.toContain(
			"veo3.1-lite-official-1080p-duration-catalog",
		);
	});
	test("each video rule's quote stands where it points, at its bound hash", async () => {
		for (const rule of videoRules) {
			const schemas = await schemasOf(rule.models?.[0] ?? rule.model);
			const side = rule.source === "catalog" ? schemas.catalog : schemas.rest;
			expect(side?.sha256).toBe(rule.schemaSha256);
			const at = rule.quoteAt === undefined ? rule.field : rule.quoteAt;
			const properties = (side?.schema.properties ?? {}) as Record<string, Schema>;
			const description = at === null ? side?.schema.description : properties[at]?.description;
			expect(description).toContain(rule.quote);
		}
	});
});

describe("reviewed video rules", () => {
	test("Kling 2.5 Turbo Pro narrows the optional string only on text and on each reviewed schema", async () => {
		const model = "kling-2.5-turbo-pro";
		const schemas = await schemasOf(model);
		for (const source of ["catalog", "rest"] as const) {
			const side = schemas[source];
			if (!side) throw new Error(source);
			const rules = (operation: string, sha256 = side.sha256) =>
				boundRules(side.schema, { model, operation, sha256, source, rules: videoRules }).filter(
					(rule) => rule.field === "aspect_ratio",
				);
			expect(rules("text-to-video")).toMatchObject([
				{ values: ["16:9", "9:16", "1:1"], preselect: "16:9" },
			]);
			expect(rules("text-to-video", "stale")).toEqual([]);
			for (const op of [
				"first-frame-to-video",
				"last-frame-to-video",
				"first-and-last-frame-to-video",
			])
				expect(rules(op)).toEqual([]);
		}
		const check = (aspect_ratio: unknown) =>
			validate(model, { prompt: "Wave", duration: 5, aspect_ratio });
		for (const value of ["16:9", "9:16", "1:1"]) expect(await check(value)).toEqual([]);
		for (const value of ["4:3", "21:9", "auto", 1, null, ["16:9"]])
			expect(await check(value)).not.toEqual([]);
	});
	test("Veo Official 1080p is 8 s only on veo3.1-lite-official, never on its siblings", async () => {
		const body = (duration: number) => ({
			prompt: "A",
			duration,
			resolution: "1080p",
			aspect_ratio: "16:9",
			enable_safety_checker: false,
		});
		for (const duration of [4, 6])
			expect(await validate("veo3.1-lite-official", body(duration))).not.toEqual([]);
		expect(await validate("veo3.1-lite-official", body(8))).toEqual([]);
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official"])
			for (const resolution of ["720p", "1080p", "4k"])
				expect(await validate(model, { ...body(4), resolution })).toEqual([]);
	});
	test("LTX duration rules are one cross-field rule", async () => {
		const body = (resolution: string, fps: number, duration: number) => ({
			prompt: "A",
			resolution,
			fps,
			duration,
			aspect_ratio: "16:9",
		});
		for (const [resolution, fps, duration] of [
			["1080p", 25, 20],
			["720p", 48, 10],
			["4k", 50, 10],
		] as const) {
			expect(ltxDurationProblem(body(resolution, fps, duration))).toBeNull();
			expect(await validate("ltx-2.5-fast", body(resolution, fps, duration))).toEqual([]);
		}
		for (const [resolution, fps, duration] of [
			["4k", 25, 12],
			["1440p", 24, 12],
			["1080p", 50, 12],
		] as const) {
			expect(ltxDurationProblem(body(resolution, fps, duration))).not.toBeNull();
			expect(await validate("ltx-2.5-fast", body(resolution, fps, duration))).not.toEqual([]);
		}
		expect(entry("ltx-2.5-fast").input_schema.properties.duration?.enum).toEqual([
			6, 8, 10, 12, 14, 16, 18, 20,
		]);
	});
	test("happy-horse allows 2,500 code points with a Han character and 5,000 without", async () => {
		expect(happyHorsePromptLimit("猫".repeat(2501))).toBe(2500);
		expect(await validate("happy-horse", { prompt: `猫${"a".repeat(2500)}` })).not.toEqual([]);
		expect(await validate("happy-horse", { prompt: "a".repeat(5000) })).toEqual([]);
	});
	test("seedance-2 and -fast take integer durations from 4 to 15 on text", async () => {
		for (const model of ["seedance-2", "seedance-2-fast"]) {
			const body = { prompt: "AAA", resolution: "720p" };
			expect(await validate(model, { ...body, duration: 3 })).not.toEqual([]);
			expect(await validate(model, { ...body, duration: 15 })).toEqual([]);
		}
	});
});

describe("x-server-validation is read for text-to-video, the frame modes and reference mode only", () => {
	test("each disposition clears its construct on its own operations alone", async () => {
		for (const disposition of videoDispositions) {
			const [model] = disposition.models;
			const schema = entry(model).input_schema as Schema;
			const binding = {
				sha256: disposition.schemaSha256,
				source: disposition.source,
				model,
				dispositions: videoDispositions,
			} as const;
			const names = (operation: string) =>
				uncovered(schema, { ...binding, operation }).map((found) => found.construct);
			for (const operation of disposition.operations)
				expect(names(operation)).not.toContain("x-server-validation");
			// Video edit, which no slice reads yet, keeps the construct.
			expect(names("video-edit")).toContain("x-server-validation");
		}
	});
	test("each key's effect is recorded, with quotes that stand where they point", () => {
		for (const disposition of videoDispositions) {
			const [model] = disposition.models;
			const source = entry(model).input_schema["x-server-validation" as never] as Record<
				string,
				unknown
			>;
			expect(Object.keys(disposition.effects).sort()).toEqual(Object.keys(source).sort());
			for (const [key, effect] of Object.entries(disposition.effects)) {
				if (!effect.quote) continue;
				const billing = dispositionBilling[disposition.id];
				if (billing && key === "billing_duration") {
					const at = billing.reduce<unknown>(
						(value, name) => (value as Record<string, unknown>)[name],
						entry(model).billing,
					);
					expect(at).toContain(effect.quote);
					// Moved anywhere else, the quote is not there.
					expect(String(source[key])).not.toContain(effect.quote);
				} else expect(JSON.stringify(source[key])).toContain(effect.quote);
			}
		}
	});
});

test("the image composer cannot be handed a video row", () => {
	const video = {} as QueueRow<"text-to-video">;
	// @ts-expect-error a text-to-video row is not an image row
	const image: ImageQueueRow = video;
	expect(image as unknown).toBe(video);
});
