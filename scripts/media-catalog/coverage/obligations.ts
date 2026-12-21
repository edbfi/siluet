import {
	imageVerifiedOperations,
	videoVerifiedOperations,
} from "../../../src/lib/shared/media-catalog/derived-verified";
import { optionClass } from "../../../src/lib/shared/media-catalog/eligibility";
import { seedanceOperation } from "../../../src/lib/shared/media-catalog/registry";
import { q, sameKey } from "../assignment";
import { type DerivedRow, excludedOn } from "../derive";
import { operationOptions } from "../domains";
import { poyoActionFields } from "../providers/poyo/inputs";
import { queueProjection } from "../queue";
import { toapisQueueRows } from "../toapis-derive";
import { happyWan4kHolds, toapisVideoOptions } from "../toapis-video-coverage";
import { queueRowOffered, type VerifiedOptions, verifiedOptions } from "../verified";
import { cellObligations } from "./cells";
import { inputObligations } from "./inputs";
import { type CoverageItem, frameBearing, untestedClasses } from "./items";
import { keyReasons } from "./keys";
import type { operationCoverage } from "./operations";
import { optionObligations } from "./options";

/**
 * The composer choices of every Queue-eligible derived key that is not verified: each is
 * contract-covered through its family's verified adapter.
 */
export function contractOptions(rows: DerivedRow[]): readonly VerifiedOptions[] {
	const verified = verifiedOptions(rows);
	const poyo = queueProjection(rows)
		.rows.filter(({ key }) => !verified.some((entry) => sameKey(entry.key, key)))
		.map((queued) => ({
			key: queued.key,
			offered: queueRowOffered(queued),
			// A video row's held cells are its own items, not per-field gaps.
			...(queued.cells && { cells: queued.cells }),
		}));
	return [
		...poyo,
		...[
			...toapisQueueRows().map((row) => ({ key: row.key, offered: queueRowOffered(row) })),
			...toapisVideoOptions,
		].filter(({ key }) => !verified.some((entry) => sameKey(entry.key, key))),
	];
}

/** Expand one operation in inventory order: the key, creator options, media inputs and cells. */
export function operationObligations(
	operation: ReturnType<typeof operationCoverage>,
	offered: readonly VerifiedOptions[],
	imageClasses: readonly string[],
) {
	const { key, row, slice, eligible, verdict, frameHold } = operation;
	const items = [operation.item];
	// Each held cell's kind (C or D), by its item.
	const cellKinds = new Map<CoverageItem, "C" | "D">();
	if (row && !verdict) {
		const offer = (eligible ? [eligible] : offered).find((entry) => sameKey(entry.key, key));
		const choices = offer?.offered;
		const covered = key.verified ? "verified" : eligible ? "contract-covered" : null;
		// A field a reviewed exclusion removes from this operation is not one of its options.
		const excluded = excludedOn(row, key.operation);
		// A covered key with frame cells names each documented combination it does not offer by
		// the cell, so its frame fields carry no per-field gap item.
		const cells = offer?.cells;
		const celled = covered && cells && !keyReasons(row, key.operation).length ? cells : undefined;
		const representative = key.verified
			? (row.media === "video" ? videoVerifiedOperations : imageVerifiedOperations).find((entry) =>
					sameKey(entry.key, key),
				)
			: undefined;
		const actionField = poyoActionFields(key, slice);
		for (const option of operationOptions(row, key.operation).filter(
			({ field }) => !excluded.has(field),
		)) {
			if (actionField && !actionField(option.field)) continue;
			// An edit verified for local WebP doesn't verify a new free-text field. Only
			// the representative for that class verifies it; siblings inherit the contract.
			const name = optionClass(option);
			// Released Seedance has no derived representative. Its search tool inherits Hailuo's class.
			const optionCoverage =
				(option.field === "tools" && sameKey(key, seedanceOperation.key)) ||
				(representative &&
					(representative.classOptionsOnly ||
						name === untestedClasses.freeText ||
						option.field === "tools") &&
					!representative.classes.includes(name))
					? "contract-covered"
					: covered;
			const made = optionObligations(key, row, option, choices, slice, optionCoverage).filter(
				(item) =>
					!celled?.fields.includes(option.field) ||
					item.state === "verified" ||
					item.state === "contract-covered",
			);
			// A frame-held key's frame-bearing items have no path either (question 11), under the frame
			// slice and sentence even where an output hold is read first (G8b).
			items.push(
				...(frameHold && frameBearing.has(option.field)
					? made.map(
							(item): CoverageItem =>
								item.state === "unknown"
									? item
									: {
											...item,
											slice: q("documented frame size"),
											state: "unknown",
											reason: frameHold,
											question: 11,
										},
						)
					: made),
			);
		}
		items.push(...happyWan4kHolds(key, slice));
		items.push(...inputObligations(key, row, slice, covered, imageClasses));
		if (celled) items.push(...cellObligations(key, row, slice, celled, choices, cellKinds));
	} else if (key.verified)
		items.push({
			...key,
			slice,
			option: "*",
			state: "pending",
			reason: "page options not yet typed in a descriptor",
		});
	return { ...operation, items, cellKinds };
}
