import { expect, test } from "bun:test";
import { activityStatus } from "../../../shared/activity/presentation";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { derivedWording, reviewGuidance } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { fillTemplate } from "../../../shared/image-studio/derived-request";
import { createImageReview } from "../../../shared/image-studio/review";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { contractSources } from "../../db/file-positions";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { copyRecorder } from "../diagnostics/copy-events";
import { eventTypes } from "../diagnostics/types";
import { contractReader, uploadRole } from "./contract";
import { derivedRows, parseDerivedRequest, resolveDerived, validDerivedBody } from "./derived";

const key = { ...klingSetKey, operation: "reference-image-edit" } as const;
const row = queueRowFor(key) as ImageQueueRow;
const schemas = queueSchemas(key);
if (!schemas) throw new Error("Missing Kling edit schemas.");
const links = Array.from({ length: 32 }, (_, i) => ({
	kind: "url" as const,
	url: `https://example.org/${i}`,
}));
const draft = (total: number, elementViews: number[]) => ({
	...createDerivedDraft(row, " @Image1 and @Element1 "),
	references: links.slice(0, total),
	elementViews,
});
const resolve = (total: number, views: number[]) =>
	parseDerivedRequest({
		draft: draft(total, views),
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	})?.request;
test("Kling edit counts ordinary images and elements separately through position 31", () => {
	for (let total = 17; total <= 31; total++) {
		const views = Array.from(
			{ length: 7 },
			(_, i) => 2 + Math.min(2, Math.max(0, total - 17 - 2 * i)),
		);
		expect(resolve(total, views)).toBeDefined();
	}
	for (const [total, views] of [
		[16, [2, 2, 2, 2, 2, 2, 2]],
		[11, [2]],
		[5, [4]],
		[4, [3]],
	] as const)
		expect(resolve(total, [...views])).toBeDefined();
	for (const [total, views] of [
		[32, [4, 4, 4, 4, 4, 4, 4]],
		[17, [2, 2, 2, 2, 2, 2, 2, 2]],
		[12, [2]],
		[2, [2]],
		[3, []],
		[2, [1]],
		[6, [5]],
		[4, [2.5]],
	] as const)
		expect(resolve(total, [...views])).toBeUndefined();
	const full = draft(31, [4, 4, 4, 4, 4, 4, 4]);
	for (const patch of [
		{ elementViews: [4, 4, 4, 4, 4, 4, "4"] },
		{ elementViews: Array(7) },
		{ references: full.references.with(30, full.references[16]) },
		{ references: [...full.references.slice(0, 30), undefined] },
		{ guides: [] },
	])
		expect(
			parseDerivedRequest({
				draft: { ...full, ...patch },
				operationKey: key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			}),
		).toBeNull();
	for (const n of [10, 11]) {
		const checked = validateDerivedDraft(row, {
			...full,
			references: full.references.map((slot, i) => (i < n ? { kind: "file" } : slot)),
		});
		expect(checked.ok).toBe(n === 10);
	}
});

test("a row without element evidence admits ordinary edits alone", () => {
	if (!row.references) throw new Error("Missing references.");
	const { elements: _elements, ...references } = row.references;
	const ordinary = { ...row, references };
	const { elementViews: _views, ...plain } = draft(3, [2]);
	expect(validateDerivedDraft(ordinary, plain).ok).toBeTrue();
	expect(validateDerivedDraft(ordinary, draft(3, [2])).ok).toBeFalse();
	const guidance = reviewGuidance(ordinary);
	expect(guidance.samePath).not.toContain("elements");
	expect(guidance.priceNotes).toEqual([]);
	expect(guidance.reference?.limit).not.toContain("@Element");
});

test("Review keeps the element rules that the composer shows apart from its file help", () => {
	const guidance = reviewGuidance(row);
	expect(guidance.reference?.limit).toBe("This model takes 1–10 references.");
	for (const views of [undefined, [2]])
		expect(derivedWording(row, {}, 3, false, views).edit?.limit).toBe(
			"This model takes 1–10 references. Use @Image1 and @Element1 in the prompt to identify a reference or a character or object. Check the tags after moving or removing images. Siluet leaves your prompt unchanged. Use up to 10 images and elements combined. Use up to 7 elements with 2–4 views each, frontal view first. Each ordinary image and each view uses one of 31 positions. Attach at most 10 local files in total. Poyo.ai uploads are publicly accessible and deleted after 72 hours.",
		);
});

test("both pinned inputs require the exact edit wire, unique public URLs and unchanged slot assignments", () => {
	const request = resolve(3, [2]);
	if (!request || !("input" in request.body) || !request.body.input)
		throw new Error("Missing elements");
	const input = request.body.input;
	const check = (patch: object) =>
		validDerivedBody(key, schemas, {
			...request,
			body: { model: key.model, input: { ...input, ...patch } },
		} as typeof request);
	const pair = links.slice(1, 3).map((x) => x.url);
	const { image_urls: _ordinary, kling_elements: _groups, ...bare } = input;
	expect(
		validDerivedBody(key, schemas, {
			...request,
			body: { model: key.model, input: bare },
		} as typeof request),
	).toBeFalse();
	for (const patch of [
		{ guides: [] },
		{ references: [links[0], links[1], links[0]] },
		{ kling_elements: [{ element_input_urls: pair }] },
	])
		expect(validateDerivedDraft(row, { ...draft(3, [2]), ...patch }).ok).toBeFalse();
	for (const element of [
		null,
		{},
		[],
		{ element_input_urls: pair, name: "x" },
		{ frontal_image_url: pair[0] },
		...[
			[pair[0]],
			[...pair, ...pair, pair[0]],
			[pair[0], links[0].url],
			[pair[0], "http://localhost/x"],
			[pair[0], pair[0]],
		].map((element_input_urls) => ({ element_input_urls })),
	])
		expect(check({ kling_elements: [element] })).toBeFalse();
	for (const patch of [
		{ kling_elements: [] },
		{ enable_sequential: true },
		{ image_urls: [] },
		{ enable_safety_checker: false },
	])
		expect(check(patch)).toBeFalse();
	for (const operation of ["sequential-image-set", "text-to-image"] as const)
		expect(validDerivedBody({ ...key, operation }, schemas, request)).toBeFalse();
	for (const source of ["catalog", "rest"] as const)
		expect(
			validDerivedBody(
				key,
				{ ...schemas, [source]: { ...schemas[source], sha256: "changed" } },
				request,
			),
		).toBeFalse();
	for (const source of ["catalog", "rest"] as const) {
		const altered = {
			...schemas.catalog,
			schema: { ...schemas.catalog.schema, description: "changed" },
		};
		expect(validDerivedBody(key, { ...schemas, [source]: altered }, request)).toBeFalse();
	}
	expect(fillTemplate(request, { 3: pair[1] })).toBeNull();
});
test("only an exact edit can recover role counts, checked against the signed link total or file total", () => {
	const contract = {
		v: 1,
		operationKey: key,
		adapter: "poyo-image-v1",
		references: 6,
		sources: { references: 1, elementViews: [2, 3] },
	};
	const stored = JSON.stringify(contract);
	expect(contractSources(stored, null)).toEqual(contract.sources);
	expect(contractSources(stored, 6)).toEqual(contract.sources);
	expect(contractSources(stored, 5)).toBeUndefined();
	for (const patch of [
		{ operationKey: klingSetKey },
		{ references: 7 },
		{ sources: { references: 1, elementViews: [1, 4] } },
		{ sources: { ...contract.sources, urls: ["leak"] } },
	]) {
		const bad = JSON.stringify({ ...contract, ...patch });
		expect(contractSources(bad, null)).toBeUndefined();
		expect(contractReader(bad, "image", "poyo", key)).toBe("held");
	}
});

test("nested link previews and position diagnostics expose no media URLs", () => {
	const request = resolve(6, [2, 3]);
	if (!request) throw new Error("Expected an edit");
	const review = createImageReview(
		{
			provider: "poyo",
			operation: "edit",
			references: links.slice(0, 6).map((x) => ({ ...x, hostname: "example.org" })),
		},
		request,
	);
	expect(JSON.stringify(review)).not.toContain("example.org/");
	for (const [elementViews, role, position, ordinary] of [
		[[2, 3], "@Element2 frontal view", 4, 1],
		[[3, 2], "@Element1 angle 2", 4, 1],
		[[4, 4, 4, 4, 4, 4, 4], "@Element7 angle 3", 31, 3],
	] as const) {
		const references = elementViews.reduce<number>((sum, n) => sum + n, ordinary);
		const contract = JSON.stringify({
			v: 1,
			adapter: "poyo-image-v1",
			operationKey: key,
			references,
			sources: { references: ordinary, elementViews },
		});
		const file = {
			...uploadRole(contract, position, references),
			position,
			files: 1,
			phase: "uploading" as const,
			ahead: null,
			job: "job",
			provider: "poyo" as const,
			kind: "image" as const,
			name: "Kling",
			since: 0,
			sent: 5,
			total: 7,
			attempt: 1,
			wait: null,
			waitUntil: null,
			confirming: false,
		};
		expect(activityStatus(file)).toContain(role);
		const events: string[] = [];
		const record = copyRecorder(
			(event) => {
				const type = eventTypes.get(event.type);
				const rule = type?.detail.role;
				expect(rule?.kind === "set" && rule.values.includes(role)).toBeTrue();
				events.push(type?.summary({ detail: event.detail ?? {}, attempt: null, http: null }) ?? "");
			},
			{ id: "job", provider: "poyo", contract },
			{ file: position, copy: 1 },
		);
		record({ type: "upload.started" });
		expect(events).toEqual([`File in slot ${position} · ${role} · copy 1`]);
	}
});

test("a missing edit or changed series evidence holds grouped series only", () => {
	const series = queueRowFor(klingSetKey) as ImageQueueRow;
	const basic = { key: klingSetKey, draft: createDerivedDraft(series, "An ordered series") };
	const grouped = {
		...basic,
		draft: { ...basic.draft, elementViews: [2], references: links.slice(0, 3) },
	};
	const editRule = reviewedRules.find((item) => item.id === "kling-4.0-image-elements-rest");
	if (!editRule) throw new Error("Missing Kling edit rule");
	const { operations } = editRule;
	try {
		Object.assign(editRule, { operations: [] });
		expect(resolveDerived(grouped)).toBeNull();
		expect(resolveDerived(basic)).not.toBeNull();
	} finally {
		Object.assign(editRule, { operations });
	}
	const withoutEdit = { ...derivedRows, row: () => series };
	expect(resolveDerived(grouped, withoutEdit)).toBeNull();
	expect(resolveDerived(basic, withoutEdit)).not.toBeNull();
	for (const patch of [
		{ basis: "changed" },
		{ key },
		{ d4: { d4: "closed-absent", closedBy: "catalog" } },
	] as const) {
		const rows: typeof derivedRows = {
			...derivedRows,
			row: (id) => (id.operation === key.operation ? row : { ...series, ...patch }),
		};
		expect(resolveDerived(grouped, rows)).toBeNull();
	}
});
test("Kling series admits element groups through 31 positions only with the exact ordered wire", () => {
	const series = queueRowFor(klingSetKey) as ImageQueueRow;
	const pins = queueSchemas(klingSetKey);
	if (!pins) throw new Error("Missing series schemas");
	const parse = (total: number, elementViews: number[], n = 2) => {
		const value = createDerivedDraft(series, "Show @Element1 in @Image1");
		return parseDerivedRequest({
			operationKey: klingSetKey,
			draft: {
				...value,
				options: { ...value.options, n },
				references: links.slice(0, total),
				elementViews,
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		})?.request;
	};
	for (let total = 16; total <= 31; total++) {
		const views = Array.from(
			{ length: 7 },
			(_, i) => 2 + Math.min(2, Math.max(0, total - 17 - 2 * i)),
		);
		expect(parse(total, views)).toBeDefined();
	}
	const views = Array(7).fill(4);
	expect(parse(32, views)).toBeUndefined();
	expect(parse(28, views)).toBeUndefined();
	for (const n of [10, 11]) {
		const checked = validateDerivedDraft(series, {
			...createDerivedDraft(series, "Show @Element1 in @Image1"),
			elementViews: views,
			references: links.slice(0, 31).map((slot, i) => (i < n ? { kind: "file" } : slot)),
		});
		expect(checked.ok).toBe(n === 10);
	}
	for (const n of [1, 11, 2.5]) expect(parse(31, views, n)).toBeUndefined();
	const request = parse(31, views, 10);
	if (!request || !("input" in request.body) || !request.body.input)
		throw new Error("Missing series");
	const input = request.body.input;
	expect(input).toMatchObject({
		enable_sequential: true,
		n: 10,
		image_urls: links.slice(0, 3).map((x) => x.url),
	});
	expect(input.kling_elements?.[6].element_input_urls).toEqual(
		links.slice(27, 31).map((x) => x.url),
	);
	for (const patch of [
		{ enable_sequential: false },
		{ n: 1 },
		{ n: 11 },
		{ image_urls: [] },
		{ kling_elements: [] },
		{ kling_elements: [{ element_input_urls: [links[5].url, links[6].url], extra: true }] },
		{ enable_safety_checker: false },
	])
		expect(
			validDerivedBody(klingSetKey, pins, {
				...request,
				body: { ...request.body, input: { ...input, ...patch } },
			} as typeof request),
		).toBeFalse();
	for (const key of [
		{ ...klingSetKey, route: "POST /elsewhere" as typeof klingSetKey.route },
		{ ...klingSetKey, operation: "reference-image-edit" as const },
	])
		expect(validDerivedBody(key, pins, request)).toBeFalse();
	for (const source of ["catalog", "rest"] as const)
		expect(
			validDerivedBody(
				klingSetKey,
				{ ...pins, [source]: { ...pins[source], sha256: "changed" } },
				request,
			),
		).toBeFalse();
});
