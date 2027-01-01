import type { Operation } from "../src/lib/core/driver";
import type { JsonObject } from "../src/lib/core/json";
import type { Evidence, ModelKey, ModelSpec, OutputKind } from "../src/lib/core/model";
import type { Price } from "../src/lib/core/price";

/**
 * Where a provider describes its models and its prices. The two are read apart, so either can come
 * from any place and fail without the other. `formats/` and `prices/` hold the readers.
 */
export type SourceFile = {
	provider: string;
	/** The only hosts that are read for this provider. */
	hosts: readonly string[];
	/** File beside the source with a license that must accompany its data. */
	license?: string;
	models: ModelReader;
	prices: PriceReader;
};

/** A source with the requests its driver can send. A documented route that matches none is reported. */
export type Source = SourceFile & { operations: Record<string, Operation> };

/** What every reader is given. */
export type Context = {
	provider: string;
	operations: Source["operations"];
	corrections: Corrections;
	/** Several pages may be asked for at once. It decides how many really are. */
	get: Get;
	readAt: string;
};

/** Reads every model without its price. It throws if it finds none, and then all of them stay. */
export type ModelReader = (
	context: Context & {
		/** Addresses of pages that described models in the last catalog. */
		described: Set<string>;
	},
) => Promise<Reading>;

/** Reads the prices of the given models. It throws if it finds none, and then all of them stay. */
export type PriceReader = (context: Context, models: ModelKey[]) => Promise<PriceBook>;

export type PriceBook = {
	notes: Note[];
	/** Model IDs on the price page, if it is one of the places where the provider lists its models. */
	listing?: Set<string>;
	/**
	 * The price of a model as the catalog will have it. `draft` is what was read of it this time. If the
	 * last version was kept, its options differ from those of the model, or it has no `spec`.
	 */
	priceOf(spec: ModelSpec, draft?: Draft): Priced;
};

export type Priced = {
	/**
	 * `unread`: the price could not be fully read this time, so the last one is better. `none`: the
	 * provider says that there is no price, so the last one is out of date.
	 */
	state: "read" | "unread" | "none";
	/** With `unread`, it is used only for a model without a last price. */
	price?: Price;
	/** The provider no longer says that it is free, so a last price of zero is out of date. */
	isNotFree?: true;
	notes?: Note[];
};

/** One model as read, before any check. */
export type Draft = {
	key: ModelKey;
	/** Missing when its description cannot be read. */
	spec: ModelSpec | undefined;
	evidence: Evidence[];
	/** What the model's own page or entry says about its price, for a price reader that needs it. */
	priceData?: JsonObject;
};

export type Reading = {
	drafts: Draft[];
	notes: Note[];
	/** Model IDs in each place where the provider lists them, such as a model list and its pages. */
	listings: Set<string>[];
	/** Addresses of pages that could not be read. After one of them, a missing model proves nothing. */
	unread: string[];
	/** A listing has an entry without a readable ID, which could be any missing model. */
	isIncomplete?: boolean;
	/** Model IDs that no driver can send. */
	leftOut?: Set<string>;
};

/** Reviewed fixes for what a provider's data leaves out or gets wrong. */
export type Corrections = {
	/** Reasons to leave out a model ID, an operation, both (`operation model`) or a route. */
	exclude?: Record<string, string>;
	/** Result kind of a model ID or an operation that its source gets wrong. */
	output?: Record<string, OutputKind>;
	/** Full names of model IDs whose title and ID say different things. */
	names?: Record<string, string>;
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
	/** Prompt flags that can change the price in ways the formula cannot read. */
	unpricedFlags?: string[];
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
