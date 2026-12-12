import type { QueueReferences } from "../queue-row";

/** A line of a ToAPIs page's Markdown rendering and the text quoted from it. */
export type PageQuote = { readonly line: number; readonly quote: string };

/** Where a page writes out the image status route and where it links the status page (S:587). */
export type StatusRoute = {
	readonly names: readonly PageQuote[];
	readonly links: readonly PageQuote[];
};

/**
 * What a page settles for one key, for every ID it types. A provider-unsupported key gives its
 * reason and quotes the line that says so, read on `observedOn`; an unknown key carries its
 * open question; a pending key names what its slice still needs.
 */
export type KeyVerdict =
	| {
			readonly state: "unsupported";
			/** Why the provider does not support the key, as the inventory shows it. */
			readonly reason: string;
			readonly line: number;
			readonly quote: string;
			readonly observedOn: string;
	  }
	| {
			readonly state: "unknown";
			readonly question: number | "documented one output" | "documented output bound";
			readonly reason: string;
	  }
	| { readonly state: "pending"; readonly reason: string };

/**
 * A ToAPIs docs page as its descriptor records it. A stub records only what its key verdicts
 * need. The digest is the SHA-256 of the page's Markdown rendering (`<url>.md`).
 */
export type ToapisPage = {
	readonly url: string;
	readonly accessed: string;
	readonly markdownSha256: string;
	readonly models: readonly string[];
	readonly status: StatusRoute;
	/** One verdict per operation, for each of `models`. */
	readonly verdicts?: Readonly<Record<string, KeyVerdict>>;
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Why a field, or part of its domain, has no covered path: pending a slice, or unknown. */
export type FieldGap = {
	readonly state: "pending" | "unknown";
	readonly reason: string;
	readonly question?: number;
};

/** A custom `WIDTHxHEIGHT` range, as `custom-size.ts` checks it. */
export type PageCustomRange = {
	readonly multipleOf?: number;
	readonly minSide?: number;
	readonly maxSide?: number;
	readonly minPixels?: number;
	readonly maxPixels?: number;
	readonly maxAspect?: number;
};

/** A typed `W:H` ratio beside the listed values: whole components up to `maxComponent`. */
export type PageCustomRatio = { readonly maxComponent: number; readonly maxAspect: number };

/**
 * One documented field of a ToAPIs page, sent or not. A `metadata.*` wire sits under the body's
 * `metadata` object. Siluet offers a field unless it has a `gap`; the composer never sends a value
 * outside its documented domain.
 */
export type DescriptorField = {
	/** Applies only to reference images, not text generation. */
	readonly editOnly?: true;
	readonly wire: string;
	readonly kind: "enum" | "boolean" | "integer" | "number" | "free-text" | "count" | "construct";
	readonly quote: PageQuote;
	readonly values?: readonly Json[];
	readonly min?: number;
	readonly max?: number;
	/** Free text's documented limit, in code points. */
	readonly maxLength?: number;
	/** The page's stated default, when it states one. */
	readonly default?: Json;
	/** Not offered: why the field has no covered path. */
	readonly gap?: FieldGap;
	/** The exact operation where a field otherwise held by a gap is offered. */
	readonly offerOn?: { readonly model: string; readonly operation: "text-to-image" };
	/** Custom sizes beside the listed values: offered within the range, or held by a gap. */
	readonly custom?:
		| { readonly range: PageCustomRange; readonly pending: string }
		| { readonly gap: FieldGap };
	/** A typed custom ratio beside the listed values, pending its class (H3). */
	readonly customRatio?: PageCustomRatio & { readonly pending: string };
	/** Names the page allows beyond the listed ones without listing them (question 11). */
	readonly unlisted?: { readonly reason: string; readonly values: string };
	/** Documented values held back until a later slice: one envelope item, never offered. */
	readonly held?: {
		readonly values: readonly Json[];
		readonly slice: string;
		readonly reason: string;
	};
	/** Tiers whose output the page bounds, with that bound: Review states it (G10a D2). */
	readonly documented?: { readonly values: readonly Json[]; readonly maxPixels: number };
	/** The value the composer starts on; a tier field's is its largest offered tier (G16). */
	readonly preselect?: Json;
	/** Left out of the body when empty. */
	readonly optional?: true;
	/** The IDs that carry the field, where only some of the page's IDs do. */
	readonly models?: readonly string[];
	/** Per-ID values, where the page narrows the field for some IDs. */
	readonly valuesFor?: Readonly<Record<string, readonly Json[]>>;
};

/** A field the page documents that Siluet records and never sends, with why. */
export type RecordedField = {
	readonly wire: string;
	readonly quote: PageQuote;
	readonly reason:
		| "alias"
		| "pinned"
		| "fixed"
		| "callback"
		| "business identifier"
		| "parent task";
};

/** Values that cannot go together, as the composer and Queue refuse them (`QueueCombination`). */
export type PageCombination = {
	readonly when: Readonly<
		Record<string, Json | { readonly custom: true } | { readonly any: true }>
	>;
	readonly refuses: Readonly<
		Record<string, readonly (Json | { readonly custom: true } | { readonly any: true })[]>
	>;
	readonly quote: PageQuote;
};

/**
 * An admitted ToAPIs image page (G10a): it names or links the status route and states one output,
 * so its text-to-image keys are typed in full. Every quote stays server-side; the browser reads
 * only the projection `catalog:derive` writes from it.
 */
export type AdmittedPage = ToapisPage & {
	/** The page's `POST https://api.toapis.com/v1/images/generations` line (`toapis.com` until
	 * 2026-12-09). */
	readonly origin: PageQuote;
	/** The line that states one output per request. */
	readonly oneOutput: PageQuote;
	/** D4: declared with the page's `disable_nsfw`, or open-absent. */
	readonly d4:
		| { readonly state: "declared"; readonly quote: PageQuote; readonly accountRegion?: true }
		| { readonly state: "open-absent" };
	/** `1` where the page documents a count field Siluet pins at `n: 1`. */
	readonly count: 1 | null;
	/** The ordinary reference edit on the same JSON route, with page-bound limits. */
	readonly edit?: {
		readonly max: number;
		readonly countQuote: PageQuote;
		readonly file: NonNullable<QueueReferences["file"]>;
		readonly fileQuote?: PageQuote;
		readonly order?: true;
		readonly prompt?: NonNullable<QueueReferences["prompt"]> & { readonly quote: PageQuote };
		readonly fixed?: Readonly<Record<string, boolean>>;
		readonly directPrompt?: PageQuote;
		readonly followsAuto?: { readonly wire: string; readonly quote: PageQuote };
	};
	readonly fields: readonly DescriptorField[];
	readonly combinations: readonly PageCombination[];
	/** What bounds the output for Save: the page's maximum pixels, or Gallery's statement. */
	readonly saveBound:
		| { readonly mode: "pixels"; readonly maxPixels: number; readonly quote: PageQuote }
		| { readonly mode: "tier"; readonly statement: "gallery" };
	readonly recorded: readonly RecordedField[];
	/**
	 * The page's sequential image set (multi-output image sets spec, T3): `n` = N with
	 * `metadata.sequential_image_generation: "auto"` and `metadata.sequential_image_generation_options:
	 * {max_images: N}`, N 2–15, beside 0 to `references` reference images, the two together at most
	 * `total`. Without the mode a request makes one image, so text and edit pin `n` to 1.
	 */
	readonly sequential?: {
		readonly max: number;
		readonly references: number;
		readonly total: number;
		/** "Passing `n > 1` alone does not automatically enable sequential mode". */
		readonly countAlone: PageQuote;
		/** The mode's `auto` value: "can generate multiple images". */
		readonly auto: PageQuote;
		/** `max_images`: "the maximum number of images to generate, Range: 1-15". */
		readonly maxImages: PageQuote;
		/** "Total reference images + generated images must be ≤ 15". */
		readonly totalQuote: PageQuote;
	};
};
