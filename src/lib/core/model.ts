import type { JsonObject } from "./json";
import type { Price } from "./price";
import type { JsonSchema } from "./schema";

export type OutputKind = "image" | "video";

/** One thing a model can do. The provider, operation and ID together identify it. */
export type ModelSpec = {
	provider: string;
	/** The driver's name for the request, such as `generate`. The driver owns its address. */
	operation: string;
	/** Exactly as the provider spells it. */
	id: string;
	/**
	 * The full name, with the operation when the model has several. Nothing else of the provider looks
	 * the same.
	 */
	title: string;
	/** The company that made the model, when it is known. */
	maker?: string;
	description?: string;
	/** Which studio lists it. */
	output: OutputKind;
	/** The only description of its options. */
	input: JsonSchema;
	examples: JsonObject[];
	price?: Price;
	/** The input field that carries a reference the provider can look a task up by. */
	referenceField?: string;
	/** Only one of the provider's two listings still has it. */
	possiblyWithdrawn?: true;
	source: { url: string; readAt: string; hash: string };
};

export type ModelKey = Pick<ModelSpec, "provider" | "operation" | "id">;

export function modelKey({ provider, operation, id }: ModelKey) {
	return JSON.stringify([provider, operation, id]);
}

/** Raised only when an app that reads the current number could not read the catalog. */
export const catalogFormat = 1;

/** `index.json`: what the app checks before it reads anything else. */
export type CatalogIndex = {
	format: number;
	builtAt: string;
	/** SHA-256 and size of each file, by path. */
	files: Record<string, { sha256: string; bytes: number }>;
};

/** `<provider>/models.json` */
export type ProviderCatalog = { provider: string; models: ModelSpec[] };

/** `<provider>/evidence.json`: where each value came from. It never affects what may run. */
export type Evidence = {
	model: ModelKey;
	/** Path of the option in the input schema. Empty for the model itself. */
	path: string[];
	url: string;
	readAt: string;
	hash: string;
	quote: string;
};

/** Every field of a model that Siluet sets itself. */
export const reservedFor = (spec: ModelSpec | undefined, reservedFields: string[] = []) =>
	spec?.referenceField ? [...reservedFields, spec.referenceField] : reservedFields;
