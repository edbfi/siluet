import { describe, expect, test } from "bun:test";
import { newAttachmentId } from "../attachment";
import { reel, reserved, sketch } from "../models.fixture";
import { findReserved, withoutFields } from "../reserved";
import { readForm } from "./fields";
import { attachmentIds, buildRequest, replaceFiles, startValues, type Values } from "./request";

describe("building a request", () => {
	test("starts with required defaults only, also inside required groups", () => {
		expect(startValues(readForm(reel.input, reserved))).toEqual({
			duration: 5,
			sound: false,
			camera: { move: "still" },
		});
		expect(startValues(readForm(sketch.input, reserved))).toEqual({});
	});

	test("leaves out what is not set and shares nothing with the draft", () => {
		const draft: Values = { shots: [{ prompt: "a" }, undefined], seed: undefined, tint: null };
		const request = buildRequest(draft);
		expect(request).toStrictEqual({ shots: [{ prompt: "a" }], tint: null });
		expect(request.shots).not.toBe(draft.shots as never);
	});
});

test("finds attached files, takes them out everywhere and leaves a prompt that only looks like one", () => {
	const id = newAttachmentId();
	const values = { prompt: "attachment: a red kite over the bay", image: id, list: [id, "x"] };
	expect(attachmentIds(values)).toEqual([id, id]);
	expect(replaceFiles(values, () => undefined)).toEqual({
		prompt: values.prompt,
		image: undefined,
		list: ["x"],
	});
});

test("finds reserved fields at the top and anywhere inside metadata and extra", () => {
	expect(findReserved({ prompt: "model", actor: { model: "x" } }, reserved)).toBeUndefined();
	const actor = { metadata: { model: "x" } };
	expect(findReserved({ actor }, reserved)).toBeUndefined();
	expect(withoutFields({ actor, extra: [{ model: "x", seed: 1 }] }, reserved)).toEqual({
		actor,
		extra: [{ seed: 1 }],
	});
	expect(findReserved({ model: "x" }, reserved)).toBe("model");
	expect(findReserved({ metadata: { list: [{ callback_url: "x" }] } }, reserved)).toBe(
		"callback_url",
	);
	expect(findReserved({ extra: { model: "x" } }, reserved)).toBe("model");
	const extra = { type: "object", properties: { model: { type: "string" } } } as const;
	const [field] = readForm({ type: "object", properties: { extra } }, reserved);
	expect(field?.control).toEqual({ kind: "json" });
});
