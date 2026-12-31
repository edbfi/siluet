import { catalogFormat, type ModelSpec, modelKey } from "../src/lib/core/model";
import type { JsonSchema } from "../src/lib/core/schema";
import { validate } from "../src/lib/core/validate";
import { readFiles } from "../src/lib/server/catalog/check";
import { sha256 } from "./fingerprint";
import type { Corrections, Note, Reading } from "./source";

const specLimit = 400_000;

/** What passed, and why the rest did not. A model that fails never stops the others. */
export async function check(reading: Reading, corrections: Corrections) {
	const notes: Note[] = [...reading.notes];
	const passed: Reading["drafts"] = [];
	const failed: Reading["drafts"] = [];
	const excluded: Reading["drafts"] = [];
	const examples = { all: 0, fit: 0 };
	const seen = new Set<string>();
	for (const draft of reading.drafts) {
		const { key, spec } = draft;
		const subject = `${key.operation} ${key.id}`;
		const isExcluded = [key.id, key.operation, subject].some((name) =>
			Object.hasOwn(corrections.exclude ?? {}, name),
		);
		if (isExcluded) {
			excluded.push(draft);
			continue;
		}
		const problem = spec ? await findProblem(spec, seen) : undefined;
		if (!spec || problem) {
			if (problem) notes.push({ about: "model", subject, text: problem, urgent: true });
			failed.push(draft);
			continue;
		}
		seen.add(modelKey(key));
		const fitting = spec.examples.filter((example, at) => {
			const issues = validate(spec.input, example);
			for (const { path, message } of issues.slice(0, 5))
				notes.push({
					about: "example",
					subject,
					text: `Example ${at + 1}: ${path.join(".") || "the request"} ${message}.`,
				});
			return !issues.length;
		});
		examples.all += spec.examples.length;
		examples.fit += fitting.length;
		const output =
			corrections.output?.[key.id] ?? corrections.output?.[key.operation] ?? spec.output;
		const input = withTitles(spec.input, {
			...corrections.titles?.[key.operation],
			...corrections.titles?.[key.id],
		});
		passed.push({ ...draft, spec: { ...spec, output, input, examples: fitting } });
	}
	return { passed, failed, excluded, notes, examples };
}

/** Names options that have only a short code. The provider's own title always wins. */
function withTitles(input: JsonSchema, titles: Record<string, string>): JsonSchema {
	const properties = Object.entries(input.properties ?? {}).map(([name, property]) => [
		name,
		Object.hasOwn(titles, name) ? { title: titles[name], ...property } : property,
	]);
	return { ...input, properties: Object.fromEntries(properties) };
}

async function findProblem(spec: ModelSpec, seen: Set<string>) {
	// A page shows several spaces as one, so two IDs could look the same.
	if (spec.id.length > 200 || !/^\w[\w./:-]*(?: [\w./:-]+)*$/.test(spec.id))
		return "Its ID has unexpected characters.";
	if (seen.has(modelKey(spec))) return "It is described twice.";
	if (spec.title.length > 300) return "Its title is too long.";
	if (spec.input.type !== "object") return "Its input is not a group of options.";
	if (!Object.keys(spec.input.properties ?? {}).length) return "It has no options.";
	if (JSON.stringify(spec).length > specLimit) return "Its description is too large.";
	if (!(await isReadable(spec))) return "Its description has an unexpected shape.";
}

/** Whether the app could read a catalog with only this model. Publishing stops at one that it cannot. */
function isReadable(spec: ModelSpec) {
	const content = Buffer.from(JSON.stringify({ provider: spec.provider, models: [spec] }));
	const file = { sha256: sha256(String(content)), bytes: content.byteLength };
	const files = { [`${spec.provider}/models.json`]: file };
	const index = { format: catalogFormat, builtAt: spec.source.readAt, files };
	return readFiles(index, async () => content).then(
		() => true,
		() => false,
	);
}
