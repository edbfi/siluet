import { multipleOutputsClass } from "../../../src/lib/shared/media-catalog/image-verified";
import { frameFields } from "../../../src/lib/shared/video-studio/frame-geometry";
import { type Key, p3 } from "../assignment";

export const coverageStates = [
	"verified",
	"contract-covered",
	"pending",
	"unsupported",
	"unknown",
] as const;
export type CoverageState = (typeof coverageStates)[number];
export type CoverageItem = Key & {
	/** The slice, Phase 3 family or question that holds the item's key. */
	slice: string;
	/** The option, and the values this item covers, or none for the key itself. */
	option?: string;
	values?: string;
	state: CoverageState;
	reason: string;
	/** The open question that records missing evidence: a spec number or an inventory label. */
	question?: number | string;
	evidence?: string;
	/** A documented value that a Siluet envelope excludes until the envelope is raised. */
	envelope?: true;
};

/** A queued count with no documented maximum; queueing and qualification decide its class. */
export const noMaximumCount = "no documented maximum; counts above 1 are left out";

/** Frame-bearing options, whose items a frame-held key reports unknown with question 11. */
export const frameBearing = new Set<string>(frameFields);

/** Character and object elements on Kling image rows, a Phase 3 input (spec, bespoke work). */
export const elementsFamily = p3("character and object elements");

/** More than 10 video references: the documented tail above Siluet's offer (G8b). */
export const manyVideoReferences = p3("more than 10 video references");
/** Video and audio references, which G8b never sends. */
export const mediaReferences = p3("video or audio references");

/** The six kinds of tag-blocking item (docs-first rule). */
export const tagKinds = ["A", "B", "B-local", "C", "D", "E"] as const;
export type TagKind = (typeof tagKinds)[number];

/**
 * One tag-blocking item: a Blocking operation (A), a family's untested class (B) or local-file kind
 * (B-local), an operation that can queue but whose composer is incomplete (C) or whose output
 * Gallery cannot save yet (D), or one coverage item a guard catches (E).
 */
export type TagItem = {
	kind: TagKind;
	family: string;
	reason: string;
	key?: Key;
	/** The class or local-file kind of a B or B-local item. */
	class?: string;
};

/** The closed categories of listed gaps. A listed gap never blocks, and the release notes name it. */
export const listedCategories = {
	1: "image operations whose docs don't state their output count",
	2: "facts an approved check could not settle, including reviewed pages with no status route",
	3: "single values left out because no bound is documented",
} as const;
export type ListedGap = {
	category: keyof typeof listedCategories;
	key: Key;
	reason: string;
	evidence?: string;
};

/**
 * The classes the docs-first rule names beyond today's qualified ones. With each family's
 * registry, the list of classes is closed.
 */
export const untestedClasses = {
	outputs: multipleOutputsClass,
	referenceVideo: "reference video",
	referenceAudio: "reference audio",
	sourceVideo: "source video",
	elements: "elements",
	framesBesideReferences: "frames beside references",
	number: "number",
	freeText: "free text",
	oneOf: "oneOf",
	anyOf: "anyOf",
	nested: "nested object",
} as const;

/** The tag-blocking count: the sum of the six kinds. */
export function tally(tag: readonly TagItem[]) {
	const blocking = Object.fromEntries(tagKinds.map((kind) => [kind, 0])) as Record<TagKind, number>;
	for (const item of tag) blocking[item.kind]++;
	return { blocking, tagBlocking: tag.length };
}
