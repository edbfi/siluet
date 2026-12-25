import { type ModelSpec, modelKey } from "../src/lib/core/model";
import { validate } from "../src/lib/core/validate";
import type { Reading } from "./read";
import type { Corrections, Note } from "./source";

const specLimit = 400_000;

/** What passed, and why the rest did not. A model that fails never stops the others. */
export function check(reading: Reading, corrections: Corrections) {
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
		const problem = spec ? findProblem(spec, seen) : undefined;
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
		passed.push({ ...draft, spec: { ...spec, output, examples: fitting } });
	}
	return { passed, failed, excluded, notes, examples };
}

function findProblem(spec: ModelSpec, seen: Set<string>) {
	if (!/^[\w][\w./: -]{0,199}$/.test(spec.id)) return "Its ID has unexpected characters.";
	if (seen.has(modelKey(spec))) return "It is described twice.";
	if (spec.title.length > 300) return "Its title is too long.";
	if (spec.input.type !== "object") return "Its input is not a group of options.";
	if (!Object.keys(spec.input.properties ?? {}).length) return "It has no options.";
	if (JSON.stringify(spec).length > specLimit) return "Its description is too large.";
}
