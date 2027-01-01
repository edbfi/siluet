import { automaticHeader, type Page } from "#lib/core/contract.ts";
import type { LibrarySearch } from "#lib/core/library.ts";

export type Position = Pick<LibrarySearch, "after" | "before" | "around">;
export type Slice<Item> = Page<Item> & { start: Position };
type Send = (path: string, init: RequestInit) => Promise<Response>;

export class PromptsChanged extends Error {}

export async function requestPage<Item>(
	query: LibrarySearch,
	signal: AbortSignal,
	automatic: boolean,
	send: Send = fetch,
): Promise<Page<Item>> {
	signal.throwIfAborted();
	const response = await send("/library", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			[automaticHeader]: String(automatic),
		},
		body: JSON.stringify(query),
		signal,
	});
	signal.throwIfAborted();
	if (response.status === 409) throw new PromptsChanged();
	if (!response.ok) throw new Error("Could not read the library.");
	const batch: Page<Item> = await response.json();
	signal.throwIfAborted();
	return batch;
}

/** When the saved requests change, even a job's message may quote one. A matched ID alone
 * would still reveal which job used a word from a deleted prompt. */
export function withoutPrompts<Item>(pages: Slice<Item>[], matched: boolean) {
	return pages.map((page) => ({
		...page,
		items: matched
			? []
			: page.items.map((item) => ({ ...item, promptLine: undefined, message: undefined })),
	}));
}

/** A sparse search can take many reads. Keep only the matches and the two outside cursors. */
export async function readSlice<Item>(
	query: LibrarySearch,
	signal: AbortSignal,
	automatic: boolean,
	progress: (checked: number, found: number) => void,
	send: Send = fetch,
): Promise<Slice<Item>> {
	const { view, filters, ...start } = query;
	const newer = !!start.before;
	const result: Slice<Item> = { start, items: [] };
	let request = query;
	for (;;) {
		const batch = await requestPage<Item>(request, signal, automatic || request !== query, send);
		if (request === query) {
			result.deletion = batch.deletion;
			result.previous = batch.previous;
			result.next = batch.next;
		} else if (batch.deletion !== result.deletion) throw new PromptsChanged();
		if (newer) {
			result.items.unshift(...batch.items);
			result.previous = batch.previous;
		} else {
			result.items.push(...batch.items);
			result.next = batch.next;
		}
		if (batch.scanned !== undefined) {
			result.scanned = (result.scanned ?? 0) + batch.scanned;
			progress(result.scanned, result.items.length);
		}
		const cursor = newer ? batch.previous : batch.next;
		// Stop at the end of a batch so that no match between cursors gets lost.
		if (!batch.moreToScan || !cursor || result.items.length >= 24) return result;
		request = { view, filters, ...(newer ? { before: cursor } : { after: cursor }) };
	}
}

/** Retain one neighbour so the boundary stays visible while crossing it in either direction. */
export function turn<Item>(pages: Slice<Item>[], page: Slice<Item>) {
	const neighbour = page.start.before ? pages.at(0) : pages.at(-1);
	if (!neighbour || (!page.start.before && !page.start.after)) return [page];
	if (neighbour.deletion !== page.deletion) throw new PromptsChanged();
	// There may be candidates beyond the last match, but no more matches.
	if (!page.items.length)
		return page.start.before
			? [{ ...neighbour, previous: undefined }, ...pages.slice(1)]
			: [...pages.slice(0, -1), { ...neighbour, next: undefined }];
	return page.start.before ? [page, neighbour] : [neighbour, page];
}

export function shownItems<Item>(pages: Slice<Item>[], id: (item: Item) => string) {
	const unique = new Map<string, Item>();
	for (const { items } of pages) for (const item of items) unique.set(id(item), item);
	return [...unique.values()];
}

/** Recheck just the matches a person can still see. A poll or Back must never start another
 * search through years of saved prompts. Keep cursors at the original batch boundaries. */
export async function refreshMatches<Item>(
	query: LibrarySearch,
	pages: Slice<Item>[],
	key: (item: Item) => string,
	signal: AbortSignal,
	send: Send = fetch,
) {
	const ids = shownItems(pages, key).map(key);
	if (!ids.length) return pages;
	const fresh = await requestPage<Item>({ ...query, ids }, signal, true, send);
	if (fresh.deletion !== pages[0]?.deletion) throw new PromptsChanged();
	const byId = new Map(fresh.items.map((item) => [key(item), item]));
	return pages.map((page) => ({
		...page,
		items: page.items.flatMap((item) => {
			const match = byId.get(key(item));
			if (!match) return [];
			byId.delete(key(item));
			return [match];
		}),
	}));
}
