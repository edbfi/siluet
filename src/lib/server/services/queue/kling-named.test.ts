// Elements on Kling O1 and O3 edits (catalog engine spec, "Kling O1 and O3 image elements on
// Poyo.ai"). Kling Image 4.0's edit is the offline representative. Uploads, Save and replay run in
// file-edit/kling-series-local.test.ts.
import { describe, expect, test } from "bun:test";
import { activityStatus } from "../../../shared/activity/presentation";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import {
	checkImageFields,
	createDerivedDraft,
	shapeField,
	validateDerivedDraft,
} from "../../../shared/image-studio/derived";
import { fillTemplate } from "../../../shared/image-studio/derived-request";
import { buildPoyoDerivedTemplate } from "../../../shared/image-studio/poyo-derived";
import { createImageReview } from "../../../shared/image-studio/review";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow, QueueKey } from "../../../shared/media-catalog/queue-row";
import { contractSources, validFilePositions } from "../../db/file-positions";
import { klingNamedEvidence } from "../../providers/poyo/catalog/image/kling-named";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { copyRecorder } from "../diagnostics/copy-events";
import { eventTypes } from "../diagnostics/types";
import { contractReader, imageJobContract, uploadRole } from "./contract";
import { derivedRows, parseDerivedRequest, resolveDerived, validDerivedBody } from "./derived";

const url = (i: number) => `https://example.org/${i}.png`;
const links = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => url(from + i));
const plainText = "Siluet sends the references in this order.";

describe.each(["kling-o1-image-edit", "kling-o3-image-edit"] as const)("%s", (model) => {
	const key = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	} as const satisfies QueueKey;
	const row = queueRowFor(key) as ImageQueueRow;
	const schemas = queueSchemas(key);
	if (!schemas) throw new Error("Missing schemas.");
	const draft = (total: number, elementViews?: unknown) => ({
		...createDerivedDraft(row, "Put @Element1 in @Image1"),
		references: links(1, total).map((url) => ({ kind: "url", url })),
		...(elementViews !== undefined && { elementViews }),
	});
	const parse = (value: unknown, operationKey: unknown = key) =>
		parseDerivedRequest({
			draft: value,
			operationKey,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
	const input = (total: number, views?: unknown) => {
		const request = parse(draft(total, views))?.request;
		if (!request || !("input" in request.body) || !request.body.input)
			throw new Error("Expected a request.");
		return { request, input: request.body.input };
	};

	test("sends named views after the ordinary images and leaves out an empty list", () => {
		const { elements, image_urls, kling_elements } = input(7, [1, 4]).input;
		expect(image_urls).toEqual(links(1, 2));
		expect(JSON.stringify(elements)).toBe(
			JSON.stringify([
				{ frontal_image_url: url(3) },
				{ frontal_image_url: url(4), reference_image_urls: links(5, 7) },
			]),
		);
		expect(kling_elements).toBeUndefined();
		expect(input(2).input).not.toHaveProperty("elements");
	});

	test("takes 1–7 elements of 1–4 views, ten in total and an ordinary image", () => {
		for (const [total, views] of [
			[2, [1]],
			[8, [1, 1, 1, 1, 1, 1, 1]],
			[31, [4, 4, 4, 4, 4, 4, 4]],
			[13, [4]],
		] as const)
			expect(parse(draft(total, [...views]))?.request).toBeDefined();
		for (const [total, views] of [
			[9, [1, 1, 1, 1, 1, 1, 1, 1]],
			[32, [4, 4, 4, 4, 4, 4, 4]],
			[11, [1]],
			[1, [1]],
			[6, [5]],
			[3, [0, 1]],
			[3, [1.5]],
			[3, ["1"]],
			[3, []],
			[3, {}],
		] as const)
			expect([views, parse(draft(total, views)) ?? null]).toEqual([views, null]);
		expect(parse({ ...draft(3, [1]), guides: [] })).toBeNull();
		expect(parse(draft(3, [1]), { ...key, route: "POST /elsewhere" })).toBeNull();
		// Uploads keep their own limit of ten files.
		for (const files of [10, 11])
			expect(
				validateDerivedDraft(row, {
					...draft(31, [4, 4, 4, 4, 4, 4, 4]),
					references: links(1, 31).map((url, i) =>
						i < files ? { kind: "file" } : { kind: "url", url },
					),
				}).ok,
			).toBe(files === 10);
		expect(
			parse(draft(2, [1]), { ...key, model: "kling-4.0-image" }),
			"Kling Image 4.0 needs two views",
		).toBeNull();
	});

	test("refuses every other element shape, repeated links and changed schemas", () => {
		const { request, input: sent } = input(3, [2]);
		const check = (patch: object, pins = schemas, at: QueueKey = key) =>
			validDerivedBody(at, pins, {
				...request,
				body: { model, input: { ...sent, ...patch } },
			} as typeof request);
		expect(check({})).toBeTrue();
		for (const element of [
			null,
			[],
			{},
			{ reference_image_urls: [url(8)] },
			{ frontal_image_url: url(8), name: "robot" },
			{ frontal_image_url: url(8), reference_image_urls: [] },
			{ frontal_image_url: url(8), reference_image_urls: [url(8)] },
			{ frontal_image_url: url(1) },
			{ frontal_image_url: "" },
			{ frontal_image_url: "http://localhost/x" },
			{ frontal_image_url: url(4), reference_image_urls: links(5, 8) },
			{ element_input_urls: links(8, 9) },
		])
			expect([element, check({ elements: [element] })]).toEqual([element, false]);
		expect(check({ elements: [] })).toBeFalse();
		expect(check({ image_urls: [] })).toBeFalse();
		// Poyo.ai's schemas for these models are open, unlike Kling Image 4.0's.
		for (const patch of [{ seed: 1 }, { reference_image_urls: [url(8)] }, { mask_url: url(8) }])
			expect([patch, check(patch)]).toEqual([patch, false]);
		expect(check({ kling_elements: [{ element_input_urls: links(8, 9) }] })).toBeFalse();
		for (const at of [
			{ ...key, operation: "text-to-image" },
			{ ...key, route: "POST /elsewhere" },
		])
			expect(check({}, schemas, at as QueueKey)).toBeFalse();
		for (const source of ["catalog", "rest"] as const) {
			const pinned = schemas[source];
			if (!pinned) throw new Error("Missing schema.");
			expect(check({}, { ...schemas, [source]: { ...pinned, sha256: "changed" } })).toBeFalse();
			const altered = { ...pinned, schema: { ...pinned.schema, description: "changed" } };
			expect(check({}, { ...schemas, [source]: altered })).toBeFalse();
		}
	});

	test("fills an upload only at its own slot", () => {
		const checked = validateDerivedDraft(row, {
			...draft(3, [2]),
			references: [{ kind: "url", url: url(1) }, { kind: "file" }, { kind: "url", url: url(3) }],
		});
		if (!checked.ok) throw new Error("Expected a draft.");
		const template = buildPoyoDerivedTemplate(row, checked.draft);
		const hosted = "https://files.example.org/front.png";
		expect(fillTemplate(template, { 2: hosted })?.body).toMatchObject({
			input: { elements: [{ frontal_image_url: hosted, reference_image_urls: [url(3)] }] },
		});
		const wrong: Record<number, string>[] = [{}, { 3: hosted }, { 2: hosted, 3: hosted }];
		for (const uploads of wrong) expect(fillTemplate(template, uploads)).toBeNull();
	});

	test("binds element evidence to requests with elements alone", () => {
		const live = (views?: number[]) =>
			({ key, draft: draft(3, views) }) as Parameters<typeof resolveDerived>[0];
		const plain = resolveDerived(live())?.row.contract;
		const named = resolveDerived(live([2]))?.row.contract;
		expect(plain).toMatch(/^[0-9a-f]{64}$/);
		expect(named).toMatch(/^[0-9a-f]{64}$/);
		expect(named).not.toBe(plain);
		const pages = klingNamedEvidence[model].pages as Record<string, string>;
		const [source] = Object.keys(pages);
		const digest = pages[source];
		try {
			pages[source] = "0".repeat(64);
			expect(resolveDerived(live())?.row.contract).toBe(plain);
			expect(resolveDerived(live([2]))?.row.contract).not.toBe(named);
		} finally {
			pages[source] = digest;
		}
		// A withdrawn offer leaves the plain edit.
		const { elements: _elements, ...references } = row.references ?? {};
		for (const changed of [{ references }, { basis: "changed" }, { d4: { d4: "declared" } }]) {
			const rows = { ...derivedRows, row: () => ({ ...row, ...changed }) as ImageQueueRow };
			expect(resolveDerived(live(), rows)).not.toBeNull();
			expect(resolveDerived(live([2]), rows)).toBeNull();
		}
	});

	test("Review names each limit's source, and a plain edit reads as before", () => {
		const plain = derivedWording(row, {}, 2);
		const { samePath, priceNotes, edit } = derivedWording(row, {}, 3, false, [2]);
		expect(plain.edit).toEqual({
			disclosure: expect.any(Array),
			order: expect.stringContaining(plainText),
			limit: "This model takes 1–10 references.",
		});
		expect(plain.priceNotes).toBeUndefined();
		expect(samePath).toStartWith(
			"Kling Image 4.0 edits with elements were verified offline on Poyo.ai. This model takes elements in another format and was not tested individually.",
		);
		expect(priceNotes).toEqual(["Poyo.ai lists no extra charge for elements."]);
		const o1 = model === "kling-o1-image-edit";
		expect(edit?.limit).toBe(
			`This model takes 1–10 references. Poyo.ai does not state how many elements or views this model accepts. Siluet allows up to 7 elements, 1–4 views each, and 10 images and elements combined.${o1 ? " Kling asks for at least one other angle of each element." : ""}`,
		);
		expect(edit?.fileLimits).toEqual([
			`${o1 ? "Kling" : "fal.ai, another host of this model,"} limits each image to 10 MB, at least 300 pixels per side and a width-to-height ratio from 0.4 to 2.5. Poyo.ai states no limits. Siluet does not check linked images.`,
		]);
	});

	test("a repeat names an ordinary image without a tag", () => {
		const { references, ...rest } = draft(3, [2]);
		const repeated = { ...rest, references: [references[0], references[1], references[0]] };
		expect(validateDerivedDraft(row, repeated)).toEqual({
			ok: false,
			errors: { references: "@Element1 angle 1 repeats reference image 1." },
		});
	});

	test("the preview, stored counts and upload roles never carry a link", () => {
		const { request } = input(4, [1, 2]);
		const review = createImageReview(
			{
				provider: "poyo",
				operation: "edit",
				references: links(1, 4).map((url) => ({ kind: "url", url, hostname: "example.org" })),
			},
			request,
		);
		expect(JSON.stringify(review)).not.toContain("example.org/");
		expect(JSON.stringify(review)).toContain("frontal_image_url");
		const sources = { references: 1, elementViews: [1, 2] };
		const contract = imageJobContract(key, "d".repeat(64), "png", sources, 1, 4);
		expect(contract).not.toContain("example.org");
		expect(contractSources(contract, 4)).toEqual({ ...sources, named: true });
		expect(JSON.parse(contract).sources).toEqual(sources);
		expect(uploadRole(contract, 1, 4)).toEqual({ role: "reference image 1" });
		const events: unknown[] = [];
		copyRecorder(
			(event) => events.push(event),
			{ id: "job", provider: "poyo", contract },
			{ file: 1, copy: 1 },
		)({
			type: "upload.started",
		});
		const role = eventTypes.get("upload.started")?.detail.role;
		expect(events).toMatchObject([{ detail: { role: "reference image 1" } }]);
		expect(role?.kind === "set" && role.values.includes("reference image 1")).toBeTrue();
		expect(contractSources(contract, 5)).toBeUndefined();
		expect(uploadRole(contract, 3, 4)).toEqual({ role: "@Element2 frontal view" });
		expect(
			activityStatus({
				...uploadRole(contract, 2, 4),
				position: 2,
				files: 1,
				phase: "uploading",
				ahead: null,
				job: "job",
				provider: "poyo",
				kind: "image",
				name: "Kling",
				since: 0,
				sent: 5,
				total: 7,
				attempt: 1,
				wait: null,
				waitUntil: null,
				confirming: false,
			}),
		).toContain("@Element1 frontal view");
		const wide = imageJobContract(
			key,
			"d".repeat(64),
			"png",
			{ references: 3, elementViews: Array(7).fill(4) },
			1,
			31,
		);
		const job = { provider: "poyo", model, operation: key.operation } as const;
		expect(validFilePositions({ ...job, contract: wide }, 31, 10)).toBeTrue();
		expect(validFilePositions({ ...job, contract: wide }, 31, 11)).toBeFalse();
		expect(validFilePositions({ ...job, contract: null }, 31, 1)).toBeFalse();
		expect(validFilePositions({ ...job, contract: null }, 10, 10)).toBeTrue();
		const stored = JSON.parse(contract);
		for (const sources of [
			{ references: 1, elementViews: [0, 3] },
			{ references: 2, elementViews: [1, 2] },
			{ references: 1, elementViews: [1, 2], urls: ["leak"] },
		]) {
			const bad = JSON.stringify({ ...stored, sources });
			expect(contractSources(bad, null)).toBeUndefined();
			expect(contractReader(bad, "image", "poyo", key)).toBe("held");
		}
	});
});

describe("kling-o3-image text", () => {
	const key = {
		provider: "poyo",
		model: "kling-o3-image",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
	} as const satisfies QueueKey;
	const row = queueRowFor(key) as ImageQueueRow;
	const schemas = queueSchemas(key);
	if (!schemas) throw new Error("Missing schemas.");
	const plain = createDerivedDraft(row, "A crane at dusk");
	const draft = (total: number, elementViews: unknown) => ({
		...plain,
		references: links(1, total).map((url) => ({ kind: "url", url })),
		elementViews,
	});
	const parse = (value: unknown) =>
		parseDerivedRequest({
			draft: value,
			operationKey: key,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});

	const elementsOnly = "Use 1–7 elements with 1–4 views each. This model takes no ordinary image.";
	test("a plain draft has no references list and refuses one", () => {
		expect(plain).not.toHaveProperty("references");
		expect(JSON.stringify(parse(plain)?.request?.body)).toBe(
			'{"model":"kling-o3-image","input":{"prompt":"A crane at dusk","output_format":"png","resolution":"4K","size":"16:9","n":1,"enable_safety_checker":false}}',
		);
		// The browser and the server refuse a list without elements alike.
		for (const references of [[], [{ kind: "url", url: url(1) }]]) {
			expect(parse({ ...plain, references })).toBeNull();
			for (const checked of [
				validateDerivedDraft(row, { ...plain, references }),
				checkImageFields(row, { ...plain, references }, undefined),
			])
				expect(checked).toEqual({
					ok: false,
					errors: { references: elementsOnly },
				});
		}
		// No message asks for an image that has no place here.
		const over = validateDerivedDraft(row, draft(8, [1, 1, 1, 1, 1, 1, 1, 1]));
		expect(over).toEqual({
			ok: false,
			errors: { references: elementsOnly },
		});
		expect(validateDerivedDraft(row, draft(1, [1, 0]))).toEqual({
			ok: false,
			errors: { references: "@Element2 needs a frontal view and up to 3 other angles." },
		});
		// An element view never sets the ratio of a new image.
		expect(shapeField(row)).toBeUndefined();
	});

	test("sends elements alone, without image_urls", () => {
		expect(JSON.stringify(parse(draft(3, [2, 1]))?.request?.body)).toBe(
			`{"model":"kling-o3-image","input":{"prompt":"A crane at dusk","output_format":"png","resolution":"4K","size":"16:9","elements":[{"frontal_image_url":"${url(1)}","reference_image_urls":["${url(2)}"]},{"frontal_image_url":"${url(3)}"}],"n":1,"enable_safety_checker":false}}`,
		);
		expect(parse(draft(28, [4, 4, 4, 4, 4, 4, 4]))?.request).toBeDefined();
		for (const [total, views] of [
			[2, [1]],
			[8, [1, 1, 1, 1, 1, 1, 1, 1]],
			[5, [5]],
			[1, []],
			[1, [0, 1]],
		] as const)
			expect([views, parse(draft(total, views))]).toEqual([views, null]);
		const request = parse(draft(2, [2]))?.request;
		if (!request || !("input" in request.body)) throw new Error("Expected a request.");
		const check = (patch: object) =>
			validDerivedBody(key, schemas, {
				...request,
				body: { ...request.body, input: { ...request.body.input, ...patch } },
			} as typeof request);
		expect(check({})).toBeTrue();
		for (const patch of [
			{ image_urls: [url(9)] },
			{ image_urls: [] },
			{ elements: [] },
			{ reference_image_urls: [url(9)] },
			{ seed: 1 },
		])
			expect([patch, check(patch)]).toEqual([patch, false]);
		// A plain request never carries an image either.
		const text = parse(plain)?.request;
		if (!text || !("input" in text.body)) throw new Error("Expected a request.");
		const { body } = text;
		const plainCheck = (patch: object) =>
			validDerivedBody(key, schemas, {
				...text,
				body: { ...body, input: { ...body.input, ...patch } },
			} as typeof text);
		expect(plainCheck({})).toBeTrue();
		for (const image_urls of [[url(9)], []]) expect(plainCheck({ image_urls })).toBeFalse();
	});

	test("fills an uploaded view although the request has no image_urls", () => {
		const checked = validateDerivedDraft(row, {
			...draft(2, [2]),
			references: [{ kind: "file" }, { kind: "url", url: url(2) }],
		});
		if (!checked.ok) throw new Error("Expected a draft.");
		const template = buildPoyoDerivedTemplate(row, checked.draft);
		const hosted = "https://files.example.org/front.png";
		expect(fillTemplate(template, { 1: hosted })?.body.input).toMatchObject({
			elements: [{ frontal_image_url: hosted, reference_image_urls: [url(2)] }],
		});
		for (const uploads of [{}, { 2: hosted }] as Record<number, string>[])
			expect(fillTemplate(template, uploads)).toBeNull();
	});

	test("Review states the inference with elements alone", () => {
		expect(derivedWording(row, {})).not.toHaveProperty("edit");
		const { edit, samePath, priceNotes } = derivedWording(row, {}, 2, false, [2]);
		expect(samePath).toStartWith("Kling Image 4.0 edits with elements were verified offline");
		expect(priceNotes).toEqual(["Poyo.ai lists no extra charge for elements."]);
		expect(edit?.limit).toBe(
			"Siluet infers that elements work here without an ordinary image. Poyo.ai calls this model “Prompt-only”, so it could ignore them and still charge. Poyo.ai does not state how many elements or views this model accepts. Siluet allows up to 7 elements, 1–4 views each.",
		);
		expect(edit?.fileLimits?.[0]).toStartWith("fal.ai, another host of this model, limits");
		expect(edit?.order).toBe(
			"Siluet sends the views in this order. Poyo.ai does not say whether order matters for this model.",
		);
		const resolved = (value: unknown) =>
			resolveDerived({ key, draft: value } as Parameters<typeof resolveDerived>[0])?.row.contract;
		expect(resolved(draft(2, [2]))).not.toBe(resolved(plain) as string);
	});

	test("stores the views without an ordinary image", () => {
		const sources = { references: 0, elementViews: [1, 2] };
		const contract = imageJobContract(key, "d".repeat(64), "png", sources, 1, 3);
		expect(contractSources(contract, 3)).toEqual({ ...sources, named: true });
		expect(uploadRole(contract, 1, 3)).toEqual({ role: "@Element1 frontal view" });
		const job = { provider: "poyo", model: key.model, operation: key.operation } as const;
		expect(validFilePositions({ ...job, contract }, 3, 3)).toBeTrue();
		// A text job never holds files without its grouping, or beside an ordinary image.
		expect(validFilePositions({ ...job, contract: null }, 3, 3)).toBeFalse();
		const beside = JSON.stringify({
			...JSON.parse(contract),
			sources: { references: 1, elementViews: [2] },
		});
		expect(contractSources(beside, 3)).toBeUndefined();
	});
});
