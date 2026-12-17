import { type FormatRow, type OutputFormats, offeredFormats } from "./formats";
import projection from "./poyo-formats.json";

/** The derived Poyo.ai image rows the server reads for the released composer. */
export const poyoFormatRows = projection.rows as FormatRow[];
const rows = new Map(poyoFormatRows.map((row) => [row.model, row]));

/** Read the Seedream 5.5 row selected by composerRows in scripts/media-catalog/formats.ts. */
export function poyoOutputFormats(model: string): OutputFormats {
	const row = rows.get(model);
	if (!row) throw new Error(`${model} is a Poyo.ai model without a projected formats row.`);
	return offeredFormats(row.output_format);
}
