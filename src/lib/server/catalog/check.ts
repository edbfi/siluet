import { createHash } from "node:crypto";
import { isObject } from "../../core/json";
import {
	type CatalogIndex,
	catalogFormat,
	type ModelSpec,
	modelKey,
	type ProviderCatalog,
} from "../../core/model";

/** The catalog is fine, but only a newer Siluet can read it. */
export class NewerFormatError extends Error {}

/** `catalogFormat` was raised after the catalog was built, so nothing else in it can be judged. */
export class OlderFormatError extends Error {}

const indexLimit = 100_000;
export const fileLimit = 10_000_000;
const depthLimit = 40;

/** Gets a file of one catalog by its path, or fails if the file is larger than `limit` bytes. */
export type ReadFile = (path: string, limit: number) => Promise<Uint8Array>;

/** The files that the app needs. The others explain how the catalog was built. */
export const isAppFile = (path: string) => /^[a-z0-9-]{1,40}\/(models\.json|LICENSE)$/.test(path);

export async function readIndex(read: ReadFile) {
	const bytes = await read("index.json", indexLimit);
	return { bytes, index: parseIndex(bytes) };
}

/** Reads the chosen files that the index names and checks each against it. */
export async function readFiles(index: CatalogIndex, read: ReadFile, wanted = isAppFile) {
	const files = new Map<string, Uint8Array>();
	const models: ModelSpec[] = [];
	for (const [path, entry] of Object.entries(index.files)) {
		if (!wanted(path)) continue;
		const content = await readNamed(path, entry, read);
		files.set(path, content);
		const [provider, name] = path.split("/");
		if (provider && name === "models.json") models.push(...parseModels(content, provider));
	}
	if (!models.length) throw new Error("The catalog has no models.");
	return { files, models };
}

/** Reads one file and checks it against its entry in the index. */
export async function readNamed(
	path: string,
	{ sha256, bytes }: CatalogIndex["files"][string],
	read: ReadFile,
) {
	const content = await read(path, bytes);
	if (content.byteLength !== bytes || createHash("sha256").update(content).digest("hex") !== sha256)
		throw new Error(`${path} does not match its index.`);
	return content;
}

export const parseJson = (bytes: Uint8Array): unknown =>
	JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

function parseIndex(content: Uint8Array): CatalogIndex {
	const index = parseJson(content);
	if (!isObject(index) || !Number.isInteger(index.format) || Number(index.format) < 0)
		throw new Error("The catalog index has an unexpected shape.");
	const { format, builtAt, files } = index;
	if (Number(format) > catalogFormat) throw new NewerFormatError("The catalog has a newer format.");
	if (Number(format) < catalogFormat)
		throw new OlderFormatError("The catalog has an older format.");
	const isFile = (file: unknown) =>
		isObject(file) &&
		isText(file.sha256) &&
		/^[0-9a-f]{64}$/.test(file.sha256) &&
		Number.isInteger(file.bytes) &&
		Number(file.bytes) >= 0 &&
		Number(file.bytes) <= fileLimit;
	if (!isDate(builtAt) || !isObject(files) || !Object.values(files).every(isFile))
		throw new Error("The catalog index has an unexpected shape.");
	return index as CatalogIndex;
}

export function parseModels(content: Uint8Array, provider: string): ModelSpec[] {
	const catalog = parseJson(content);
	if (!isObject(catalog) || catalog.provider !== provider || !Array.isArray(catalog.models))
		throw new Error(`${provider}/models.json has an unexpected shape.`);
	const seen = new Set<string>();
	for (const [at, model] of catalog.models.entries()) {
		if (!isModel(model, provider) || seen.has(modelKey(model)))
			throw new Error(`Model ${at + 1} in ${provider}/models.json has an unexpected shape.`);
		seen.add(modelKey(model));
	}
	return (catalog as ProviderCatalog).models;
}

type Test = (value: unknown, depth?: number) => boolean;

const isText = (value: unknown): value is string => typeof value === "string";
const isNumber: Test = (value) => typeof value === "number";
const isList = (value: unknown, test: Test, depth = 0) =>
	Array.isArray(value) && value.every((item) => test(item, depth));
const isOneOf =
	(...choices: string[]): Test =>
	(value) =>
		isText(value) && choices.includes(value);
const isFilled = (value: unknown, limit: number) =>
	isText(value) && value.length > 0 && value.length <= limit;

/** Catalog dates are compared as text, so only one spelling is allowed. */
export const isDate = (value: unknown): value is string =>
	isText(value) &&
	!Number.isNaN(Date.parse(value)) &&
	new Date(value).toISOString() === value &&
	value.length === 24;

export function isModel(value: unknown, provider: string): value is ModelSpec {
	if (!isObject(value) || value.provider !== provider) return false;
	const { source, price, maker, description, referenceField, possiblyWithdrawn } = value;
	return (
		isFilled(value.operation, 100) &&
		isFilled(value.id, 200) &&
		isFilled(value.title, 300) &&
		(maker === undefined || isFilled(maker, 100)) &&
		(description === undefined || isText(description)) &&
		(referenceField === undefined || isText(referenceField)) &&
		(possiblyWithdrawn === undefined || possiblyWithdrawn === true) &&
		isOneOf("image", "video")(value.output) &&
		isObject(value.input) &&
		value.input.type === "object" &&
		isSchema(value.input) &&
		isList(value.examples, isObject) &&
		(price === undefined || isPrice(price)) &&
		isObject(source) &&
		isText(source.url) &&
		source.url.startsWith("https://") &&
		isDate(source.readAt) &&
		isText(source.hash)
	);
}

const isType = isOneOf("string", "number", "integer", "boolean", "object", "array", "null");
const isSchemas: Test = (value, depth) => isList(value, isSchema, depth);
const isTypes: Test = (value) => isType(value) || isList(value, isType);
const isProperties: Test = (value, depth) =>
	isObject(value) &&
	!Object.hasOwn(value, "__proto__") &&
	Object.values(value).every((option) => isSchema(option, depth));
const isSwitchOrSchema: Test = (value, depth) =>
	typeof value === "boolean" || isSchema(value, depth);

const tests: [Test, string[]][] = [
	[isText, ["title", "description", "pattern", "format"]],
	[Array.isArray, ["enum", "examples", "x-suggestions"]],
	[isNumber, ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]],
	[isNumber, ["minItems", "maxItems", "minContains", "maxContains", "minLength", "maxLength"]],
	[isSchemas, ["oneOf", "anyOf", "allOf"]],
	[isSchema, ["items", "contains", "not", "if", "then", "else"]],
	[isTypes, ["type"]],
	[(value) => isList(value, isText), ["required"]],
	[isProperties, ["properties"]],
	[isSwitchOrSchema, ["additionalProperties"]],
];
const keywords = new Map(tests.flatMap(([test, names]) => names.map((name) => [name, test])));

/** Unknown keywords are ignored, as everywhere else. */
function isSchema(value: unknown, depth = 0): boolean {
	return (
		isObject(value) &&
		depth < depthLimit &&
		Object.entries(value).every(
			([name, setting]) => keywords.get(name)?.(setting, depth + 1) ?? true,
		)
	);
}

export const isPrice = (value: unknown) =>
	isObject(value) &&
	isOneOf("credits", "USD")(value.currency) &&
	isOneOf("exact", "maximum", "list")(value.basis) &&
	isText(value.text) &&
	isDate(value.readAt) &&
	(value.rule === undefined || isRule(value.rule));

const isPath: Test = (value) => isList(value, isText);

function isRule(value: unknown, depth = 0): boolean {
	if (!isObject(value) || depth > depthLimit) return false;
	const next = depth + 1;
	switch (value.kind) {
		case "number":
			return isNumber(value.value);
		case "field":
			return isPath(value.path) && (value.others === undefined || isList(value.others, isPath));
		case "quantity":
			return (
				isOneOf("count", "present", "seconds")(value.name) &&
				isList(value.paths, isPath) &&
				(value.round === undefined || isOneOf("up", "down")(value.round))
			);
		case "flagged":
			return isList(value.paths, isPath) && isList(value.flags, isText);
		case "table":
			return isList(value.rows, isRow, next);
		case "sum":
		case "product":
		case "max":
		case "min":
			return isList(value.of, isRule, next);
		case "difference":
		case "quotient":
			return isRule(value.left, next) && isRule(value.right, next);
		case "ceil":
			return isRule(value.of, next);
		default:
			return false;
	}
}

const isRow: Test = (value, depth) =>
	isObject(value) && isRule(value.price, depth) && isList(value.when, isCondition, depth);
const isCondition: Test = (value, depth) =>
	isObject(value) && isRule(value.on, depth) && value.equals !== undefined;
