import { type Field, readForm, shows } from "#lib/composer/fields.ts";
import { namesOf, related, reservedFor } from "#lib/composer/models.ts";
import { buildRequest, startValues } from "#lib/composer/values.ts";
import type { JsonObject } from "#lib/core/json.ts";
import { type ModelKey, type ModelSpec, modelKey, type OutputKind } from "#lib/core/model.ts";
import type { JobDetail } from "./types.ts";

/** A request that waits in a studio until the user sends it. */
export type Filling = {
	/** The model it uses, or the job it continues. */
	name: string;
	output: OutputKind;
	model: ModelKey;
	input: JsonObject;
	optionsOnly?: boolean;
	/** The job whose task it continues. */
	continues?: string;
};
type Reuse = {
	again: Filling;
	next?: Filling;
	/** Operations of related models that take this job's task. */
	uses: Filling[];
};

/** What can be made from an earlier job. */
export function reuse(job: JobDetail, models: ModelSpec[], reservedFields: string[]): Reuse {
	const names = namesOf(models);
	const formOf = (spec: ModelSpec) => readForm(spec.input, reservedFor(spec, reservedFields));
	const fill = (spec: ModelSpec, input: JsonObject): Filling => ({
		name: names.get(modelKey(spec))?.full ?? spec.title,
		output: spec.output,
		model: { provider: spec.provider, operation: spec.operation, id: spec.id },
		input: buildRequest({ ...startValues(formOf(spec)), ...input }),
	});
	const find = (key: ModelKey) => models.find((spec) => modelKey(spec) === modelKey(key));

	const own = find(job.model);
	const again: Filling = {
		name: job.title,
		...(!job.input && { optionsOnly: true }),
		output: own?.output ?? job.output,
		model: job.model,
		input: job.input ?? (own ? fill(own, byLabel(job, formOf(own))).input : {}),
	};

	const { next, task } = job;
	const continuing =
		next &&
		(find({ ...job.model, operation: next.operation }) ??
			models.find(
				(spec) => spec.provider === job.model.provider && spec.operation === next.operation,
			));

	const uses =
		task && job.state === "done"
			? models.flatMap((spec) => {
					if (!related(spec, job.model)) return [];
					const field = formOf(spec).find(({ control }) => control.kind === "task");
					if (!field) return [];
					return fill(spec, { [field.name]: task });
				})
			: [];
	return {
		again,
		...(continuing && {
			next: { ...fill(continuing, next.input), name: job.title, continues: job.job },
		}),
		uses: uses.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
	};
}

/** Without the saved request, only the options that were kept for display are known. */
function byLabel({ options }: JobDetail, fields: Field[]): JsonObject {
	return Object.fromEntries(
		fields.flatMap((field) => {
			const kept = options.find(({ label }) => label === field.label || label === field.name);
			return kept && shows(field, kept.value) ? [[field.name, kept.value]] : [];
		}),
	);
}
