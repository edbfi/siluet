import { expect, test } from "bun:test";
import catalog from "../../../../../scripts/media-catalog/sources/poyo-695a325.json";
import openapi from "../../../../../scripts/media-catalog/sources/poyo-openapi-2026-12-19.json";
import sourcePins from "../../../../../scripts/media-catalog/sources/sources.json";
import {
	chunkedLayerStatus,
	maximumLayerStatus,
} from "../../../../../tests/fixtures/maximum-layer-status";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { poyoLayerRow } from "../../../shared/media-catalog/poyo-layer";
import { poyoLayerEvidence } from "./layer-evidence";
import schemas from "./layer-schemas.json";
import { privateLayerText } from "./layer-text";
import { readPoyoStatus } from "./status";

const result = {
	kind: "positioned-layers",
	count: 15,
	ocr: true,
	limits: { statusBytes: 512 * 1024 },
} as const;
const taskId = "fixture-positioned-task";
const member = (index: number) => ({
	file_url: `https://media.example.com/${index}.png`,
	file_type: "image",
	layer: {
		z_index: index,
		...(index && {
			bounding_box: { absolute: [8, 12, 27, 38], normalized: [80, 120, 270, 380] },
			text_recognition: {
				text: `Fixture line ${index}`,
				lines: [{ bounding_box: { absolute: [8, 12, 27, 38] }, runs: [{ text: "Fixture" }] }],
			},
		}),
	},
});
const delivery = (files: unknown) => ({
	code: 200,
	data: { task_id: taskId, status: "finished", credits_amount: 13.6, files },
});

test("the prepared layer request and price basis reproduce both pinned schemas", () => {
	const slug = "seedream-5.5-layerize";
	const row = catalog.entries.find(({ model_id }) => model_id === slug);
	if (!row) throw new Error("Missing pinned Poyo model.");
	const { input, spec } = openapi.models[slug];
	const source = openapi.manifest.find(({ path }) => path === spec);
	expect({ url: new URL(spec, openapi.index.url).href, sha256: source?.sha256 }).toEqual(
		poyoLayerEvidence.openapi,
	);
	const hash = (value: unknown) =>
		new Bun.CryptoHasher("sha256").update(canonicalJson(value)).digest("hex");
	expect(canonicalJson(schemas.catalog)).toBe(
		canonicalJson({ schema: row.input_schema, sha256: hash(row.input_schema) }),
	);
	expect(canonicalJson(schemas.rest)).toBe(
		canonicalJson({
			schema: openapi.schemas[input as keyof typeof openapi.schemas],
			sha256: input,
		}),
	);
	expect(hash({ billing: row.billing, input_schema: row.input_schema })).toBe(poyoLayerRow.basis);
	expect(sourcePins.catalog.revision).toBe(poyoLayerEvidence.catalog.revision);
	expect(sourcePins.catalog.upstreamSha256).toBe(poyoLayerEvidence.catalog.sha256);
});

test("the 512 KiB Layerize OCR response fits the private manifest without omissions", async () => {
	const json = maximumLayerStatus(taskId);
	expect(Buffer.byteLength(json)).toBe(377_422);
	const read = (size: number) =>
		readPoyoStatus(async () => chunkedLayerStatus(json, size), "fixture-key", taskId, result);
	const observation = await read(512 * 1024);
	expect(observation).toMatchObject({
		kind: "observed",
		state: "completed",
		billing: { credits: "106.6" },
	});
	if (observation.kind !== "observed" || !observation.positionedLayers)
		throw new Error("Expected positioned layers.");
	const entries = observation.positionedLayers;
	expect(entries.map(({ index }) => index)).toEqual(Array.from({ length: 15 }, (_, i) => i));
	expect(entries.some(({ omitted }) => omitted)).toBe(false);
	for (const { ocr } of entries.slice(1)) {
		expect(ocr?.text).toStartWith("Harbor forecast 01");
		expect(ocr?.lines).toHaveLength(32);
		expect(
			ocr?.lines.every(({ runs }) => runs.length === 2 && runs.every((run) => run.style)),
		).toBe(true);
	}
	const text = entries.map(({ name, description, ocr, omitted }) => ({
		name,
		description,
		ocr,
		omitted,
	}));
	expect(Buffer.byteLength(JSON.stringify(text))).toBe(228_181);
	expect(await read(512 * 1024 + 1)).toEqual({
		kind: "paused",
		reason: "status-size",
		retryAfter: null,
	});
});

test("15 images without OCR retain the default status bound shared by ordinary requests", async () => {
	const json = JSON.stringify(delivery(Array.from({ length: 15 }, (_, index) => member(index))));
	const limit = 256 * 1024;
	const read = (size: number, media: Parameters<typeof readPoyoStatus>[3]) =>
		readPoyoStatus(async () => chunkedLayerStatus(json, size), "fixture-key", taskId, media);
	const layers = { ...result, ocr: false, limits: { statusBytes: limit } };
	const status = await read(limit, layers);
	if (status.kind !== "observed") throw new Error("Expected a result");
	expect(status.positionedLayers).toHaveLength(15);
	expect(status.positionedLayers?.some(({ ocr }) => ocr)).toBe(false);
	expect(await read(limit + 1, layers)).toMatchObject({ kind: "paused", reason: "status-size" });
	for (const media of ["image", "video", { kind: "ordered-image-set", count: 15 }] as const)
		expect(await read(limit + 1, media)).toMatchObject({ kind: "temporary" });
});

test("each layer reserves its omission flag inside the 16 KiB text limit", () => {
	const line = {
		bounding_box: { absolute: [1, 2, 22, 38] },
		runs: Array.from({ length: 15 }, () => ({ text: "x".repeat(512) })),
	};
	const parse = (size: number) =>
		privateLayerText(
			{ name: "Layer", description: "d".repeat(size), ocr: { lines: [line, line] } },
			40,
			40,
			"fixture-key",
		);
	const bytes = (size: number) =>
		Buffer.byteLength(JSON.stringify({ ...parse(size), omitted: true }));
	const available = 16 * 1024 - bytes(1) + 1;
	expect(bytes(available)).toBe(16 * 1024);
	expect(parse(available).ocr?.lines).toHaveLength(2);
	expect(parse(available + 1)).toEqual({
		name: "Layer",
		description: "d".repeat(available + 1),
		omitted: true,
	});
});

test("requires one base followed by unique consecutive indices and absolute boxes", async () => {
	for (const files of [
		[],
		[member(1)],
		[member(1), member(0)],
		[member(0), member(0)],
		[member(0), member(2)],
		[member(0), member(1), member(1)],
		[
			member(0),
			{ ...member(1), layer: { z_index: 1, bounding_box: { normalized: [1, 2, 3, 4] } } },
		],
		Array.from({ length: 16 }, (_, index) => member(index)),
	]) {
		expect(
			await readPoyoStatus(
				async () => Response.json(delivery(files)),
				"fixture-key",
				taskId,
				result,
			),
		).toMatchObject({
			kind: "observed",
			state: "completed",
			unsupportedLayers: true,
			billing: { credits: "13.6" },
		});
	}
	expect(
		await readPoyoStatus(
			async () => Response.json(delivery([member(0)])),
			"fixture-key",
			taskId,
			result,
		),
	).toMatchObject({
		kind: "observed",
		positionedLayers: [{ index: 0 }],
	});
});

test("checks supplied model identity", async () => {
	const body = delivery([member(0), member(1)]);
	expect(
		await readPoyoStatus(
			async () => Response.json({ ...body, data: { ...body.data, model: "wrong-model" } }),
			"fixture-key",
			taskId,
			result,
		),
	).toMatchObject({
		kind: "paused",
		reason: "unknown-status",
	});
});
