import type { Json } from "./json";

/** The part of JSON Schema that describes a model's input. Unknown keywords are ignored. */
export type JsonSchema = {
	type?: SchemaType | SchemaType[];
	title?: string;
	description?: string;
	default?: Json;
	examples?: Json[];
	enum?: Json[];
	const?: Json;
	/** Values read from prose. The composer offers them and still accepts anything else. */
	"x-suggestions"?: Json[];

	properties?: Record<string, JsonSchema>;
	required?: string[];
	additionalProperties?: boolean | JsonSchema;

	items?: JsonSchema;
	minItems?: number;
	maxItems?: number;
	contains?: JsonSchema;
	minContains?: number;
	maxContains?: number;

	minimum?: number;
	maximum?: number;
	exclusiveMinimum?: number;
	exclusiveMaximum?: number;
	multipleOf?: number;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	format?: string;

	oneOf?: JsonSchema[];
	anyOf?: JsonSchema[];
	allOf?: JsonSchema[];
	not?: JsonSchema;
	then?: JsonSchema;
	if?: JsonSchema;
	else?: JsonSchema;
};
export type SchemaType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "null";
