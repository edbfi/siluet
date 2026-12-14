import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { Construct, Schema } from "../../../../src/lib/shared/media-catalog/schema";
import type { Combination, Domain, Json } from "../../derived-row";

export const isSchema = (value: unknown): value is Schema =>
	!!value && typeof value === "object" && !Array.isArray(value);
export const propertiesOf = (schema: Schema | null) =>
	(schema && isSchema(schema.properties) ? schema.properties : {}) as Record<string, Schema>;

/** A top-level input's own declaration, never one found on a prototype. */
export const ownDeclaration = (schema: Schema | null, field: string) => {
	const properties = propertiesOf(schema);
	return Object.hasOwn(properties, field) ? properties[field] : undefined;
};

/** A reviewed quote must be the provider's words in the description it is bound to. */
export function quoted(quote: string, declaration: Schema | null | undefined, name: string) {
	const description = declaration?.description;
	if (!quote || typeof description !== "string" || !description.includes(quote))
		throw new Error(`${name} quotes text its field's description lacks.`);
}

export function domainOf(declaration: Schema): Domain {
	const domain: Domain = {};
	if (Array.isArray(declaration.enum)) domain.values = declaration.enum as Json[];
	for (const key of ["minimum", "maximum", "maxLength"] as const)
		if (typeof declaration[key] === "number") domain[key] = declaration[key] as number;
	return domain;
}

/** The domain both sources accept, and whether they disagree. */
export function sharedDomain(a: Domain, b: Domain | undefined) {
	if (!b) return { domain: a, disputed: false };
	const domain: Domain = {};
	if (a.values && b.values) {
		const both = b.values.map((value) => JSON.stringify(value));
		domain.values = a.values.filter((value) => both.includes(JSON.stringify(value)));
	} else if (a.values || b.values) domain.values = a.values ?? b.values;
	const tighter = (
		key: "minimum" | "maximum" | "maxLength",
		pick: (x: number, y: number) => number,
	) => {
		const [x, y] = [a[key], b[key]];
		if (x !== undefined && y !== undefined) domain[key] = pick(x, y);
		else if (x !== undefined || y !== undefined) domain[key] = x ?? y;
	};
	tighter("minimum", Math.max);
	tighter("maximum", Math.min);
	tighter("maxLength", Math.min);
	return { domain, disputed: canonicalJson(a) !== canonicalJson(b) };
}

export const constructNames = (found: Construct[]) => [
	...new Set(
		found.map(({ construct, within }) => (within ? `${construct} in ${within}` : construct)),
	),
];

/**
 * Where a reviewed quote stands: `quoteAt` names a top-level property, or null for the schema's
 * own description; without it, the bound field's own description (the schema's, for a rule on
 * the whole body).
 */
export const quoteSite = (
	schema: Schema,
	{ field, quoteAt }: { field: string | null; quoteAt?: string | null },
) => {
	const at = quoteAt === undefined ? field : quoteAt;
	return at === null ? schema : ownDeclaration(schema, at);
};

/**
 * A schema's top-level `allOf` branches of the form `not {A: one value, B: values}` with both
 * required: the composer disables the pair, and the validator refuses it.
 */
export function combinationsOf(schema: Schema | null): Combination[] {
	const branches = schema && Array.isArray(schema.allOf) ? schema.allOf : [];
	return branches.flatMap((branch): Combination[] => {
		const not = isSchema(branch) && Object.keys(branch).length === 1 ? branch.not : undefined;
		if (!isSchema(not) || !isSchema(not.properties) || !Array.isArray(not.required)) return [];
		const fields = Object.entries(not.properties as Record<string, Schema>);
		if (
			fields.length !== 2 ||
			Object.keys(not).some((key) => key !== "properties" && key !== "required") ||
			not.required.length !== 2 ||
			!fields.every(
				([field, constraint]) =>
					(not.required as unknown[]).includes(field) &&
					Object.keys(constraint).length === 1 &&
					Array.isArray(constraint.enum),
			)
		)
			return [];
		const [[a, first], [b, second]] = fields;
		const single = (first.enum as Json[]).length === 1;
		const [when, whenValue, refused, values] = single
			? [a, (first.enum as Json[])[0], b, second.enum as Json[]]
			: [b, (second.enum as Json[])[0], a, first.enum as Json[]];
		if (!single && (second.enum as Json[]).length !== 1) return [];
		return [{ when: { [when]: whenValue }, refuses: { [refused]: values } }];
	});
}
