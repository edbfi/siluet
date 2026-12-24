import { ideogramMaskEvidence } from "../../../../src/lib/server/providers/poyo/catalog/references";
import {
	flf,
	klingGeneration,
	r2v,
} from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { retiredPoyoVideoPages } from "../../../../src/lib/server/providers/poyo/retired-video";
import { isLocalizedKey } from "../../../../src/lib/shared/image-studio/references";
import { isFrameOperation } from "../../../../src/lib/shared/media-catalog/frame-roles";
import {
	bindsTarget,
	type Construct,
	type Schema,
	validateBody,
} from "../../../../src/lib/shared/media-catalog/schema";
import { klingO3Start } from "../../../../src/lib/shared/video-studio/kling30-pair";
import { referenceOperations } from "../../../../src/lib/shared/video-studio/poyo-references";
import type { Json } from "../../derived-row";
import { hailuoSchemaProblem } from "./hailuo";
import { happyWanSchemaProblem } from "./happywan";
import { klingStartSchemaProblem } from "./kling-start";
import { kling4SchemaProblem } from "./kling4";
import { kling25SchemaProblem } from "./kling25";
import { klingFrameSchemaProblem } from "./kling30-pair";
import { kling45SchemaProblem } from "./kling45";
import { ideogramMaskSchemaProblem, localizedMediaProbe } from "./references";
import type { BoundSchemas } from "./row-schema";
import { constructNames, isSchema } from "./schema-fields";
import { veoReferenceProblem, veoSchemaProblem } from "./veo";

/** IDs a Poyo.ai docs page retired: their rows never queue, whatever the catalog lists. */
const retiredPoyoIds = new Set(retiredPoyoVideoPages.flatMap(({ models }) => models));
/** The pending reason of a retired ID's row. */
export const retiredReason = "retired by Poyo.ai";

/**
 * The field sets one operation's minimal request tries: text-to-video its required inputs and the
 * prompt, text-to-image its required inputs, an edit or background removal its references too, a
 * frame mode its prompt alone and with each media input, and a reference mode (G8b) its prompt and
 * its reference wire. An operation no landed slice maps tries the required inputs alone and with
 * each media input.
 */
export function minimalAttempts(
	operation: string,
	required: string[],
	inputs: string[],
	properties: Record<string, Schema>,
) {
	if (operation === "text-to-video")
		return [Object.hasOwn(properties, "prompt") ? [...required, "prompt"] : required];
	if (operation === "text-to-image") return [required];
	// A frame mode (G8) sends its prompt where the schema declares one, and its frames.
	if (isFrameOperation(operation)) {
		const base = Object.hasOwn(properties, "prompt") ? [...required, "prompt"] : required;
		return [base, ...inputs.map((input) => [...base, input])];
	}
	if (referenceOperations.includes(operation)) {
		const wire = inputs.includes("reference_image_urls") ? "reference_image_urls" : "image_urls";
		return [
			[...new Set([...required, ...(Object.hasOwn(properties, "prompt") ? ["prompt"] : []), wire])],
		];
	}
	if (
		(operation === "reference-image-edit" ||
			operation === "image-background-removal" ||
			operation === "image-translation") &&
		inputs.includes("image_urls")
	)
		return [[...required, "image_urls"]];
	return [required, ...inputs.map((input) => [...required, input])];
}

/** A body of only the required inputs, each with the smallest documented value. */
function minimalBody(required: string[], properties: Record<string, Schema>) {
	const body: Record<string, Json> = {};
	for (const field of required) {
		const declaration = Object.hasOwn(properties, field) ? properties[field] : {};
		const items = isSchema(declaration.items) ? declaration.items : {};
		if (Array.isArray(declaration.enum)) body[field] = declaration.enum[0] as Json;
		else if (declaration.type === "array")
			body[field] = Array.from(
				{ length: Math.max(1, Number(declaration.minItems ?? 1)) },
				(_, i) => (items.type === "string" ? `https://media.example/${i}.png` : {}),
			);
		else if (declaration.type === "integer" || declaration.type === "number")
			body[field] = Number(declaration.minimum ?? 1);
		else if (declaration.type === "boolean") body[field] = false;
		else if (declaration.format === "uri" || /_url$/.test(field))
			body[field] = "https://media.example/0.png";
		else body[field] = "A".repeat(Math.max(1, Number(declaration.minLength ?? 1)));
	}
	return body;
}

/** Find row-wide and operation-specific blockers, including the smallest valid request. */
export function requestProblems(bound: BoundSchemas, inputs: string[]) {
	const {
		row,
		model,
		entry,
		schemaSources,
		uncoveredOn,
		d4,
		properties,
		rules,
		evidence,
		sources: { rules: allRules, dispositions = [] },
	} = bound;
	const required = [
		...new Set(
			schemaSources.flatMap((schema) => (Array.isArray(schema.required) ? schema.required : [])),
		),
	] as string[];
	const pending: string[] = [];
	if (kling4SchemaProblem(bound)) pending.push("Kling 4.0 generation evidence changed");
	if (kling45SchemaProblem(bound)) pending.push("Kling 4.5 Preview generation evidence changed");
	if (happyWanSchemaProblem(bound))
		pending.push("HappyWan requires its two reviewed generation schemas");
	// A docs page's retirement notice outranks a pinned catalog that still lists the ID.
	if (retiredPoyoIds.has(model)) pending.push(retiredReason);
	if (!entry) pending.push("not in the pinned catalog");
	if (entry && (entry.service_type !== "generate" || entry.execution_mode !== "async"))
		pending.push(`service ${entry.service_type}/${entry.execution_mode}`);
	// Each operation's schema reasons; those every operation shares keep the whole row pending.
	const schemaReasons = (found: Construct[]) => {
		const reasons: string[] = [];
		const whole = found.filter(({ field }) => field === null);
		if (whole.length) reasons.push(`schema uses ${constructNames(whole).join(", ")}`);
		const onRequired = found.filter(({ field }) => field !== null && required.includes(field));
		if (onRequired.length)
			reasons.push(
				`required input uses ${[...new Set(onRequired.map(({ field, construct }) => `${field} ${construct}`))].join(", ")}`,
			);
		return reasons;
	};
	const perOperation = new Map(
		row.operations.map((operation) => [operation, schemaReasons(uncoveredOn(operation))]),
	);
	if (model === "kling-4.0" && uncoveredOn(r2v).some(({ field }) => field === "kling_elements"))
		perOperation.get(r2v)?.push("Missing Kling image-subject rules");
	if (ideogramMaskSchemaProblem(bound))
		perOperation.get(ideogramMaskEvidence.operation)?.push("Ideogram mask evidence changed");
	if (klingStartSchemaProblem(bound))
		perOperation.get("first-frame-to-video")?.push("video guide needs review");
	if (kling25SchemaProblem(bound))
		perOperation.get("text-to-video")?.push("video guide needs review");
	if (klingFrameSchemaProblem(bound)) {
		perOperation.get(flf)?.push("video guide needs review");
		if (model === klingO3Start.model)
			perOperation.get(klingO3Start.operation)?.push("video guide needs review");
	}
	if (hailuoSchemaProblem(bound))
		for (const op of ["text-to-video", "first-frame-to-video"] as const)
			perOperation.get(op)?.push("video guide needs review");
	if (veoReferenceProblem(bound)) perOperation.get(r2v)?.push("Veo reference evidence changed");
	if (veoSchemaProblem(bound))
		for (const op of [flf, r2v]) perOperation.get(op)?.push("Veo image evidence changed");
	if (d4.d4 === "contradiction" || d4.d4 === "refused" || d4.d4 === "unknown")
		pending.push(`D4 ${d4.d4}`);

	// An operation with no valid minimal request stays pending: its own required inputs, with no
	// defaults added. Text-to-video adds the prompt, an edit its references; an operation no landed
	// slice maps tries the required inputs alone or with one media input.
	if (!pending.length && evidence.catalog) {
		const schemas = { catalog: evidence.catalog, rest: evidence.rest };
		for (const operation of row.operations) {
			const reasons = perOperation.get(operation) as string[];
			if (reasons.length) continue;
			// A construct-less rule's smallest value stands for a field whose schema states none, and
			// a rule's exact item count for an array's length (G8).
			const floors = Object.fromEntries(
				rules
					.filter((rule) => rule.field !== null && bindsTarget(rule, { model, operation }))
					.flatMap((rule) => {
						const least =
							rule.items !== undefined
								? Array.from({ length: rule.items }, (_, i) => `https://media.example/${i}.png`)
								: (rule.minimum ?? rule.values?.[0]);
						return least === undefined ? [] : [[rule.field as string, least]];
					}),
			);
			// A localized edit must test its own required mask and context, even though
			// the shared schemas also admit an ordinary edit with only the source.
			const localized = isLocalizedKey({ provider: "poyo", model, route: row.route, operation });
			const probes = localized
				? [required]
				: minimalAttempts(operation, required, inputs, properties);
			const attempts = probes.map((fields) => {
				const body = minimalBody([...new Set(fields)], properties);
				// This reviewed branch requires a complete generation request even for the probe.
				if (model === "kling-4.0" && klingGeneration.some((mode) => mode === operation)) {
					Object.assign(body, { duration: 5, resolution: "720p", dynamic_range: "sdr" });
					if (!isFrameOperation(operation)) body.aspect_ratio = "16:9";
					if (operation === r2v && body.reference_image_urls) {
						const link = "https://images.example.org/front";
						Object.assign(body, {
							reference_image_urls: [link],
							image_urls: [link],
							kling_elements: [{ element_input_urls: [link, link] }],
						});
					}
					if (operation === "first-and-last-frame-to-video" && Array.isArray(body.image_urls))
						body.image_urls.push("https://media.example/1.png");
				}
				for (const field of Object.keys(body))
					if (Object.hasOwn(floors, field)) body[field] = floors[field];
				if (localized)
					Object.assign(body, {
						...localizedMediaProbe(),
						size: "auto",
						context_window: "auto",
						edit_precision: "high",
					});
				return validateBody(schemas, body, allRules, { model, operation, dispositions });
			});
			if (attempts.every((errors) => errors.length))
				reasons.push(`no valid minimal request: ${attempts[0][0]}`);
		}
	}
	const everywhere = [...perOperation.values()].reduce<string[] | null>(
		(common, reasons) => (common ? common.filter((reason) => reasons.includes(reason)) : reasons),
		null,
	);
	pending.push(...(everywhere ?? []));
	const operationPending: Record<string, string[]> = {};
	for (const [operation, reasons] of perOperation) {
		const own = reasons.filter((reason) => !pending.includes(reason));
		if (own.length) operationPending[operation] = own;
	}
	return { pending, operationPending };
}
