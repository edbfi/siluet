import type { Control, FieldOf } from "../fields.ts";
import type { Path, Value } from "../values.ts";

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
