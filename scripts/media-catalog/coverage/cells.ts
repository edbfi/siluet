import { isHailuoFrame, isHailuoText } from "../../../src/lib/shared/media-catalog/hailuo";
import { isMagiKey } from "../../../src/lib/shared/media-catalog/magi";
import {
	type HeldCell,
	type OfferedCells,
	sameCell,
} from "../../../src/lib/shared/video-studio/cells";
import { cellRatio, idTier, labelFrame } from "../../../src/lib/shared/video-studio/frame-geometry";
import { fitsLabelFrame } from "../../../src/lib/shared/video-studio/frame-limits";
import { statedShape } from "../../../src/lib/shared/video-studio/frame-shape";
import type { Key } from "../assignment";
import type { DerivedRow } from "../derive";
import { frameCells } from "../holds";
import { c2CellItems, poyoFrameHeld, poyoFrameRatio } from "../providers/poyo/frame-cells";
import type { Offered } from "../verified";
import type { CoverageItem } from "./items";

/** One item per held frame cell, named by its fields and values; an alias is listed beside its value. */
export function cellItems(
	key: Key & { verified: boolean },
	slice: string,
	cells: OfferedCells,
): CoverageItem[] {
	return cells.held.map((held) => ({
		...key,
		// The 21:9 delivery hold belongs to G11a check 8, including on the G11b frame keys.
		slice: isMagiKey(key) && held.cell.aspect_ratio === "21:9" ? "G11a" : slice,
		option: cells.fields.join(" × "),
		values: cells.fields
			.map((field) =>
				[held.cell[field], ...(held.aliases && field in held.aliases ? [held.aliases[field]] : [])]
					.map((value) => JSON.stringify(value))
					.join(", "),
			)
			.join(" × "),
		...(held.state === "unknown"
			? { state: "unknown" as const, reason: held.reason, question: held.question }
			: {
					state: "pending" as const,
					reason: held.reason,
					...(held.envelope && { envelope: true as const }),
				}),
	}));
}

/** Classify held and omitted cells against Gallery limits. */
export function cellKind(key: Key, held: HeldCell): "C" | "D" {
	if (held.state === "pending" && held.envelope) return "D";
	const { resolution } = held.cell;
	const rawRatio = cellRatio(held.cell);
	const tier =
		typeof resolution === "string" ? resolution.toLowerCase() : idTier(key.model)?.toLowerCase();
	const raw = rawRatio === undefined ? undefined : String(rawRatio);
	const ratio = key.provider === "poyo" ? poyoFrameRatio(key, raw) : raw;
	if (key.provider === "poyo" && poyoFrameHeld(key, held, tier)) return "D";
	if (tier === undefined || ratio === undefined) return "C";
	if (["auto", "adaptive"].includes(ratio.toLowerCase()) && statedShape(tier) === null) return "D";
	const frame = labelFrame(tier, ratio);
	return frame && !fitsLabelFrame(frame) ? "D" : "C";
}

/** Each held cell is one item, and so is each documented cell the composer leaves out. */
export function cellObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	slice: string,
	celled: OfferedCells,
	choices: Record<string, Offered> | undefined,
	cellKinds: Map<CoverageItem, "C" | "D">,
) {
	const items: CoverageItem[] = [];
	const cellItem = (held: HeldCell) => {
		const [item] = cellItems(key, slice, { ...celled, held: [held] });
		cellKinds.set(item, cellKind(key, held));
		items.push(item);
	};
	for (const held of celled.held) cellItem(held);
	for (const item of c2CellItems(key, slice, celled)) {
		if (item.state === "pending") cellKinds.set(item, "D");
		items.push(item);
	}
	const named = [...celled.offered, ...celled.held.map((held) => held.cell)];
	// A tier sent on another wire, such as Kling's `mode`, is no frame-bearing field: it joins
	// the documented grid with its own documented values, so each of its cells is named too.
	const documented = frameCells(row, key.operation);
	let grid = documented.cells.map(({ cell }) => cell);
	const fields = [...documented.fields];
	// A frame field the composer's cells leave out because the row sends one value, such as
	// Kling 4.0's `dynamic_range: "sdr"`, keeps only that value's cells; the option's held
	// values (`hdr`) are counted once, as that option's own items. It projects only while
	// Queue's actual offer is that same single value.
	for (const field of documented.fields.filter((name) => !celled.fields.includes(name))) {
		const option = row.options.find((candidate) => candidate.field === field);
		const sent = option?.domain.values?.filter((value) => !option.held?.values.includes(value));
		const offer = choices?.[field];
		const actual = offer && "values" in offer ? offer.values : undefined;
		if (sent?.length !== 1 || actual?.length !== 1 || actual[0] !== sent[0]) continue;
		grid = grid.filter((cell) => cell[field] === sent[0]).map(({ [field]: _, ...rest }) => rest);
		fields.splice(fields.indexOf(field), 1);
	}
	for (const field of celled.fields.filter((name) => !fields.includes(name))) {
		const values = row.options.find((option) => option.field === field)?.domain.values;
		if (!values?.length) continue;
		fields.push(field);
		grid = grid.flatMap((cell) =>
			values.map((value) => ({ ...cell, [field]: value as string | number | boolean })),
		);
	}
	// Both Hailuo guides list 1080P only at 6 s. The separate 512P × 6 s refusal still counts.
	if (isHailuoText(key) || isHailuoFrame(key))
		grid = grid.filter((cell) => cell.resolution !== "1080P" || cell.duration === 6);
	for (const cell of grid)
		if (!named.some((other) => sameCell(fields, other, cell)))
			cellItem({ cell, state: "pending", reason: "not offered by the composer" });
	return items;
}
