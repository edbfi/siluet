import type {
	ExplicitRatio,
	InputFollowing,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import {
	type FrameRoleNote,
	type FrameSlot,
	isFrameOperation,
	slotsFor,
} from "../../../../src/lib/shared/media-catalog/frame-roles";
import type { Schema } from "../../../../src/lib/shared/media-catalog/schema";
import { referenceOperations } from "../../../../src/lib/shared/video-studio/poyo-references";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import catalog from "../../sources/poyo-ecfa180.json";
import openapi from "../../sources/poyo-openapi-2026-12-14.json";
import { videoReferenceWire } from "./references";
import type { RowSources } from "./row-sources";
import { ownDeclaration, quoted } from "./schema-fields";

/**
 * Whether an example request sends non-empty media on a wire and an explicit `W:H` `aspect_ratio`,
 * in JSON or YAML, and names only the record's own model, each on the excerpt's one line for it
 * (G8b, rule (b)).
 */
function exampleSends(excerpt: string, wire: "image_urls" | "reference_image_urls", model: string) {
	const text = excerpt.replace(/\r\n/g, "\n");
	const lines = text.split("\n");
	// The wire, `aspect_ratio` and `model` each appear on exactly one line of the excerpt, so
	// another block or prose cannot lend the example its media, its ratio or its model.
	const once = (key: RegExp) => lines.filter((line) => key.test(line)).length === 1;
	// The Flux manual folds the URL onto the next line. A bare YAML >- is an empty value.
	const media =
		once(new RegExp(`(^|[^\\w])${wire}\\b`)) &&
		(new RegExp(`(^|\\n)\\s*"${wire}": \\[\\s*"`).test(text) ||
			new RegExp(`(^|\\n)\\s*${wire}:\\n\\s+- (?:>-\\n[ \\t]+https?://\\S+|[^>|\\s])`).test(text));
	// An explicit `W:H` ratio only: `auto` or `adaptive` leaves the output shape to the provider.
	// In YAML only a `#` after whitespace starts a comment; `9:16#x` is one plain string.
	const ratioLines = lines.filter((line) => line.includes("aspect_ratio"));
	const ratio =
		ratioLines.length === 1 &&
		(/^\s*"aspect_ratio": "[1-9]\d*:[1-9]\d*",?[ \t]*$/.test(ratioLines[0]) ||
			/^\s*aspect_ratio: (['"]?)[1-9]\d*:[1-9]\d*\1(?:[ \t]+#.*|[ \t]*)$/.test(ratioLines[0]));
	const named = [...text.matchAll(/(?:"model": "|(?:^|\n)\s*model: )([^"\n]+)/g)].map((match) =>
		match[1].trim(),
	);
	return media && ratio && named.length === 1 && named[0] === model;
}

/** Whether a value stands whole in a vendor's words: `9:1` not in `9:16`, `80p` not in `480P`. */
const statedWhole = (value: string, words: string) =>
	new RegExp(`(?<![\\w:])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w:])`, "i").test(
		words,
	);

/** A reference mode's prose must name reference mode (G8b, rule (a)). */
const namesReferenceMode = (quote: string) => /reference/i.test(quote);

/**
 * Whether a frame record still stands where it was read (G8): a page's words in its review at the
 * pinned digest (`following`, or `ratios` per operation for an explicit-ratio record), or a field's
 * description in the row's catalog or REST schema at that schema's digest. An explicit-ratio
 * `example` must send non-empty media (`image_urls` for frames, the reviewed wire for a
 * reference mode) with an explicit `W:H` `aspect_ratio` (never `auto` or `adaptive`) on the
 * excerpt's only `aspect_ratio` line, in JSON or YAML, and name its own model; a reference mode's
 * `prose` must name reference mode (G8b). A stale record would widen a row beyond its evidence.
 */
export function frameRecordBinds(
	record: InputFollowing | ExplicitRatio,
	explicit: boolean,
	rows: readonly DerivedRow[],
	pages: NonNullable<RowSources["pages"]>,
) {
	const { source } = record;
	const row = rows.find(({ model }) => model === record.model);
	if (!row || !record.operations.every((operation) => row.operations.includes(operation)))
		return false;
	const rule = "rule" in record ? record.rule : undefined;
	const reference = record.operations.some((operation) => referenceOperations.includes(operation));
	if (reference && rule === "prose" && !namesReferenceMode(source.quote ?? "")) return false;
	// A vendor's pages tie the ratio by prose alone: the quote must stand in one of them, and so
	// must each tier and ratio the record covers.
	if (source.kind === "vendor") {
		const words = source.sources.map((page) => page.quote).join("\n");
		const stated = (value: string) => statedWhole(value, words);
		return (
			explicit &&
			rule === "prose" &&
			source.sources.some((page) => page.quote.split("\n").includes(source.quote)) &&
			source.tiers.length > 0 &&
			source.ratios.length > 0 &&
			[...source.tiers, ...source.ratios].every(stated)
		);
	}
	if (source.kind === "page") {
		const page = pages[source.url];
		if (page?.sha256 !== source.sha256) return false;
		if (!explicit) return !!page.following?.[record.model]?.includes(source.quote);
		return record.operations.every((operation) => {
			const text = page.ratios?.[record.model]?.[operation];
			if (typeof text !== "string" || !text.includes(source.quote)) return false;
			if (rule === "prose") return true;
			if ("exampleSha256" in record && sha256(text) !== record.exampleSha256) return false;
			const wire = referenceOperations.includes(operation)
				? videoReferenceWire(record.model, operation)
				: "image_urls";
			return exampleSends(text, wire, record.model);
		});
	}
	const digest = source.source === "catalog" ? row.catalog : row.rest;
	if (digest !== source.sha256) return false;
	const schema = (
		source.source === "catalog"
			? catalog.entries.find((entry) => entry.model_id === row.model)?.input_schema
			: (openapi.schemas as Record<string, Schema>)[source.sha256]
	) as Schema | undefined;
	const description = ownDeclaration(schema ?? null, source.field)?.description;
	const auto = "auto" in record ? record.auto : undefined;
	// A vendor's words on `auto` stand in its watched pages, not in the row's schema.
	const vendor = "autoSources" in record ? record.autoSources : undefined;
	if (auto && vendor) {
		if (!vendor.some((page) => page.quote.split("\n").some((line) => line.includes(auto))))
			return false;
		const words = vendor
			.map((page) => page.quote)
			.join("\n")
			.toLowerCase();
		const value = "autoValue" in record ? record.autoValue : undefined;
		const tiers = "autoTiers" in record ? record.autoTiers : undefined;
		if (!value || !tiers?.length || ![value, ...tiers].every((item) => statedWhole(item, words)))
			return false;
	} else if (auto && !(typeof description === "string" && description.includes(auto))) return false;
	// Only a ratio record, whose `aspect_ratio` may have no description, binds without a quote.
	if (!source.quote) return source.kind === "ratio";
	return typeof description === "string" && description.includes(source.quote);
}

/** A frame role note binds when its model and catalog digest are this row's. */
export const frameBinds = (note: FrameRoleNote, row: { model: string; catalog: string | null }) =>
	note.model === row.model && note.schemaSha256 === row.catalog;

/**
 * Each frame operation's slots, where bound role notes quote every role it sends. Each slot's quote
 * must stand in the catalog's description of its wire, or in its page's review under `roles` at
 * the page's pinned digest; otherwise derivation fails until the note is reviewed again.
 */
export function framesOf(
	model: string,
	operations: readonly string[],
	schema: Schema,
	digest: string,
	{ frameRoleNotes: notes = [], pages = {} }: RowSources,
) {
	const bound = notes.filter((note) => frameBinds(note, { model, catalog: digest }));
	for (const note of bound)
		for (const slot of note.slots) {
			const name = `The ${model} ${note.operation} ${slot.wire} role note`;
			if (note.page) {
				const page = pages[note.page.url];
				const text = page?.roles?.[model]?.[slot.wire];
				if (
					page?.sha256 !== note.page.sha256 ||
					typeof text !== "string" ||
					!slot.quote ||
					!text.includes(slot.quote)
				)
					throw new Error(`${name} quotes page text its pinned review lacks.`);
			} else quoted(slot.quote, ownDeclaration(schema, slot.wire), name);
		}
	const frames: Record<string, readonly FrameSlot[]> = {};
	for (const operation of operations.filter(isFrameOperation)) {
		const slots = slotsFor(
			bound.filter((note) => note.operation === operation),
			operation,
		);
		if (slots) frames[operation] = slots;
	}
	return Object.keys(frames).length ? frames : undefined;
}
