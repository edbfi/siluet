import type { Control, FieldOf } from "#lib/core/form/fields.ts";
import type { Value } from "#lib/core/form/request.ts";
import type { Path } from "#lib/core/json.ts";

/** What every control receives. `value` is `undefined` while the field is not set. */
export type ControlProps<Kind extends Control["kind"] = Control["kind"]> = {
	id: string;
	field: FieldOf<Kind>;
	path: Path;
	value: Value;
	onchange: (value: Value) => void;
	describedBy?: string;
	invalid: boolean;
};
