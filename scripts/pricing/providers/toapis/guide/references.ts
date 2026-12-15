import type { GuideReferences } from "../guide.ts";
import { decimal, isRecord } from "./quotes.ts";

/** Optional capability fields must agree with the documented ordinary-operation allowance. */
function agreesWithIncludedReferences(capability: unknown, included: number): boolean {
	if (capability === undefined) return true;
	if (!isRecord(capability)) return false;
	const reviewed: Record<string, number | boolean> = {
		enabled: true,
		min_count: 0,
		max_count: included,
		free_count: included,
		input_image_unit_price: 0,
	};
	return Object.entries(capability).every(
		([field, value]) => Object.hasOwn(reviewed, field) && reviewed[field] === value,
	);
}

/** What a request's reference images add, from the record's capability and its rows. */
export function readReferences(
	record: Record<string, unknown>,
	perRow: Set<string | undefined>,
	counted: boolean,
	included: number | undefined,
	changed: (what: string) => Error,
): GuideReferences {
	const { capabilities } = record;
	const capability = isRecord(capabilities) ? capabilities.reference_image : undefined;
	const capabilityRate = isRecord(capability) ? capability.input_image_unit_price : undefined;
	if (perRow.size !== 1) throw changed("the reference rate differs by row");
	const [rowRate] = perRow;
	if (included !== undefined) {
		// The API contract supplies the allowance. The public quote must still agree that count
		// only affects routing, with no count-specific row or extra reference price.
		const count = isRecord(record.param_schema) ? record.param_schema.input_image_count : undefined;
		if (
			counted ||
			rowRate !== undefined ||
			(capabilities !== undefined && !isRecord(capabilities)) ||
			!agreesWithIncludedReferences(capability, included) ||
			!isRecord(count) ||
			count.type !== "integer" ||
			count.default !== 0 ||
			count.min !== 0 ||
			count.max !== included ||
			!Array.isArray(count.affects) ||
			count.affects.length !== 1 ||
			count.affects[0] !== "routing"
		)
			throw changed("the guide differs from the API contract for included references");
		return { covered: included };
	}
	if (rowRate === undefined) {
		if (capabilityRate !== undefined) throw changed("the reference rate differs by row");
		// Rows priced for one reference cover one; any other count is not priced.
		return { covered: counted ? 1 : 0 };
	}
	// A rate per reference on rows priced for a count would make the count's charge ambiguous.
	if (counted || !isRecord(capability) || decimal(capabilityRate) !== rowRate) {
		throw changed("the reference rate is ambiguous");
	}
	const free = capability.free_count;
	if (typeof free !== "number" || !Number.isSafeInteger(free) || free < 0) {
		throw changed("the reference allowance is unreadable");
	}
	return { covered: free, usdEach: rowRate };
}
