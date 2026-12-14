import { expect, test } from "bun:test";
import poyo from "../../pricing/v1/poyo.json";
import poyoBasis from "../../pricing/v1/poyo-basis.json";
import { explicitRatios } from "../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { cellVerdict } from "../../src/lib/server/providers/poyo/catalog/frames/verdict";
import { vertexVeo31 } from "../../src/lib/server/providers/poyo/example-containers";
import { derivedVideoWording } from "../../src/lib/server/services/queue/derived-video/review";
import type { VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { estimateDerivedPrice } from "../../src/lib/shared/pricing/derived-estimate";
import { decodePoyoPricingFeed } from "../../src/lib/shared/pricing/poyo-feed";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { cellKind } from "./coverage";
import { type CatalogEntry, deriveRow, deriveRows, pinned } from "./derive";
import { evidenceSourcePages, frameSourcePages } from "./drift";
import { frameRecordBinds } from "./providers/poyo/frames";
import { veoEvidence } from "./providers/poyo/veo";
import { queueRow } from "./queue";
import catalog from "./sources/poyo-ecfa180.json";

const rows = deriveRows();
const pair = "first-and-last-frame-to-video";
const reference = "reference-to-video";
const links = ["https://example.com/a", "https://example.com/b"];
const feeds = { poyo: decodePoyoPricingFeed(poyo), poyoBasis };
const now = Date.parse(poyo.confirmedAt);
function row(model: string) {
	const found = rows.find((r) => r.model === model);
	if (!found) throw new Error(model);
	return found;
}

for (const [model, silent, audio] of [
	["veo3.1-fast-official", 10, 15],
	["veo3.1-quality-official", 24, 48],
] as const) {
	test(`${model} offers the reviewed pair, sends the explicit mode and prices each admitted setting`, () => {
		const result = queueRow(row(model), pair);
		if (typeof result === "string") throw new Error(result);
		const q = result as VideoQueueRow;
		const initial = validateDerivedVideoDraft(q, createDerivedVideoDraft(q, "  Scene  ", links));
		if (!initial.ok) throw new Error(JSON.stringify(initial.errors));
		const draft = initial.draft;
		expect(q).toMatchObject({
			localFrames: true,
			rateKey: `${model}:${pair}`,
			price: { dims: ["resolution", "sound"], seconds: "duration" },
			save: { seconds: 8 },
			d4: { d4: "open-absent" },
		});
		expect(buildDerivedVideoBody(q, draft).input).toEqual({
			prompt: "Scene",
			image_urls: links,
			generation_type: "frame",
			aspect_ratio: "16:9",
			resolution: "1080p",
			duration: 4,
			sound: true,
			enable_safety_checker: false,
		});
		const guidance = JSON.stringify(derivedVideoWording(q, buildDerivedVideoBody(q, draft).input));
		for (const part of ["Google", "JPEG", "PNG", "20 MB", "10 MB", "WebM", "MP4"])
			expect(guidance).toContain(part);
		for (const resolution of ["720p", "1080p"])
			for (const aspect_ratio of ["16:9", "9:16"])
				for (const duration of [4, 6, 8])
					for (const sound of [true, false]) {
						const choice = { ...draft, options: { resolution, aspect_ratio, duration, sound } };
						expect(validateDerivedVideoDraft(q, choice).ok).toBe(true);
						const { input } = buildDerivedVideoBody(q, choice);
						expect(input).toMatchObject(choice.options);
						expect(estimateDerivedPrice(feeds, q, input, now)).toMatchObject({
							status: "known",
							perRequest: String(duration * (sound ? audio : silent)),
						});
						const wording = JSON.stringify(derivedVideoWording(q, input));
						expect(wording).not.toContain(" × ");
						for (const part of [
							resolution,
							aspect_ratio,
							`${duration} seconds`,
							sound ? "Sound on" : "Sound off",
						])
							expect(wording).toContain(part);
					}
		for (const frames of [[], [links[0]], [...links, links[0]]])
			expect(validateDerivedVideoDraft(q, { ...draft, frames }).ok).toBe(false);
		for (const extra of [
			{ prompt: " " },
			{ prompt: "🥳".repeat(1001) },
			{ image_urls: links },
			{ references: links },
			{ reference_image_urls: links },
		])
			expect(validateDerivedVideoDraft(q, { ...draft, ...extra }).ok).toBe(false);
		expect(validateDerivedVideoDraft(q, { ...draft, prompt: "🥳".repeat(1000) }).ok).toBe(true);
		for (const bad of [
			{ generation_type: "frame" },
			{ generation_type: "reference" },
			{ aspect_ratio: "auto" },
			{ resolution: "4k" },
			{ duration: 5 },
			{ sound: "true" },
		])
			expect(
				validateDerivedVideoDraft(q, { ...draft, options: { ...draft.options, ...bad } }).ok,
			).toBe(false);
		expect(q.cells?.offered).toHaveLength(4);
		expect(q.cells?.held).toHaveLength(5);
		for (const held of q.cells?.held ?? [])
			expect(cellKind(q.key, held)).toBe(held.cell.resolution === "720p" ? "C" : "D");
	});
	test(`${model} fixes the three-reference mode and quotes only the sent seconds`, () => {
		const result = queueRow(row(model), reference);
		if (typeof result === "string") throw new Error(result);
		const q = result as VideoQueueRow;
		expect(q).toMatchObject({
			rateKey: `${model}:${reference}`,
			references: { min: 3, max: 3, wire: "image_urls" },
			save: { seconds: 8 },
			d4: { d4: "open-absent" },
		});
		const source = row(model);
		if (!source.references) throw Error(model);
		for (const bad of [{ min: 1 }, { max: 4 }, { wire: "reference_image_urls" }] as const)
			expect(
				queueRow({ ...source, references: { ...source.references, ...bad } }, reference),
			).toContain("evidence");
		expect(q.frames).toBeUndefined();
		expect(q.localFrames).toBeFalsy();
		expect(q.cells?.held.map((h) => h.cell.resolution)).toEqual(["4k", "4k"]);
		expect(createDerivedVideoDraft(q).references).toEqual(["", "", ""]);
		const refs = [...links, links[0]];
		const checked = validateDerivedVideoDraft(
			q,
			createDerivedVideoDraft(
				q,
				"  Scene  ",
				undefined,
				refs.map((url) => ` ${url} `),
			),
		);
		if (!checked.ok) throw Error(JSON.stringify(checked.errors));
		const draft = checked.draft;
		expect(draft.options).toEqual({ resolution: "1080p", aspect_ratio: "16:9", sound: true });
		const guidance = JSON.stringify(derivedVideoWording(q, buildDerivedVideoBody(q, draft).input));
		for (const part of ["WebM", "MP4", "unknown", "3 reference images", "8 seconds"])
			expect(guidance).toContain(part);
		for (const part of ["JPEG", "PNG", "20 MB", "10 MB"]) expect(guidance).not.toContain(part);
		expect(
			guidance.includes("Siluet infers the fixed ratios for image references from Google"),
		).toBe(model === "veo3.1-fast-official");
		for (const resolution of ["720p", "1080p"])
			for (const aspect_ratio of ["16:9", "9:16"])
				for (const sound of [true, false]) {
					const options = { resolution, aspect_ratio, sound };
					const choice = { ...draft, options };
					expect(validateDerivedVideoDraft(q, choice).ok).toBe(true);
					const { input } = buildDerivedVideoBody(q, choice);
					expect(input).toEqual({
						prompt: "Scene",
						image_urls: refs,
						generation_type: "reference",
						duration: 8,
						...options,
						enable_safety_checker: false,
					});
					expect(estimateDerivedPrice(feeds, q, input, now)).toMatchObject({
						status: "known",
						perRequest: String(8 * (sound ? audio : silent)),
					});
					const wording = JSON.stringify(derivedVideoWording(q, input));
					expect(wording).not.toContain(" × ");
					for (const part of [resolution, aspect_ratio, sound ? "Sound on" : "Sound off"])
						expect(wording).toContain(part);
				}
		for (const references of [
			[],
			[links[0]],
			links,
			[...refs, links[1]],
			["file:///image.png", ...links],
		])
			expect(validateDerivedVideoDraft(q, { ...draft, references }).ok).toBe(false);
		for (const extra of [
			{ frames: links },
			{ referenceVideo: links[0] },
			{ image_urls: refs },
			{ reference_image_urls: refs },
			{ prompt: " " },
			{ prompt: "🥳".repeat(1001) },
		])
			expect(validateDerivedVideoDraft(q, { ...draft, ...extra }).ok).toBe(false);
		for (const bad of [
			{ duration: 4 },
			{ duration: 8 },
			{ generation_type: "frame" },
			{ generation_type: "reference" },
			{ resolution: "4k" },
			{ aspect_ratio: "auto" },
			{ sound: "true" },
		])
			expect(
				validateDerivedVideoDraft(q, { ...draft, options: { ...draft.options, ...bad } }).ok,
			).toBe(false);
	});
	test(`${model} requires a fresh rate and the operation’s own basis`, () => {
		for (const operation of [pair, reference] as const) {
			const result = queueRow(row(model), operation);
			if (typeof result === "string") throw new Error(result);
			const q = result as VideoQueueRow;
			const { input } = buildDerivedVideoBody(
				q,
				createDerivedVideoDraft(q, "Scene", links, [...links, links[0]]),
			);
			const key = `${model}:${operation}`;
			for (const missing of [
				{ poyo: feeds.poyo },
				{
					...feeds,
					poyoBasis: { ...poyoBasis, digests: { ...poyoBasis.digests, [key]: "stale" } },
				},
			])
				expect(estimateDerivedPrice(missing, q, input, now).status).toBe("unknown");
			expect(estimateDerivedPrice(feeds, q, input, now + 365 * 86400000).status).toBe("unknown");
		}
	});
	test(`${model} requires matching ratio, tier and source pins`, () => {
		const explicit = explicitRatios.map((entry) =>
			entry.source.kind === "vendor"
				? { ...entry, source: { ...entry.source, tiers: ["720p"], ratios: ["9:16"] } }
				: entry,
		);
		const verdict = (resolution: string, aspect_ratio: string) =>
			cellVerdict(model, { resolution, aspect_ratio }, { explicit }, pair).state;
		expect(verdict("720p", "9:16")).toBe("offered");
		expect(verdict("720p", "16:9")).toBe("unknown");
		expect(verdict("1080p", "9:16")).toBe("unknown");
		for (const op of [pair, reference] as const) {
			for (const bad of [{ rest: "stale" }, { catalog: "stale" }, { basis: "stale" }])
				expect(queueRow({ ...row(model), ...bad }, op)).toContain("evidence");
			const entry = catalog.entries.find((e) => e.model_id === model) as CatalogEntry;
			const { manual, modelPage, api } = veoEvidence(model, op);
			const pages = pinned.pages;
			if (!pages) throw new Error("Missing page pins");
			for (const diff of [
				{ manifest: { ...pinned.manifest, [api.path]: "stale" } },
				...[manual, modelPage].map(({ url }) => ({
					pages: {
						...pages,
						[url]: {
							...pages[url],
							sha256: "stale",
						},
					},
				})),
			]) {
				const stale = deriveRow(row(model), model, entry, { ...pinned, ...diff });
				expect(queueRow(stale, op)).toContain("evidence");
			}
		}
	});
}
test("Quality binds its own three-image reference example independently of paired frames", () => {
	const model = "veo3.1-quality-official";
	const { ratio } = veoEvidence(model, reference);
	if (ratio?.source.kind !== "page" || !pinned.pages) throw Error(model);
	const { url } = ratio.source;
	const page = pinned.pages[url];
	const excerpt = page.ratios?.[model]?.[reference];
	if (!excerpt) throw Error(model);
	const entry = catalog.entries.find((e) => e.model_id === model) as CatalogEntry;
	for (const text of [
		excerpt.replace("generation_type: reference", "generation_type: frame"),
		excerpt.replace(/\n +[-] https:.*reference-3.jpg/, ""),
	]) {
		expect(text).not.toBe(excerpt);
		const ratios = { ...page.ratios, [model]: { [reference]: text } };
		const pages = { ...pinned.pages, [url]: { ...page, ratios } };
		const stale = deriveRow(row(model), model, entry, { ...pinned, pages });
		expect(frameRecordBinds(ratio, true, rows, pages)).toBeFalse();
		expect(queueRow(stale, reference)).toContain("evidence");
		expect(typeof queueRow(stale, pair)).toBe("object");
	}
});

test("Veo binds the same Google parameter and input guidance sections that drift watches", () => {
	const pages = [...frameSourcePages(), ...evidenceSourcePages()];
	const watched = (url: string) => pages.find((page) => page.url === url)?.quoted?.sections;
	expect(pages.filter((p) => p.url === vertexVeo31.url)).toHaveLength(1);
	for (const model of ["veo3.1-quality-official", "veo3.1-fast-official"]) {
		const evidence = veoEvidence(model, pair);
		if (!("parameters" in evidence)) throw Error(model);
		expect(evidence.sections).toHaveLength(4);
		expect(
			evidence.sections.every(
				(section) =>
					section.within?.from ===
					`Model ID ${model === "veo3.1-fast-official" ? "veo-3.1-fast-generate-001" : "veo-3.1-generate-001"}`,
			),
		).toBe(true);
		expect(watched(evidence.page)).toEqual(evidence.parameters.sections);
		for (const section of evidence.sections)
			expect(watched(evidence.google)).toContainEqual(section);
	}
});
