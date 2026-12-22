import type {
	KlingModel,
	KlingOperationEvidence,
} from "../../../src/lib/server/providers/toapis/kling-operation-evidence";
import type sourceRecord from "../sources/sources.json";

/** A redirect a watched page answers with, pinned without following it. */
export type Redirect = { readonly status: number; readonly location: string };

/** A watched redirect as the mirror records it: its status and `Location`, never followed. */
export const redirectText = ({ status, location }: Redirect) => `${status} ${location}\n`;

/** A page whose digest a reviewed state depends on. */
export type WatchedPage = {
	kind:
		| "rest"
		| "poyo-model"
		| "toapis-descriptor"
		| "toapis-model-list"
		| "toapis-catalog"
		| "toapis-index"
		| "toapis-guide"
		| "frame-source"
		| "evidence-source";
	url: string;
	/** The body's SHA-256; absent on a page watched by its quotes instead. */
	sha256?: string;
	/** Exact SHA-256 of a reviewed publication with an identical pinned Markdown body. */
	publishedSha256?: string;
	/** A page whose body does not reproduce: the words a record quotes must still stand on it. */
	quoted?: Quoted;
	/** A host's OpenAPI input whose element fields alone are pinned. Its examples reorder. */
	elementSchema?: string;
	note: string;
	/**
	 * A model page's recorded Output Schema problems per mode (G8b): drift reports only a problem
	 * that differs from them, so a held page or a recorded reference-mode problem stays quiet.
	 */
	verdict?: {
		problems: readonly string[];
		frames?: readonly string[];
		references?: readonly string[];
		/** An image page's edit verdict; its `problems` are then text-to-image's. */
		edits?: readonly string[];
		media?: "image";
		/** The sentences its review read by hand, which stay quiet while the page carries them. */
		reviewed?: readonly string[];
	};
	/** A ToAPIs descriptor's recorded status route: the lines that name it and that link it. */
	status?: { names: readonly number[]; links: readonly number[] };
	/** Kling operation verdicts bound to this guide's exact bytes. */
	klingEvidence?: { model: KlingModel; records: readonly KlingOperationEvidence[] };
	/**
	 * A page that answers with a redirect: its status and `Location`, never followed. The mirror
	 * records `redirectText`, and `sha256` is that text's digest.
	 */
	redirect?: Redirect;
};
/**
 * Quoted words on a page, read as text with markup tags as spaces and whitespace runs as one
 * space, and, with a section, only from its first marker to the next end marker.
 */
export type Quoted = {
	/** Ignore embedded copies of the page's text in scripts and other inert HTML. */
	visibleHtml?: boolean;
	quotes: readonly string[];
	section?: { from: string; to: string };
	/** Lists the quotes give in full: the page's items between each pair must be the quotes' own. */
	lists?: readonly QuotedList[];
	/**
	 * Sections read whole: the page's text from each marker to its next end marker, trimmed, must
	 * hold the SHA-256 the review read, so a sentence added anywhere in it is drift.
	 */
	sections?: readonly QuotedSection[];
};
/**
 * A section of a quoted page read whole, from its marker to the next end marker. With `within`, a
 * marker that repeats on the page, such as one per model, is read only from `within.from` to the
 * next `within.to` after it, such as the next model's heading, or to the page's end, so a section
 * missing under its own heading is never read from another's. A table section retains row and
 * cell boundaries so a price moved into another model's column changes the digest.
 */
export type QuotedSection = {
	within?: { from: string; to: string };
	from: string;
	to: string;
	tableCells?: boolean;
	wanExamples?: boolean;
	sha256: string;
	/** Evidence anchored within this section, even if the same words appear elsewhere. */
	quotes?: readonly string[];
};
/**
 * One list of frames on a page, from its marker to the next end marker. A frame is read with or
 * without spaces around its `*`, `×` or `x` and reported with the list's own separator.
 */
export type QuotedList = { from: string; to: string; separator: "*" | "×" };
/** What a re-pin recorded: the source record, the committed projections and the watched pages. */
export type Baseline = {
	record: typeof sourceRecord;
	catalog: string;
	openapi: string;
	pages: WatchedPage[];
};
/** Reads a mirror-relative path, or undefined when the file was not fetched. */
export type Mirror = (path: string) => string | undefined;
