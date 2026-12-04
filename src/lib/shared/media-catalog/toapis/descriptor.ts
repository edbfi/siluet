/** A line of a ToAPIs page's Markdown rendering and the text quoted from it. */
export type PageQuote = { readonly line: number; readonly quote: string };

/** Where a page writes out the image status route and where it links the status page (S:587). */
export type StatusRoute = {
	readonly names: readonly PageQuote[];
	readonly links: readonly PageQuote[];
};

/**
 * What a page settles for one key, for every ID it types. A provider-unsupported key quotes the
 * line that says so, read on `observedOn`; an unknown key carries its open question; a pending
 * key names what its slice still needs.
 */
export type KeyVerdict =
	| {
			readonly state: "unsupported";
			readonly line: number;
			readonly quote: string;
			readonly observedOn: string;
	  }
	| { readonly state: "unknown"; readonly question: number; readonly reason: string }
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
