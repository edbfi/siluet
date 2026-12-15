import { expect, test } from "bun:test";
import { activityStatus } from "../../../shared/activity/presentation";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { reviewGuidance } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { fillTemplate } from "../../../shared/image-studio/derived-request";
import { createImageReview } from "../../../shared/image-studio/review";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { copyRecorder } from "../diagnostics/copy-events";
import { eventTypes } from "../diagnostics/types";
import { contractReader, contractSources, uploadRole } from "./contract";
import { parseDerivedRequest, validDerivedBody } from "./derived";

const key = { ...klingSetKey, operation: "reference-image-edit" } as const;
const row = queueRowFor(key) as ImageQueueRow;
const schemas = queueSchemas(key);
if (!schemas) throw new Error("Missing Kling edit schemas.");
const links = Array.from({ length: 18 }, (_, i) => ({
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
test("Kling edit counts ordinary images and elements separately within the 16 slots", () => {
	for (const [total, views] of [
		[16, [2, 2, 2, 2, 2, 2, 2]],
		[11, [2]],
		[5, [4]],
		[4, [3]],
	] as const)
		expect(resolve(total, [...views])).toBeDefined();
	for (const [total, views] of [
		// Three references plus seven pairs exceed only the position cap. Eight pairs can never fit.
		[17, [2, 2, 2, 2, 2, 2, 2]],
		[12, [2]],
		[2, [2]],
		[3, []],
		[2, [1]],
		[6, [5]],
		[4, [2.5]],
	] as const)
		expect(resolve(total, [...views])).toBeUndefined();
	for (const n of [10, 11]) {
		const value = draft(16, [2, 2, 2, 2, 2, 2, 2]);
		const checked = validateDerivedDraft(row, {
			...value,
			references: value.references.map((slot, i) => (i < n ? { kind: "file" } : slot)),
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
	for (const [elementViews, role] of [
		[[2, 3], "@Element2 frontal view"],
		[[3, 2], "@Element1 angle 2"],
	] as const) {
		const contract = JSON.stringify({
			v: 1,
			adapter: "poyo-image-v1",
			operationKey: key,
			references: 6,
			sources: { references: 1, elementViews },
		});
		const file = {
			...uploadRole(contract, 4, 6),
			position: 4,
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
			{ file: 4, copy: 1 },
		);
		record({ type: "upload.started" });
		expect(events).toEqual([`File in slot 4 · ${role} · copy 1`]);
	}
});
