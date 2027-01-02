import { isAttachmentId } from "../core/attachment";
import type { Filling, JobDetail } from "../core/contract";
import { type Field, readForm, shows } from "../core/form/fields";
import { labelAt } from "../core/form/paths";
import { buildRequest, type Path, startValues } from "../core/form/request";
import type { Json, JsonObject } from "../core/json";
import { type ModelKey, type ModelSpec, modelKey, reservedFor } from "../core/model";
import { namesOf, related } from "../core/model-names";

type Reuse = {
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
		...(continuing && {
			next: { ...fill(continuing, next.input), name: job.title, continues: job.job },
		}),
		uses: uses.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
	};
}

export function draftOf(
	job: JobDetail,
	models: ModelSpec[],
	reservedFields: string[],
	retained: Filling["retained"] = [],
): Filling {
	const own = models.find((spec) => modelKey(spec) === modelKey(job.model));
	const fields = own ? readForm(own.input, reservedFor(own, reservedFields)) : [];
	const input = job.input ?? buildRequest({ ...startValues(fields), ...byLabel(job, fields) });
	const labels: Record<string, string> = {};
	function visit(value: Json, path: Path) {
		if (isAttachmentId(value)) labels[value] = labelAt(fields, path);
		else if (Array.isArray(value)) {
			for (const [at, item] of value.entries()) visit(item, [...path, at]);
		} else if (value && typeof value === "object")
			for (const [name, entry] of Object.entries(value)) visit(entry, [...path, name]);
	}
	visit(input, []);
	return {
		name: job.title,
		output: own?.output ?? job.output,
		model: job.model,
		input,
		...(!job.input && { optionsOnly: true }),
		...(retained.length && { retained }),
		...(Object.keys(labels).length && { fileLabels: labels }),
	};
}

/** Without the saved request, only the options that were kept for display are known. */
function byLabel(job: JobDetail, fields: Field[], around = ""): JsonObject {
	return Object.fromEntries(
		fields.flatMap((field) => {
			const place = around + field.label;
			if (field.control.kind === "group") {
				const nested = byLabel(job, field.control.fields, `${place} › `);
				return Object.keys(nested).length
					? [[field.name, buildRequest({ ...startValues(field.control.fields), ...nested })]]
					: [];
			}
			const kept = job.options.find(
				({ label }) => label === place || (!around && label === field.name),
			);
			return kept && shows(field, kept.value) ? [[field.name, kept.value]] : [];
		}),
	);
}
