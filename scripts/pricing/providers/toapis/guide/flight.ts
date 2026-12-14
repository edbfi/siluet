import { isRecord } from "./quotes.ts";
import { byTag, findAll, type Node } from "./tree.ts";

// One Next.js flight chunk: self.__next_f.push([1,"<JSON string literal>"]).
const flightChunk = /^self\.__next_f\.push\(\[\d+(?:,("(?:[^"\\]|\\.)*"))?\]\)$/;
const quoteMarker = "initialPricingRatesByModel";

/** The JSON object that starts at `start`, by bracket depth outside strings. */
function jsonObjectAt(text: string, start: number): string | undefined {
	if (text[start] !== "{") return;
	let depth = 0;
	let inString = false;
	for (let at = start; at < text.length; at++) {
		const character = text[at];
		if (inString) {
			if (character === "\\") at++;
			else if (character === '"') inString = false;
		} else if (character === '"') inString = true;
		else if (character === "{" || character === "[") depth++;
		else if (character === "}" || character === "]") {
			depth--;
			if (depth === 0) return text.slice(start, at + 1);
		}
	}
}

/** Native JSON parsing validates the syntax first. Only object keys have a colon after them. */
const jsonTokens = /("(?:[^"\\]|\\.)*")([ \t\r\n]*:[ \t\r\n]*)?|[{}]/g;

function hasDuplicateProperties(json: string): boolean {
	const objects: Set<string>[] = [];
	for (const [token, literal, property] of json.matchAll(jsonTokens)) {
		if (token === "{") objects.push(new Set());
		else if (token === "}") objects.pop();
		else if (property) {
			const name: string = JSON.parse(literal);
			const fields = objects[objects.length - 1];
			if (fields.has(name)) return true;
			fields.add(name);
		}
	}
	return false;
}

/** Flight model rows end at a newline. A T row has a hexadecimal UTF-8 byte length instead. */
function* flightModelRows(payload: string): Iterable<string> {
	const bytes = Buffer.from(payload);
	const invalid = new Error("Invalid Flight record.");
	let start = 0;
	while (start < bytes.length) {
		const colon = bytes.indexOf(":", start);
		if (colon < 0 || !/^[0-9a-f]*$/.test(bytes.toString("utf8", start, colon))) {
			throw invalid;
		}
		const body = colon + 1;
		if (bytes[body] === "T".charCodeAt(0)) {
			const comma = bytes.indexOf(",", body + 1);
			if (comma < 0) throw invalid;
			const length = bytes.toString("utf8", body + 1, comma);
			if (!/^[0-9a-f]+$/.test(length)) throw invalid;
			start = comma + 1 + Number.parseInt(length, 16);
			if (start > bytes.length) throw invalid;
		} else {
			const end = bytes.indexOf("\n", body);
			if (end < 0) throw invalid;
			const row = bytes.toString("utf8", body, end);
			if (/^[ \t\r]*[[{]/.test(row)) yield row;
			start = end + 1;
		}
	}
}

function readStandardQuoteJson(payload: string, title: string): string {
	const rateMaps: { row: string; json: string }[] = [];
	try {
		for (const row of flightModelRows(payload)) {
			// Only scan keys in valid JSON. Preserve their original spelling to detect duplicates
			// that JSON.parse would collapse in the enclosing record or in the rate map.
			JSON.parse(row);
			for (const match of row.matchAll(jsonTokens)) {
				if (match[2] && JSON.parse(match[1]) === quoteMarker) {
					rateMaps.push({ row, json: jsonObjectAt(row, match.index + match[0].length) ?? "" });
				}
			}
		}
	} catch {
		throw new Error(`Unreadable ToAPIs ${title} quote data.`);
	}
	if (rateMaps.length !== 1)
		throw new Error(`The ToAPIs ${title} quote data is ambiguous or missing.`);
	const { row, json } = rateMaps[0];
	if (hasDuplicateProperties(row)) {
		throw new Error(`The ToAPIs ${title} quote data has duplicate JSON properties.`);
	}
	return json;
}

/** The page's quote data by model, read from its flight strings in order. */
export function readQuoteData(
	html: string,
	root: Node,
	title: string,
	requireUniqueProperties: boolean,
): Record<string, unknown> {
	const payload = findAll(root, byTag("script"))
		.map((script) => {
			const source = script.children.filter((child) => typeof child === "string").join("");
			const literal = flightChunk.exec(source.trim())?.[1];
			if (literal === undefined) return "";
			try {
				const chunk: unknown = JSON.parse(literal);
				return typeof chunk === "string" ? chunk : "";
			} catch {
				throw new Error(`Unreadable ToAPIs ${title} page data.`);
			}
		})
		.join("");
	let json: string;
	if (requireUniqueProperties) {
		json = readStandardQuoteJson(payload, title);
	} else {
		const key = `"${quoteMarker}":`;
		const start = payload.indexOf(key);
		if (start < 0 || payload.indexOf(key, start + 1) >= 0 || html.split(quoteMarker).length !== 2) {
			throw new Error(`The ToAPIs ${title} quote data has changed or is missing.`);
		}
		json = jsonObjectAt(payload, start + key.length) ?? "";
	}
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch {
		throw new Error(`Unreadable ToAPIs ${title} quote data.`);
	}
	if (!isRecord(data)) throw new Error(`The ToAPIs ${title} quote data has changed or is missing.`);
	return data;
}
