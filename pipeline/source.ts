import type { Operation } from "../src/lib/core/driver";
import type { OutputKind } from "../src/lib/core/model";

/** Where a provider describes its models. Everything specific to one provider is data. */
export type SourceFile = {
	provider: string;
	/** The only hosts that are read for this provider. */
	hosts: readonly string[];
	/** File beside the source with a license that must accompany its data. */
	license?: string;
} & (JsonCatalogSource | DocPagesSource | OpenApiSource);

/** A source with the requests its driver can send. A documented route that matches none is reported. */
export type Source = SourceFile & { operations: Record<string, Operation> };

/** A paged JSON list that already holds a JSON Schema for each model. */
export type JsonCatalogSource = {
	format: "json-catalog";
	url: string;
	operation: string;
	/** Which studio lists each of the provider's categories. Other categories are left out. */
	categories: Record<string, OutputKind>;
};

/** An index of HTML reference pages, each with one request description. */
export type DocPagesSource = {
	format: "doc-pages";
	index: string;
	/** Part of the address of every page to read. */
	pages: readonly string[];
	/** Markdown page with a table of model IDs under a heading for each kind of output. */
	models: { url: string; headings: Record<OutputKind, string> };
	referenceField: string;
	prices: {
		/** A public list with one example price for each model. */
		list: string;
		/** Start of the address of a public page for each model, which ends with its ID. */
		guides: string;
		/** Name of the price tables in the data of such a page. */
		field: string;
	};
};

/** An index of reference pages, each with an OpenAPI description of one model's requests beside it. */
export type OpenApiSource = {
	format: "openapi";
	/** Markdown page that links to the reference page of every model on offer. */
	index: string;
	/** Start of the address of a model's reference page, which ends with its name and `.md`. */
	pages: string;
	/** Start of the address of the description with the same name, which ends with `.json`. */
	specs: string;
	/** Public page with the price tiers of every model. */
	prices: string;
};

/** Reviewed fixes for what a provider's data leaves out or gets wrong. */
export type Corrections = {
	/** Reasons to leave out a model ID, an operation, both (`operation model`) or a route. */
	exclude?: Record<string, string>;
	/** Result kind of a model ID or an operation that its source gets wrong. */
	output?: Record<string, OutputKind>;
	/** Titles for fields that a model ID or an operation names only by a short code. */
	titles?: Record<string, Record<string, string>>;
	/** Fields that a page only names as working like those of another operation. */
	copyFields?: Record<string, { from: string; fields: string[] }>;
	/** Names that every price formula may use, as expressions. */
	priceTerms?: Record<string, string>;
	prices?: PriceCorrection[];
	/**
	 * Reasons why the prompt of a model ID or an operation accepts flags such as `--turbo`, where its own
	 * description does not say so.
	 */
	promptFlags?: Record<string, string>;
	/** Operations that cost nothing, each with the words of its page that say so. */
	free?: Record<string, string>;
};

/** How to read a price whose text needs a person. It holds only while that text stays the same. */
export type PriceCorrection = {
	/** Fingerprint of the reviewed price text of each model. */
	models: Record<string, string>;
	/** Why this reading is right. */
	note: string;
	/** In a price read from a table of settings, `table` stands for what the table says. */
	formula?: string;
	terms?: Record<string, string>;
	/** Values to expect in a field whose schema lists none. Others have no known price. */
	choices?: Record<string, string[]>;
	/** Rates in the price data that do not change the total. */
	ignore?: string[];
	basis?: "maximum";
};

/** Something a person may want to know about a build. */
export type Note = {
	about: "provider" | "page" | "route" | "model" | "option" | "example" | "price";
	subject: string;
	text: string;
	/** Something broke or changed that a person must fix. The rest is known and only listed. */
	urgent?: true;
};

export type Get = (url: string) => Promise<string>;
