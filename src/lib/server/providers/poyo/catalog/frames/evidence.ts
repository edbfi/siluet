import type { FirstFrameRecords } from "./first-frame";

/** A stated frame or bound: the page and its words, with the body's SHA-256 where it reproduces. */
export type StatedSource = {
	readonly url: string;
	readonly accessedAt: string;
	readonly quote: string;
	readonly sha256?: string;
};
/** A frame Siluet measured on a real clip: the clip, when, and its `moov` box's SHA-256. */
export type MeasuredSource = {
	readonly clip: string;
	readonly measuredAt: string;
	readonly moovSha256: string;
};
export type FrameSource = StatedSource | MeasuredSource;

/** One stated frame of one tier and ratio on the rows of one model family. */
export type StatedFrame = {
	readonly models: readonly string[];
	readonly tier: string;
	readonly ratio: string;
	readonly width: number;
	readonly height: number;
	readonly sources: readonly FrameSource[];
	/** The operations whose requests its sources size; absent, every operation. */
	readonly operations?: readonly string[];
};

/** A bound on every frame of one tier, on a row without a ratio or tier field. */
export type FrameBound = {
	readonly model: string;
	/** The tier the bound covers, or null for a row with no tier field. */
	readonly tier: string | null;
	readonly edge: number;
	readonly area: number;
	/** The ratios the bound covers; absent, every ratio, and a cell may omit its ratio. */
	readonly ratios?: readonly string[];
	/**
	 * The ratio the source documents as its default, one of `ratios`. Only with it does a cell that
	 * omits the ratio take a ratio-scoped bound; a source that requires a ratio (Runway's) has none.
	 */
	readonly defaultRatio?: string;
	readonly sources: readonly StatedSource[];
	/**
	 * The host whose pages alone size the row, serving the model under its name (owner decisions,
	 * 2026-12-10); Review names it beside the bound.
	 */
	readonly host?: string;
	/**
	 * The operations a bound alone covers: on them it sizes every cell of its tier and ratios, before
	 * any stated frame, where a source states the tier but no frame of that operation. Absent, the
	 * bound covers every operation's cells that omit a tier or ratio.
	 */
	readonly operations?: readonly string[];
};

/** A row whose text mode reads `auto` as 16:9, in the row's own words. */
export type AutoNote = { readonly model: string; readonly quote: string };

/**
 * A tier that bounds area rather than its label's height, or whose frame no source states for the
 * mode: these ratios may come out over Gallery's limits, so they stay held (D).
 */
export type AreaTier = {
	readonly model: string;
	readonly tier: string;
	readonly ratios: readonly string[];
	readonly reason: string;
};

/** A label reading recorded with the row's own words where no page states its frame. */
export type LabelNote = { readonly model: string; readonly tier: string } & StatedSource;

/**
 * Where a frame record's quote stands: a reviewed docs page at its SHA-256, as page-reviews.json
 * records it under `following`, or a field's description in the row's catalog or REST schema at
 * that schema's SHA-256.
 */
export type FrameEvidence =
	| (StatedSource & { readonly kind: "page"; readonly sha256: string })
	| {
			readonly kind: "schema";
			readonly source: "catalog" | "rest";
			readonly field: string;
			readonly sha256: string;
			readonly quote: string;
	  }
	/**
	 * A row whose ratio no quote or frame-mode example ties to image mode (decision 4): its catalog
	 * `aspect_ratio` at this digest, with the description's words where it has one.
	 */
	| {
			readonly kind: "ratio";
			readonly source: "catalog";
			readonly field: "aspect_ratio";
			readonly sha256: string;
			readonly quote?: string;
	  }
	/**
	 * Where Poyo.ai says nothing for the mode, the model maker's own pages (decisions, "Vendor frame
	 * evidence"): `quote` is the sentence that names the mode, standing in one of `sources`, each of
	 * which `catalog:drift` watches. Only a `prose` record may cite them, and only for the `tiers`
	 * and `ratios` those quotes state: a cell outside them stays held.
	 */
	| {
			readonly kind: "vendor";
			readonly quote: string;
			readonly sources: readonly StatedSource[];
			readonly tiers: readonly string[];
			readonly ratios: readonly string[];
			/**
			 * The host whose pages tie the ratio to the mode, where a host serving the model under its
			 * name does rather than the maker (owner decisions, 2026-12-10); Review names it.
			 */
			readonly host?: string;
			/** Beside a host, the model maker whose own pages also tie the ratio to the mode. */
			readonly maker?: string;
	  };

/**
 * A frame operation whose output follows its starting frame (G8, decision 4): its source quotes
 * that, bound by SHA-256. Its tiers are offered within their shape bound. `auto` is the row's words
 * where its `auto` or `adaptive` value follows the input image; without them those values stay
 * unknown on the frame operation. Where Poyo.ai says nothing about that value, `autoSources` may
 * quote the model maker's own pages for that mode instead (decisions, "Vendor frame evidence"):
 * `auto` then stands in one of them, and `catalog:drift` watches each.
 */
export type InputFollowing = {
	readonly model: string;
	readonly operations: readonly string[];
	readonly source: FrameEvidence;
	readonly auto?: string;
	readonly autoSources?: readonly StatedSource[];
	/** With `autoSources`: the one value and the tiers the vendor's words cover. */
	readonly autoValue?: string;
	readonly autoTiers?: readonly string[];
};

/**
 * A frame operation that sends its chosen ratio as setting the output (G8), or a
 * reference mode whose source ties its ratio to that mode (G8b): a reviewed note bound
 * to its source's SHA-256 that quotes the per-key evidence. Its cells read as its text cells do.
 * `prose` quotes a sentence (a field description, or a page's words under `ratios`); `example`
 * binds the page's own example request, which must send non-empty media and an explicit ratio and
 * name the record's own model.
 */
export type ExplicitRatio = {
	readonly model: string;
	readonly operations: readonly string[];
	readonly rule: "prose" | "example";
	readonly source: FrameEvidence;
};

/** Records the verdict reads; tests pass their own to drop or add a bound. */
export type FrameRecords = {
	readonly stated?: readonly StatedFrame[];
	readonly bounds?: readonly FrameBound[];
	readonly autoNotes?: readonly AutoNote[];
	readonly areaTiers?: readonly AreaTier[];
	readonly following?: readonly InputFollowing[];
	readonly firstFrames?: FirstFrameRecords;
	readonly explicit?: readonly ExplicitRatio[];
};
