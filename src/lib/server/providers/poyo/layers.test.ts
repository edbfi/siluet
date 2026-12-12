import { expect, test } from "bun:test";
import catalog from "../../../../../scripts/media-catalog/sources/poyo-c7d4ccd.json";
import openapi from "../../../../../scripts/media-catalog/sources/poyo-openapi-2026-12-10.json";
import sourcePins from "../../../../../scripts/media-catalog/sources/sources.json";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { poyoLayerRow } from "./layer-admission";
import { poyoLayerEvidence } from "./layer-evidence";
import schemas from "./layer-schemas.json";
import { readPoyoStatus } from "./status";

const result = { kind: "positioned-layers", count: 15, ocr: true } as const;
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
	const input = openapi.models[slug].input as keyof typeof openapi.schemas;
	const hash = (value: unknown) =>
		new Bun.CryptoHasher("sha256").update(canonicalJson(value)).digest("hex");
	expect(canonicalJson(schemas.catalog)).toBe(
		canonicalJson({ schema: row.input_schema, sha256: hash(row.input_schema) }),
	);
	expect(canonicalJson(schemas.rest)).toBe(
		canonicalJson({ schema: openapi.schemas[input], sha256: input }),
	);
	expect(hash({ billing: row.billing, input_schema: row.input_schema })).toBe(poyoLayerRow.basis);
	expect(sourcePins.catalog.revision).toBe(poyoLayerEvidence.catalog.revision);
	expect(sourcePins.catalog.upstreamSha256).toBe(poyoLayerEvidence.catalog.sha256);
});

// Authored delivery fixtures, never provider-generated media or copies of the provider example.
test("reads maximum positioned delivery in stack order at exactly the decoded status bound", async () => {
	const files = [
		member(0),
		...Array.from({ length: 14 }, (_, offset) => {
			const entry = member(14 - offset);
			const text = `Fixture line ${14 - offset}: ${"Photograph of a studio window. ".repeat(90)}`;
			const box = entry.layer.bounding_box;
			return {
				...entry,
				layer: {
					...entry.layer,
					name: `Studio element ${14 - offset}`,
					description: "An authored placement sample.",
					text_recognition: {
						text,
						lines: Array.from({ length: 18 }, (_, n) => ({
							bounding_box: box,
							runs: [
								{
									text: `Fixture ${n} ${"Window and lettering. ".repeat(12)}`,
									style: {
										similar_font_family: "Test family",
										foreground_color: "#FF8A3900",
										bold: true,
									},
								},
							],
						})),
					},
				},
			};
		}),
	];
	const json = JSON.stringify(delivery(files));
	const limit = 256 * 1024;
	const chunked = (length: number) =>
		new Response(
			new ReadableStream({
				start(controller) {
					const bytes = new TextEncoder().encode(json.padEnd(length, " "));
					controller.enqueue(bytes.subarray(0, length - 1));
					controller.enqueue(bytes.subarray(length - 1));
					controller.close();
				},
			}),
		);
	const atLimit = await readPoyoStatus(async () => chunked(limit), "fixture-key", taskId, result);
	expect(atLimit).toMatchObject({
		kind: "observed",
		state: "completed",
		billing: { credits: "13.6" },
	});
	if (atLimit.kind !== "observed") throw new Error("Expected a result");
	expect(atLimit.positionedLayers?.map((entry) => entry.index)).toEqual(
		Array.from({ length: 15 }, (_, index) => index),
	);
	expect(json.length).toBeGreaterThan(150_000);
	expect(atLimit.positionedLayers?.[1].ocr?.text).toStartWith("Fixture line 1:");
	expect(atLimit.positionedLayers?.[1].ocr?.lines).toHaveLength(18);
	expect(atLimit.positionedLayers?.some(({ omitted }) => omitted)).toBe(false);
	expect(
		await readPoyoStatus(async () => chunked(limit + 1), "fixture-key", taskId, result),
	).toEqual({
		kind: "paused",
		reason: "status-size",
		retryAfter: null,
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

test("checks supplied model identity and discards unrequested OCR", async () => {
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
	const status = await readPoyoStatus(async () => Response.json(body), "fixture-key", taskId, {
		...result,
		ocr: false,
	});
	if (status.kind !== "observed") throw new Error("Expected a result");
	expect(status.positionedLayers?.[1]).toHaveProperty("index", 1);
	expect(status.positionedLayers?.[1]).not.toHaveProperty("ocr");
});
