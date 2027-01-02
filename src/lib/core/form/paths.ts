import type { Path } from "../json";
import type { Control, Field } from "./fields";

/** The named options inside a control. */
export function fieldsIn(control: Control | undefined): Field[] {
	if (control?.kind === "group") return control.fields;
	return control?.kind === "forms" ? control.forms.flatMap((form) => fieldsIn(form.control)) : [];
}

/** The field at a path, when the form has one there. */
export function fieldAt(fields: Field[], path: Path): Field | undefined {
	return locate(fields, path).field;
}

/** The readable place of a problem, such as `Shots 2 › Prompt`. Empty for the request itself. */
export function labelAt(fields: Field[], path: Path) {
	return locate(fields, path).label;
}

/**
 * A warning can name even an unknown path. In help text, a label can stand for a path only
 * when every field exists and no two choices along the way share a label.
 */
export function locate(fields: Field[], path: Path) {
	const labels: string[] = [];
	let control: Control | undefined = { kind: "group", fields };
	let field: Field | undefined;
	let ambiguous = false;
	for (const step of path) {
		if (typeof step === "number") {
			labels.push(`${labels.pop() ?? "Entry"} ${step + 1}`);
			// A list or media field owns its entries. Only a list can have fields inside them.
			if (control?.kind === "list") control = control.item.control;
			else {
				if (control?.kind !== "media" || !control.many) field = undefined;
				control = undefined;
			}
			continue;
		}
		const beside = fieldsIn(control);
		field = beside.find(({ name }) => name === step);
		const label = field?.label ?? step;
		if (field && beside.some((other) => other.name !== step && other.label === label))
			ambiguous = true;
		labels.push(label);
		control = field?.control;
	}
	return { field, label: labels.join(" › "), ambiguous };
}
