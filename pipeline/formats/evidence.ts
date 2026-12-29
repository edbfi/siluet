import type { Evidence, ModelSpec } from "../../src/lib/core/model";
import { options } from "../schema";

/** Where the model and each of its options come from, when one document describes them all. */
export function evidenceOf({
	provider,
	operation,
	id,
	title,
	input,
	source,
}: ModelSpec): Evidence[] {
	const model = { provider, operation, id };
	return [
		{ model, path: [], ...source, quote: title },
		...options(input).map(([path, option]) => ({
			model,
			path,
			...source,
			quote: (option.description ?? JSON.stringify(option)).slice(0, 200),
		})),
	];
}
