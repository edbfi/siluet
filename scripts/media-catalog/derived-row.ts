import type { CustomRange } from "../../src/lib/shared/media-catalog/custom-size";
import type { FilteringEvidence } from "../../src/lib/shared/media-catalog/filtering";
import type { FrameSlot } from "../../src/lib/shared/media-catalog/frame-roles";
import type { StatedType, ValueMatch } from "../../src/lib/shared/media-catalog/queue-row";
import type { ReferenceHint } from "../../src/lib/shared/video-studio/poyo-references";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Domain = {
	values?: Json[];
	minimum?: number;
	maximum?: number;
	maxLength?: number;
};
export type DerivedOption = {
	field: string;
	kind:
		| "enum"
		| "integer"
		| "number"
		| "boolean"
		| "free-text"
		| "prose"
		| "count"
		| "color"
		| "construct"
		| "rule";
	/** The domain both sources accept; for free text, the documented length. */
	domain: Domain;
	/** Each source's domain where they disagree. */
	disputed?: { catalog: Domain; api: Domain };
	default: { state: "resolved"; value: Json } | { state: "unresolved"; reason: string };
	/** Why the option has no covered path beyond its row's slice, if any. */
	gap?: { state: "pending" | "unknown"; reason: string; question?: number };
	/** The state of values beyond a reviewed rule's listed set, such as custom sizes. */
	custom?: {
		state: "pending" | "unknown";
		reason: string;
		question?: number;
		envelope?: true;
		range?: CustomRange;
	};
	/** The operations on which a reviewed rule says the field may be omitted. */
	optional?: string[];
	/** What the provider does when the optional field is left out. */
	omitted?: string;
	/** The documented value a reviewed rule says the composer starts on. */
	preselect?: string | number;
	/**
	 * Pairs a reviewed rule refuses while Poyo.ai's sources dispute them, each unknown with
	 * question 8 and both quotes once the key has a covered path.
	 */
	disputedCombinations?: {
		when: Record<string, ValueMatch>;
		refuses: Record<string, ValueMatch[]>;
		question: 8;
		quotes: string[];
	}[];
	/**
	 * Names a page allows beyond its listed values without listing them (G10a, R3.1): unknown with
	 * question 11, apart from the custom branch.
	 */
	unlisted?: { state: "unknown"; reason: string; question: 11; values: string };
	/**
	 * Documented values held back until a later slice. Only Save limits carry an envelope. The offered
	 * domain leaves them out. ToAPIs Kling 4.0's `8K` waits for G13d.
	 */
	held?: { values: Json[]; slice: string; reason: string; envelope: boolean };
	/** Tiers whose output a ToAPIs page bounds, so they are not undocumented (G10a D2). */
	documentedTiers?: Json[];
};
/** A pair of values a schema or rule refuses together: `when` one field matches, `refuses` others. */
export type Combination = {
	when: Record<string, ValueMatch>;
	refuses: Record<string, ValueMatch[]>;
};
/**
 * How a reference edit sends its ordered `image_urls`: 1 to the documented maximum, at most 10
 * (an undocumented maximum keeps Siluet's cap). Order is promised only where a reviewed quote
 * says so on each source; otherwise Review states the caveat. A video reference mode (G8b) sends
 * its reviewed wire, 1 to the smaller of its documented maximum and 10, with its order
 * promised where a bound quote says so and the prompt's naming hint where one is quoted.
 */
export type References = {
	wire: "image_urls" | "reference_image_urls";
	min: number;
	max: number;
	/** The documented maximum: a `maxItems` or a bound reference note, or null when undocumented. */
	documentedMax: number | null;
	base?: true;
	order: { promised: true; quote: string } | { caveat: true };
	/** How the prompt names the references, as a bound quote gives it (G8b). */
	hint?: ReferenceHint;
};
/**
 * A second-role input an edit sends beside its references (G6b): Ideogram's `reference_image_urls`,
 * 0 to its documented maximum, emitted only where a reviewed role note binds each pinned source.
 * No source states an order, so Review states the caveat. `role` is a bound page's sentence on
 * what the input does.
 */
export type Guides = {
	wire: "reference_image_urls";
	min: number;
	max: number;
	order: { caveat: true };
	role?: string;
};
export type DerivedRow = {
	/** A ToAPIs video row whose one-output count note is missing or stale (G11a decision 1). */
	countHeld?: true;
	/** Text Auto binds both schemas and every guide behind its limits. */
	textAuto?: true;
	/** Seedance 2 frame Auto binds both schemas and every guide that describes it. */
	frameAuto?: true;
	model: string;
	media: string;
	route: string;
	operations: string[];
	category: string | null;
	catalog: string | null;
	/** SHA-256 of the model's OpenAPI (REST) input, or null without a spec. */
	rest: string | null;
	spec: string | null;
	basis: string | null;
	d4: FilteringEvidence;
	/** Reasons the whole row is pending, whatever its slice. */
	pending: string[];
	/**
	 * Reasons only some operations are pending: a construct a reviewed disposition covers on the
	 * other operations, or an operation without a valid minimal request.
	 */
	operationPending?: Record<string, string[]>;
	/**
	 * How each evaluated operation sends one output: `1` where a documented count field accepts
	 * 1, `null` where a reviewed note shows that mode returns one output. Absent when none is.
	 */
	counts?: Record<string, number | null>;
	/** Why an evaluated operation has no evidence of one output, by operation. */
	outputPending?: Record<string, string>;
	/**
	 * The output type a mode without an `output_format` option states it returns, by operation:
	 * bria-rmbg-3.0's "transparent PNG", Recraft V4.1's WebP. Gallery still verifies what arrives.
	 */
	expected?: Record<string, StatedType>;
	/**
	 * The container of the example output a bound Poyo.ai model page shows, by operation: the
	 * lowercase extension of its file name (`mp4`, `webm`). Absent where no page note binds one.
	 */
	examples?: Record<string, string>;
	inputs: string[];
	options: DerivedOption[];
	/** The schemas' `not {A, B}` combinations, which the composer disables and Queue refuses. */
	combinations?: Combination[];
	/** The ordered references an edit or a background removal sends, when the row has one. */
	references?: References;
	/** Above the schemas' intersection: an unknown coverage tail, never a Queue choice. */
	disputedReferenceMax?: { catalog: number; rest: number };
	/** The second-role input an edit sends after its references, where a role note binds it. */
	guides?: Guides;
	/**
	 * Each frame operation's slots in role order, where reviewed role notes quote every role (G8).
	 * A frame operation without them is refused "role not quoted".
	 */
	frames?: Record<string, readonly FrameSlot[]>;
};
