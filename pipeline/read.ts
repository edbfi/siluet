import type { Evidence, ModelKey, ModelSpec } from "../src/lib/core/model";
import { readDocPages } from "./formats/doc-pages";
import { readJsonCatalog } from "./formats/json-catalog";
import { readOpenApi } from "./formats/openapi";
import type { Corrections, Get, Note, Source } from "./source";

/** One model as read, before any check. `spec` is missing when its description cannot be read. */
export type Draft = {
	key: ModelKey;
	spec: ModelSpec | undefined;
	evidence: Evidence[];
	/** Its price could not be read, so the last one is better than what the spec has. */
	isPriceUnread?: true;
	/** The provider says that it has no price, so the last one is out of date. */
	hasNoPrice?: true;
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
};

export function read(
	source: Source,
	corrections: Corrections,
	get: Get,
	readAt: string,
	/** Addresses of pages that described models in the last catalog. */
	described: Set<string>,
): Promise<Reading> {
	switch (source.format) {
		case "json-catalog":
			return readJsonCatalog(source, corrections, get, readAt);
		case "doc-pages":
			return readDocPages(source, corrections, get, readAt, described);
		case "openapi":
			return readOpenApi(source, corrections, get, readAt, described);
	}
}
