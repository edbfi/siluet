import type {
	ExplicitRatio,
	InputFollowing,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { explicitRatios } from "../../../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { inputFollowing } from "../../../../src/lib/server/providers/poyo/catalog/frames/input-following";
import {
	documentedTiers,
	heldTiers,
} from "../../../../src/lib/server/providers/poyo/catalog/image/tiers";
import {
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../../../src/lib/server/providers/poyo/catalog/overrides";
import {
	type ReferenceNote,
	type RoleNote,
	reviewedReferenceNotes,
	reviewedRoleNotes,
} from "../../../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../../../src/lib/server/providers/poyo/catalog/rules";
import { videoDispositions } from "../../../../src/lib/server/providers/poyo/catalog/video/dispositions";
import { omniClipPins } from "../../../../src/lib/server/providers/poyo/omni-clips";
import { wanGuidancePins } from "../../../../src/lib/server/providers/poyo/wan-guidance";
import {
	type DerivedVerifiedOperation,
	derivedVerifiedOperations,
} from "../../../../src/lib/shared/media-catalog/derived-verified";
import { frameRoleNotes } from "../../../../src/lib/shared/media-catalog/frame-role-notes";
import type { FrameRoleNote } from "../../../../src/lib/shared/media-catalog/frame-roles";
import type {
	ConstructDisposition,
	ReviewedRule,
} from "../../../../src/lib/shared/media-catalog/schema";
import { sameCell } from "../../../../src/lib/shared/video-studio/cells";
import type { DerivedRow, Json } from "../../derived-row";
import { excludedOn, narrowedDomain } from "../../domains";
import type { VerifiedOptions } from "../../verified";
import { frameBinds, frameRecordBinds } from "./frames";
import { pageBinds, referenceBinds, roleBinds } from "./references";
import { pinned, type RowSources } from "./row-sources";

/**
 * Reviewed overrides, field exclusions, reference notes, rules and construct dispositions that
 * bind no derived row. After a re-pin changes a schema or a page, such an entry would silently stop
 * narrowing, typing, checking or clearing, so derivation fails until it is re-reviewed. Overrides
 * and exclusions bind their model's catalog hash, and a page-sourced override its page's reviewed
 * digest too; a reference note its source's digest, model and operation; a rule its source's
 * digest; a disposition its source's digest on every model it names.
 */
export function staleBindings(
	rows: readonly DerivedRow[],
	bound: readonly {
		model: string;
		field: string;
		schemaSha256: string;
		page?: { url: string; sha256: string };
	}[] = [...reviewedOverrides, ...reviewedFieldExclusions, ...documentedTiers, ...heldTiers],
	notes: readonly ReferenceNote[] = reviewedReferenceNotes,
	rules: readonly ReviewedRule[] = reviewedRules,
	dispositions: readonly ConstructDisposition[] = videoDispositions,
	pages: NonNullable<RowSources["pages"]> = pinned.pages ?? {},
	roleNotes: readonly RoleNote[] = reviewedRoleNotes,
	frameNotes: readonly FrameRoleNote[] = frameRoleNotes,
	following: readonly InputFollowing[] = inputFollowing,
	explicit: readonly ExplicitRatio[] = explicitRatios,
) {
	const digestOf = (row: DerivedRow, source: "catalog" | "rest") =>
		source === "catalog" ? row.catalog : row.rest;
	return [
		...bound
			.filter(
				(entry) =>
					!rows.some((row) => row.model === entry.model && row.catalog === entry.schemaSha256),
			)
			.map((entry) => `${entry.model} ${entry.field}`),
		...bound
			.filter((entry) => entry.page && pages[entry.page.url]?.sha256 !== entry.page.sha256)
			.map((entry) => `${entry.model} ${entry.field} (page ${entry.page?.url})`),
		...dispositions
			.filter(
				(entry) =>
					!entry.models.every((model) =>
						rows.some(
							(row) => row.model === model && digestOf(row, entry.source) === entry.schemaSha256,
						),
					),
			)
			.map((entry) => `${entry.id} (disposition)`),
		...notes
			.filter((note) => !rows.some((row) => referenceBinds(note, row)))
			.map((note) => `${note.model} ${note.wire ?? "image_urls"} (${note.source} note)`),
		...notes
			.filter((note) => note.page && !pageBinds(note, pages))
			.map((note) => `${note.model} ${note.wire ?? "image_urls"} (page ${note.page?.url})`),
		...roleNotes
			.filter((note) => !rows.some((row) => roleBinds(note, row, pages)))
			.map((note) => `${note.model} ${note.wire} (${note.source} role note)`),
		...frameNotes
			.filter(
				(note) =>
					!rows.some((row) => frameBinds(note, row) && row.operations.includes(note.operation)) ||
					(!!note.page && pages[note.page.url]?.sha256 !== note.page.sha256),
			)
			.map((note) => `${note.model} ${note.operation} (frame role note)`),
		...following
			.filter((record) => !frameRecordBinds(record, false, rows, pages))
			.map((record) => `${record.model} ${record.operations.join(", ")} (frame record)`),
		...explicit
			.filter((record) => !frameRecordBinds(record, true, rows, pages))
			.map((record) => `${record.model} ${record.operations.join(", ")} (ratio note)`),
		// A sibling (including an unqualified vector ID) can retain the old hash.
		// Report the first changed model for each stale rule.
		...rules.flatMap((rule) => {
			const changed = (rule.models ?? [rule.model]).find(
				(model) =>
					!rows.some(
						(row) => row.model === model && digestOf(row, rule.source) === rule.schemaSha256,
					),
			);
			return changed ? [`${changed} ${rule.field ?? "input"} (${rule.source} rule)`] : [];
		}),
	];
}

/**
 * Each verified representative's reviewed choices must lie within its derived row. A
 * representative verified on the derived path is matched by model and operation, so an edit key
 * is never vouched for by its model's text-to-image entry.
 */
export function crossCheck(
	rows: DerivedRow[],
	verified: readonly VerifiedOptions[],
	operations: readonly DerivedVerifiedOperation[] = derivedVerifiedOperations,
) {
	for (const { key, offered, cells } of verified) {
		if (key.provider !== "poyo") continue;
		const row = rows.find(({ model }) => model === key.model);
		if (!row) throw new Error(`${key.model} has no derived row.`);
		// A released operation is declared; a representative verified on the derived path may be any
		// queueing state, as long as its row's state is the one it was verified with.
		const derived = operations.find(
			(entry) =>
				entry.key.provider === key.provider &&
				entry.key.model === key.model &&
				entry.key.operation === key.operation,
		);
		const expected = derived?.evidence.d4 ?? "declared";
		if (row.d4.d4 !== expected || !row.operations.includes(key.operation))
			throw new Error(`${key.model} disagrees with its derived row.`);
		const excluded = excludedOn(row, key.operation);
		// Each offered value lies in the narrowed domain: a reviewed override removes it.
		const narrowed = (field: string) => {
			const option = excluded.has(field)
				? undefined
				: row.options.find((candidate) => candidate.field === field);
			if (!option) throw new Error(`${key.model} offers undocumented ${field}.`);
			return narrowedDomain(row, option, key.operation);
		};
		if (cells) {
			for (const cell of [...cells.offered, ...cells.held.map((held) => held.cell)])
				for (const field of cells.fields)
					if (!narrowed(field).values?.includes(cell[field] as Json))
						throw new Error(
							`${key.model} ${field} offers or holds ${JSON.stringify(cell[field])} outside its documented domain.`,
						);
			const both = cells.offered.find((cell) =>
				cells.held.some((held) => sameCell(cells.fields, held.cell, cell)),
			);
			if (both) throw new Error(`${key.model} both offers and holds ${JSON.stringify(both)}.`);
		}
		for (const [field, choice] of Object.entries(offered)) {
			const domain = narrowed(field);
			const color = row.options.some((option) => option.field === field && option.kind === "color");
			const offersColor = "rgb" in choice;
			if (color !== offersColor)
				throw new Error(`${key.model} ${field} differs from its reviewed RGB control.`);
			if (offersColor) continue;
			const outside =
				"values" in choice
					? choice.values.filter((value) => !domain.values?.includes(value as Json))
					: "maxCodePoints" in choice
						? domain.maxLength !== undefined && choice.maxCodePoints > domain.maxLength
							? [choice.maxCodePoints]
							: []
						: "maxBytes" in choice
							? []
							: [choice.minimum, choice.maximum].filter(
									(value) =>
										(domain.minimum !== undefined && value < domain.minimum) ||
										(domain.maximum !== undefined && value > domain.maximum),
								);
			if (outside.length)
				throw new Error(
					`${key.model} ${field} offers ${JSON.stringify(outside)} outside its documented domain.`,
				);
		}
	}
}

const clipPins = {
	...Object.fromEntries(
		Object.entries(wanGuidancePins).map(([model, pin]) => [
			model,
			{
				...pin,
				catalog: "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b",
				rest: "9997b8bed51e8cc454f1cc9c6f2304bf0f18e607c386f5eba20faaf93984887c",
			},
		]),
	),
	...omniClipPins,
};

/** A re-pin must recheck the full clip operation, including the role and cross-field prose. */
export function checkClipEvidence(rows: readonly DerivedRow[], sources: RowSources = pinned) {
	for (const [model, pin] of Object.entries(clipPins)) {
		const row = rows.find((candidate) => candidate.model === model);
		if (
			row?.spec !== pin.spec ||
			row.catalog !== pin.catalog ||
			row.rest !== pin.rest ||
			sources.manifest?.[pin.spec] !== pin.openapi ||
			sources.pages?.[pin.page]?.sha256 !== pin.output ||
			("manual" in pin && sources.pages?.[pin.manual]?.sha256 !== pin.guide) ||
			!row.inputs.includes("reference_video_urls")
		)
			throw new Error(`Recheck ${model} video guidance evidence before deriving.`);
	}
}
