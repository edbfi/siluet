import {
	fitsCanvas,
	type LayerRun,
	type LayerText,
	layerBox,
} from "../../../shared/gallery/positioned-layers";
import { isRecord } from "../connection-check";

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");
const styleFlags = [
	"bold",
	"italic",
	"underline",
	"strikethrough",
	"shadow",
	"translucent",
] as const;

/** Parse the optional Poyo text into display data. Every field and collection has a local bound. */
export function privateLayerText(
	entry: { name: unknown; description: unknown; ocr?: unknown },
	width: number,
	height: number,
	key: string,
): LayerText {
	const result: LayerText = {};
	const omit = () => {
		result.omitted = true;
		return undefined;
	};
	const unsafe = (value: string) =>
		Boolean(key && value.includes(key)) ||
		// Match from the last letter of a scheme so successive matches never rescan a long run.
		/(?:[a-z][0-9+.-]*:\/\/|\bwww\.|\bbearer\s+|[?&](?:token|signature|x-amz-|x-goog-))/i.test(
			value,
		);
	const text = (value: unknown, bytes: number) => {
		if (value == null) return undefined;
		if (typeof value !== "string" || byteLength(value) > bytes || !value.trim() || unsafe(value))
			return omit();
		return value;
	};
	const list = (value: unknown, max: number): unknown[] => {
		if (value == null) return [];
		if (!Array.isArray(value) || value.length > max) return omit() ?? [];
		return value;
	};
	const name = text(entry.name, 160);
	const description = text(entry.description, 1_024);
	if (name) result.name = name;
	if (description) result.description = description;
	if (entry.ocr == null) return result;
	if (!isRecord(entry.ocr)) {
		omit();
		return result;
	}
	const fullText = text(entry.ocr.text, 4_096);
	const lines: NonNullable<LayerText["ocr"]>["lines"] = [];
	for (const line of list(entry.ocr.lines, 32)) {
		const bounds = isRecord(line) && line.bounding_box;
		const box = isRecord(bounds) && layerBox(bounds.absolute);
		if (!isRecord(line) || !box || !fitsCanvas(box, width, height)) {
			omit();
			continue;
		}
		const runs: LayerRun[] = [];
		for (const run of list(line.runs, 16)) {
			if (!isRecord(run)) {
				omit();
				continue;
			}
			const value = text(run.text, 512);
			if (!value) {
				omit();
				continue;
			}
			const style: NonNullable<LayerRun["style"]> = {};
			if (isRecord(run.style)) {
				const family = text(run.style.similar_font_family, 100);
				if (family) style.similar_font_family = family;
				const color = run.style.foreground_color;
				if (color != null) {
					if (typeof color === "string" && /^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(color))
						style.foreground_color = color;
					else omit();
				}
				for (const flag of styleFlags) {
					const value = run.style[flag];
					if (typeof value === "boolean") style[flag] = value;
					else if (value != null) omit();
				}
			} else if (run.style != null) omit();
			runs.push({ text: value, ...(Object.keys(style).length && { style }) });
		}
		if (unsafe(runs.map(({ text }) => text).join(""))) omit();
		else lines.push({ box, runs });
	}
	const ocr = { ...(fullText && { text: fullText }), lines };
	// Use a per-member ceiling below the private metadata budget even at the initial maximum.
	if (byteLength(JSON.stringify({ ...result, ocr, omitted: true })) > 16 * 1024) omit();
	else if (fullText || lines.length) result.ocr = ocr;
	return result;
}
