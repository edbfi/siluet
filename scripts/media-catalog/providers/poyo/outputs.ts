import { translator } from "../../../../src/lib/server/providers/poyo/catalog/image/translator";
import {
	type OutputNote,
	outputQuestions,
} from "../../../../src/lib/server/providers/poyo/catalog/outputs";
import { isLocalizedKey } from "../../../../src/lib/shared/image-studio/references";
import { queueingD4 } from "../../../../src/lib/shared/media-catalog/eligibility";
import { isFrameOperation } from "../../../../src/lib/shared/media-catalog/frame-roles";
import type { StatedType } from "../../../../src/lib/shared/media-catalog/queue-row";
import { releasedOperations } from "../../../../src/lib/shared/media-catalog/registry";
import type { DerivedOption } from "../../derived-row";
import type { BoundSchemas } from "./row-schema";
import { billingText, type RowEvidence, type RowSources } from "./row-sources";
import { seedance26, standardTextBound } from "./seedance26";

/** A Poyo.ai site model page, whose example response counts only under its checked conditions. */
const isModelPage = (url: string) =>
	/^https:\/\/poyo\.ai\/models\/[a-z0-9][a-z0-9-]*\/llms\.txt$/.test(url);

// Verified representatives keep their reviewed descriptors (spec, "Families and admission"), per
// released operation: H3 Max's text keeps its descriptor while its frame operations derive (G8).
const releasedPairs = new Set<string>(
	releasedOperations
		.filter(({ key }) => key.provider === "poyo")
		.map(({ key }) => `${key.model} ${key.operation}`),
);
const queueing = new Set(queueingD4);
/**
 * The operations whose output count derive evaluates: text-to-image, reference edits,
 * text-to-video (G7), the frame operations (G8) and reference-to-video (G8b) on a queueing D4 state
 * (closed-absent since G6), and background removal or translation in any D4 state. Ordinary masks, image sets,
 * SVG, GIF and the other video modes wait for their own slices.
 */
function evaluatesOutput(model: string, route: string | null, operation: string, d4: string) {
	if (operation === "image-background-removal" || operation === "image-translation") return true;
	return (
		(operation === "text-to-image" ||
			operation === "reference-image-edit" ||
			isLocalizedKey({ provider: "poyo", model, route, operation }) ||
			operation === "text-to-video" ||
			operation === "reference-to-video" ||
			isFrameOperation(operation)) &&
		queueing.has(d4)
	);
}

/**
 * Whether a reviewed note shows this mode returns one output: its quote stands in the bound
 * source at the bound digest. A quote missing from a source at its digest fails derivation; a
 * changed digest makes the note stale.
 */
function noted(
	model: string,
	operation: string,
	{ outputNotes: notes = [], descriptions = {}, manifest = {}, pages = {} }: RowSources,
	row: RowEvidence,
) {
	return notes.find((note) => {
		if (note.model !== model || note.operation !== operation) return false;
		const { source } = note;
		const [digest, texts]: [string | null | undefined, unknown[]] =
			source.kind === "openapi-info"
				? [manifest[source.spec], [descriptions[source.spec]]]
				: source.kind === "page"
					? [pages[source.url]?.sha256, [pages[source.url]?.outputs[model]?.[operation]]]
					: source.kind === "schema"
						? [row[source.source]?.sha256, [row[source.source]?.schema.description]]
						: [row.basis, billingText(row.billing)];
		if (digest !== source.sha256) return false;
		if (!note.quote || !texts.some((text) => typeof text === "string" && text.includes(note.quote)))
			throw new Error(`The ${model} ${operation} output note quotes text its source lacks.`);
		return source.kind !== "page" || modelPageProblem(note, pages) === null;
	});
}

/** The image operations a model page's one-output note may bind. */
const imageOperations = ["text-to-image", "reference-image-edit"];

/**
 * Why a note bound to a Poyo.ai model page is not evidence of one output, or null: it needs the
 * response-shape sentence beside its example in the same recorded section, and the page's
 * Output Schema verdict, checked at the page's pinned SHA-256, must be clean.
 */
function modelPageProblem(note: OutputNote, pages: NonNullable<RowSources["pages"]>) {
	if (note.source.kind !== "page" || !isModelPage(note.source.url)) return null;
	const page = pages[note.source.url];
	const text = page?.outputs[note.model]?.[note.operation];
	if (!note.shape || typeof text !== "string" || !text.includes(note.shape))
		return "the note quotes no response shape from its section";
	const verdict = page?.outputSchema;
	if (!verdict || verdict.sha256 !== page.sha256)
		return "the page's Output Schema is not checked at its pinned hash";
	// An image page binds only the image modes, and a video page only the video ones.
	const image = imageOperations.includes(note.operation);
	if (image !== (verdict.media === "image"))
		return image
			? "the page's Output Schema is not checked for one image"
			: "the page's Output Schema is checked for images, not video";
	if (note.operation === "reference-image-edit") {
		if (!verdict.edits) return "the page's edit prose is not checked";
		return verdict.problems[0] ?? verdict.edits[0] ?? null;
	}
	// The frame modes read their own prose (G8), and so does reference mode (G8b).
	if (isFrameOperation(note.operation)) {
		if (!verdict.frames) return "the page's frame-mode prose is not checked";
		return verdict.problems[0] ?? verdict.frames[0] ?? null;
	}
	if (note.operation === "reference-to-video") {
		if (!verdict.references) return "the page's reference-mode prose is not checked";
		return verdict.problems[0] ?? verdict.references[0] ?? null;
	}
	return verdict.problems[0] ?? null;
}

/**
 * The lowercase extension of the example video a model-page note quotes, or null without one. An
 * image's format comes from its row's options, not the example.
 */
const exampleContainer = (note: OutputNote) =>
	note.source.kind === "page" &&
	isModelPage(note.source.url) &&
	!imageOperations.includes(note.operation)
		? (/"file_url": "[^"]*\.([a-z0-9]+)"/i.exec(note.quote)?.[1]?.toLowerCase() ?? null)
		: null;

/** The condition a row's model-page note fails, as its pending reason names it. */
function pageCondition(model: string, operation: string, sources: RowSources) {
	const pages = sources.pages ?? {};
	for (const note of sources.outputNotes ?? []) {
		if (note.model !== model || note.operation !== operation || note.source.kind !== "page")
			continue;
		if (pages[note.source.url]?.sha256 !== note.source.sha256) continue;
		const problem = modelPageProblem(note, pages);
		if (problem) return problem;
	}
	return null;
}

export function deriveOutputs(schemas: BoundSchemas, options: readonly DerivedOption[]) {
	const { row, model, d4, sources, evidence, api } = schemas;
	// One output per request (spec), per operation: `n: 1` where a documented count field accepts
	// 1, or a note that the mode returns one output. Each evaluated operation without either takes
	// its own reason, so an edit without evidence never holds back the row's text-to-image.
	const counts: Record<string, 1 | null> = {};
	const outputPending: Record<string, string> = {};
	const expected: Record<string, StatedType> = {};
	const examples: Record<string, string> = {};
	if (row.media === "image" || row.media === "video") {
		const field = options.find((option) => option.kind === "count");
		const accepts =
			field &&
			(field.domain.values
				? field.domain.values.includes(1)
				: (field.domain.minimum ?? 1) <= 1 && (field.domain.maximum ?? 1) >= 1);
		for (const operation of row.operations) {
			if (
				!evaluatesOutput(model, row.route, operation, d4.d4) ||
				releasedPairs.has(`${model} ${operation}`)
			)
				continue;
			const key = `${model} ${operation}`;
			const note = accepts ? undefined : noted(model, operation, sources, evidence);
			if (
				model === translator.model &&
				operation === translator.operation &&
				(!api ||
					sources.manifest?.[api.spec] !== translator.openapi.sha256 ||
					[translator.guide, translator.page, translator.status].some(
						({ url, sha256 }) => sources.pages?.[url]?.sha256 !== sha256,
					))
			) {
				outputPending[operation] = "translation API contract needs review";
				continue;
			}
			if (
				model === "seedance-2.6" &&
				operation === "text-to-video" &&
				!standardTextBound(schemas)
			) {
				outputPending[operation] = "video guide needs review";
				continue;
			}
			if (note?.expected) expected[operation] = note.expected;
			const container = note && exampleContainer(note);
			if (container) examples[operation] = container;
			// A held page's example names no file: record it on each reviewed operation, with no count.
			const held = Object.values(sources.pages ?? {}).find(
				(page) => typeof page.examples?.[model]?.[operation] === "string",
			)?.examples?.[model]?.[operation];
			if (held && !container) examples[operation] = held;
			if (accepts) counts[operation] = 1;
			else if (note) counts[operation] = null;
			else if (model === "muse-video-2" || seedance26(model))
				outputPending[operation] = "output evidence awaits qualification";
			else
				outputPending[operation] = Object.hasOwn(outputQuestions, key)
					? `no evidence of one output: question ${outputQuestions[key]}`
					: Object.values(sources.pages ?? {}).some(
								(page) => page.outputs[model]?.[operation] === "silent",
							)
						? "no evidence of one output (page reviewed, silent)"
						: pageCondition(model, operation, sources)
							? `no evidence of one output: ${pageCondition(model, operation, sources)}`
							: "no evidence of one output";
		}
	}
	return {
		...(Object.keys(counts).length && { counts }),
		...(Object.keys(outputPending).length && { outputPending }),
		...(Object.keys(expected).length && { expected }),
		...(Object.keys(examples).length && { examples }),
	};
}
