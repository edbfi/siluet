import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import { sha256 } from "../fingerprint";
import { asObject } from "../schema";
import { findAll, type HtmlNode, hasClass, parseHtml, textOf } from "./html";

export type Field = {
	name: string;
	location: string;
	type: string;
	required: boolean;
	default?: Json;
	enum?: Json[];
	children: Field[];
	/** The field's own text. */
	text: string;
};
export type Example = { route: string; body: JsonObject };
export type Page = {
	url: string;
	title: string;
	summary: string;
	hash: string;
	/** Everything the page says. */
	text: string;
	routes: string[];
	fields: Field[];
	examples: Example[];
	unreadExamples: number;
};
/** Undefined for a page that describes no request, such as a guide. */
export function readPage(url: string, html: string): Page | undefined {
	const data =
		/<script type="application\/json" id="docs-playground-data">([\s\S]*?)<\/script>/.exec(
			html,
		)?.[1];
	if (!data) return;
	const description = asObject(JSON.parse(data));
	const [method, address = ""] = String(description.api).split(" ");
	if (method !== "POST") return;
	const [main] = findAll(parseHtml(html), (node) => hasClass(node, "docs-api-main"));
	if (!main || !Array.isArray(description.fields))
		throw new Error("The page has a different layout.");
	const text = prose(main);
	const printed = [...textOf(main).matchAll(/\bPOST\s+(?:https:\/\/[\w.]+)?(\/[\w/{}-]+)/g)];
	return {
		url,
		title: String(description.title),
		summary: String(description.description ?? ""),
		hash: sha256(JSON.stringify([description, text])),
		text,
		routes: [...new Set([new URL(address).pathname, ...printed.map(([, path = ""]) => path)])].map(
			(path) => decodeURIComponent(path),
		),
		fields: readFields(main, new Map(readChoices(description.fields))),
		...readExamples(description.examples),
	};
}

const isField = (node: HtmlNode) => hasClass(node, "docs-field");

/** The request fields below a part of the page. Response fields name no place in the request. */
function readFields(node: HtmlNode, choices: Map<string, Json[]>, path = ""): Field[] {
	const fields = findAll(node, isField).flatMap((place) => {
		const [meta] = findAll(place, (inner) => hasClass(inner, "docs-field-meta"));
		const part = (name: string) => {
			const [found] = meta ? findAll(meta, (inner) => hasClass(inner, `docs-field-${name}`)) : [];
			return found && textOf(found).trim();
		};
		const [body] = findAll(place, (inner) => hasClass(inner, "docs-field-body"));
		const location = part("loc");
		const written = part("name");
		if (!location || !written || !body) return [];
		const name = written.startsWith(`${path}.`) ? written.slice(path.length + 1) : written;
		const at = path ? `${path}.${name}` : name;
		const type = part("type") ?? "string";
		const stated = part("def")?.replace(/^default:\s*/, "");
		return {
			name,
			location,
			type,
			required: part("req") === "required",
			...(stated === undefined ? {} : { default: readDefault(stated, type) }),
			...(choices.has(at) ? { enum: choices.get(at) } : {}),
			children: readFields(body, choices, at),
			text: prose(body),
		};
	});
	return nest(fields);
}

/** The text of a field with code in backticks and lists as `- ` lines. Nested fields are left out. */
function prose(node: HtmlNode): string {
	return lines(node, 0)
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{2,}/g, "\n")
		.trim();
}

function lines(node: HtmlNode | string, depth: number): string {
	if (typeof node === "string") return node.replace(/\s+/g, " ");
	if (isField(node) || node.tag === "summary") return "";
	if (node.tag === "pre") return `\n${textOf(node).trim()}\n`;
	if (node.tag === "code") return `\`${textOf(node)}\``;
	const deeper = node.tag === "ul" || node.tag === "ol" ? depth + 1 : depth;
	const inner = node.children.map((child) => lines(child, deeper)).join("");
	if (node.tag === "li") return `\n${"  ".repeat(depth - 1)}- ${inner.trim()}`;
	if (node.tag === "td" || node.tag === "th") return `${inner.trim()} | `;
	if (node.tag === "tr") return `\n| ${inner.trim()}`;
	return ["p", "div", "ul", "ol", "table", "br"].includes(node.tag) ? `\n${inner}\n` : inner;
}

function readDefault(text: string, type: string): Json {
	if (type.startsWith("string")) return text.replace(/^"(.*)"$/, "$1");
	try {
		return JSON.parse(text) as Json;
	} catch {
		return text;
	}
}

/** Puts a field written as `extra.mode` into a group named `extra`. */
function nest(fields: Field[]): Field[] {
	const top: Field[] = [];
	for (const field of fields) {
		const [first = "", ...rest] = field.name.split(".");
		if (!rest.length) {
			top.push(field);
			continue;
		}
		let group = top.find(({ name }) => name === first);
		if (!group) {
			const { location } = field;
			group = { name: first, location, type: "object", required: false, children: [], text: "" };
			top.push(group);
		}
		group.children = nest([...group.children, { ...field, name: rest.join(".") }]);
	}
	return top;
}

/** The complete lists of allowed values, which only the page's data states. */
function readChoices(fields: Json[], path = ""): [string, Json[]][] {
	return fields.filter(isObject).flatMap((field) => {
		const at = path ? `${path}.${field.name}` : String(field.name);
		return [
			...(Array.isArray(field.enum) ? [[at, field.enum] as [string, Json[]]] : []),
			...(Array.isArray(field.children) ? readChoices(field.children, at) : []),
		];
	});
}

/** The JSON bodies of the page's cURL requests. */
function readExamples(entry: Json): Pick<Page, "examples" | "unreadExamples"> {
	const requests = asObject(entry).request;
	const examples: Example[] = [];
	let unreadExamples = 0;
	for (const request of Array.isArray(requests) ? requests : []) {
		const command = String(asObject(request).code);
		const route = /https:\/\/[\w.]+(\/[^\s'"\\]+)/.exec(command)?.[1];
		// Up to the last quote, since some prompts contain an apostrophe that a shell would trip over.
		const body = /\s(?:--data(?:-raw|-binary)?|--json|-d)\s+'([\s\S]*)'/.exec(command)?.[1];
		if (!route || !body) continue;
		try {
			const value = JSON.parse(body.replaceAll("'\\''", "'")) as Json;
			if (!isObject(value)) throw new Error("Not a request");
			examples.push({ route, body: value });
		} catch {
			unreadExamples++;
		}
	}
	return { examples, unreadExamples };
}
