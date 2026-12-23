import {
	isKlingImageEdit,
	isKlingNamed,
	isKlingSet,
} from "../../../src/lib/shared/gallery/kling-image-set";
import { isLocalizedKey, referenceCap } from "../../../src/lib/shared/image-studio/references";
import {
	manyReferencesClass,
	maskClass,
	secondRoleClass,
	unqualifiedClass,
} from "../../../src/lib/shared/media-catalog/eligibility";
import { type QueueKey, sameQueueKey } from "../../../src/lib/shared/media-catalog/queue-row";
import { klingReferences } from "../../../src/lib/shared/video-studio/kling-references";
import { kling30Pair } from "../../../src/lib/shared/video-studio/kling30-pair";
import type { Key } from "../assignment";
import { type DerivedRow, excludedOn } from "../derive";
import { poyoActionFields, referenceObligations } from "../providers/poyo/inputs";
import { queueRow } from "../queue-build";
import { type CoverageItem, elementsFamily } from "./items";
import { keyReasons } from "./keys";
import { manyReferencesReason, policies, policyFor } from "./policy";

/**
 * The obligations of one key's media inputs that the full contract documents (spec, "Option
 * obligations"). A reference edit counts its references once: a covered key only its tail above
 * Siluet's cap (undocumented: question 11; documented above 10: G6b), and any other key its whole
 * range, pending with its key's reasons.
 */
export function inputObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	slice: string,
	covered: "verified" | "contract-covered" | null = key.verified ? "verified" : null,
	classes?: readonly string[],
): CoverageItem[] {
	const policy = policyFor(key.provider, policies);
	const qualified = classes ?? policy.imageClasses([row]);
	const items: CoverageItem[] = [];
	if (isLocalizedKey(key)) {
		const base = { ...key, slice };
		const link = (option: string, values: string, inputClass?: string): CoverageItem => {
			const missing = inputClass && !qualified.includes(inputClass) ? inputClass : undefined;
			return {
				...base,
				option,
				values,
				state: missing ? "pending" : (covered ?? "pending"),
				reason: missing ? unqualifiedClass(missing) : covered ? "public links" : slice,
			};
		};
		return [
			link("image_urls", "1 source"),
			link("mask_url", "1 mask", maskClass),
			link("reference_image_urls", "0–3 guides", secondRoleClass),
			{
				...base,
				option: "mask_url",
				values: "local files",
				state: "pending",
				reason:
					"Localized edits require public links for all roles until mask formats and EXIF rotation are known.",
			},
		];
	}
	const actionField = poyoActionFields(key, slice);
	if (actionField) {
		return row.inputs
			.filter(actionField)
			.map((option) => ({ ...key, slice, option, state: "pending", reason: slice }));
	}
	if (key.provider === "poyo") items.push(...referenceObligations(key, row, slice, covered));
	const { references } = row;
	if (references && key.operation === "reference-image-edit") {
		const base = { ...key, slice, option: references.wire };
		const { min, max, documentedMax } = references;
		if (!covered) {
			const reasons = keyReasons(row, key.operation);
			items.push({
				...base,
				values: `${min}–${documentedMax ?? "…"}`,
				state: "pending",
				reason: reasons.length ? reasons.join("; ") : slice,
			});
		} else if (documentedMax === null)
			items.push({
				...base,
				values: `${max + 1}–…`,
				state: "unknown",
				reason: `${policy.name} does not document how many references this model accepts`,
				question: 11,
			});
		else if (
			documentedMax > referenceCap &&
			(max < documentedMax || !qualified.includes(manyReferencesClass))
		)
			// The tail above Siluet's cap leaves only once the row offers it whole and a registered
			// representative qualifies the class (G6b).
			items.push({
				...base,
				values: `${referenceCap + 1}–${documentedMax}`,
				state: "pending",
				reason: manyReferencesReason(policy),
			});
	}
	// A second-role reference input on an image edit, such as Ideogram's reference_image_urls, is
	// documented, and leaves only once a role note binds it on the row and a registered
	// representative qualifies its class (G6b).
	if (
		row.media === "image" &&
		key.operation === "reference-image-edit" &&
		row.inputs.includes("reference_image_urls") &&
		!(row.guides && covered && qualified.includes(secondRoleClass))
	)
		items.push({
			...key,
			slice: "G6b",
			option: "reference_image_urls",
			state: "pending",
			reason: "class not yet qualified: second-role reference",
		});
	const excluded = excludedOn(row, key.operation);
	for (const input of row.inputs.filter(
		(name) => /^(kling_)?elements$/.test(name) && !excluded.has(name),
	)) {
		const base = { ...key, slice, option: input };
		if (covered === "verified" && isKlingImageEdit(key) && qualified.includes("elements")) {
			items.push({
				...base,
				state: "verified",
				reason: "Kling Image 4.0 edit fixtures through position 31",
			});
			continue;
		}
		if (isKlingNamed(key) && covered && qualified.includes("elements")) {
			const named = queueRow(row, key.operation as "text-to-image" | "reference-image-edit");
			if (typeof named !== "string" && named.references?.elements) {
				items.push(
					{
						...base,
						values: `1–7 elements, 1–4 views each, ${named.references.max ? "up to 10 with" : "without"} ordinary images`,
						state: "contract-covered",
						reason: "Kling Image 4.0 edit elements, sent with named views",
					},
					{
						...base,
						values: "above 7 elements or 4 views",
						state: "unknown",
						reason: `${policy.name} does not document how many elements this model accepts`,
						question: 11,
					},
				);
				continue;
			}
		}
		if (
			input === "kling_elements" &&
			covered === "verified" &&
			isKlingSet(key) &&
			qualified.includes("elements")
		) {
			const series = queueRow(row, "sequential-image-set");
			if (typeof series !== "string" && series.references?.elements) {
				items.push({
					...base,
					state: "contract-covered",
					reason: "Kling Image 4.0 edit elements with the ordered series through position 31",
				});
				continue;
			}
		}
		if (sameQueueKey(key as QueueKey, kling30Pair) && covered === "verified") {
			const pair = queueRow(row, kling30Pair.operation);
			if (typeof pair !== "string" && pair.subjects) {
				items.push(
					{
						...base,
						values: "1–3 public subjects with both frames, 2–4 image views or one video each",
						state: "verified",
						reason: "Kling 3.0 Standard pair fixtures",
					},
					{
						...base,
						values: "above 3 subjects",
						state: "unknown",
						reason: `${policy.name} does not document how many elements this model accepts`,
						question: 11,
					},
				);
				continue;
			}
		}
		const kling = covered === "verified" && klingReferences(key);
		if (kling)
			items.push({
				...base,
				values: "1–4 image subjects with references, 2–4 views each, up to ten links",
				state: "verified",
				reason: "Kling 4.0 reference fixtures",
			});
		items.push({
			...base,
			...(kling && {
				values: "above ten links, without ordinary references or with video subjects or references",
			}),
			state: "pending",
			reason: elementsFamily,
		});
	}
	return items;
}
