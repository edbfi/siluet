import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { sha256 } from "./project";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/** Key order and examples change between reads. Neither is evidence. */
function withoutExamples(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutExamples);
	if (!isRecord(value)) return value;
	return Object.fromEntries(
		Object.entries(value).flatMap(([key, item]) =>
			key === "example" || key === "examples" ? [] : [[key, withoutExamples(item)]],
		),
	);
}

/**
 * The digest of a host's element fields: one input's `elements` and `image_urls`, null when it has
 * none, and the shared `ElementInput`. An unreadable document has the digest of its raw text.
 */
export function elementSchemaDigest(text: string, input: string) {
	try {
		const schemas = (JSON.parse(text) as { components: { schemas: Record<string, unknown> } })
			.components.schemas;
		const { [input]: request, ElementInput } = schemas;
		if (!isRecord(request) || !isRecord(request.properties) || !isRecord(ElementInput))
			return sha256(text);
		const { elements = null, image_urls = null } = request.properties;
		return sha256(canonicalJson(withoutExamples({ ElementInput, elements, image_urls })));
	} catch {
		return sha256(text);
	}
}
