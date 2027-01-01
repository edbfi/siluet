import { onDestroy, onMount, tick } from "svelte";
import { activityPoller } from "#lib/activity/poller.ts";
import type { Page } from "#lib/core/contract.ts";
import type { LibraryFilters, LibrarySearch } from "#lib/core/library.ts";
import { sessionClient } from "#lib/session/session-client.ts";
import { onNavigate, snapshot } from "$app/navigation";
import {
	type Position,
	PromptsChanged,
	readSlice,
	refreshMatches,
	type Slice,
	shownItems,
	turn,
	withoutPrompts,
} from "./library.ts";

type View = LibrarySearch["view"];
type Place<Item> = {
	pages: Slice<Item>[];
	filters: LibraryFilters;
	expanded: boolean;
};

function target(view: View, key: string) {
	return view === "gallery"
		? document.getElementById(`file-${key}`)
		: document.querySelector<HTMLElement>(`a[href="/jobs/${CSS.escape(encodeURIComponent(key))}"]`);
}

/** Keep the first visible result in place when a row above it appears or disappears. */
function anchor() {
	if (!scrollY) return;
	const nodes = document.querySelectorAll<HTMLElement>("[data-library-item]");
	for (const node of nodes) {
		const top = node.getBoundingClientRect().top;
		if (top >= innerHeight) return;
		if (top >= 0)
			return () => {
				if (node.isConnected) scrollBy(0, node.getBoundingClientRect().top - top);
			};
	}
}

/** The most recent visit to each list lives only in this tab's memory. SvelteKit persists the
 * snapshot in session storage, so give it only a random handle. */
export function libraryView<Item, Extra = undefined>(view: View, key: (item: Item) => string) {
	let saved:
		| {
				id: string;
				place: Place<Item>;
				extra?: Extra;
				y: number;
				link?: string;
		  }
		| undefined;
	let forget: (() => void) | undefined;

	return function open(
		initial: Page<Item>,
		extra?: {
			capture: () => Extra;
			restore: (state: Extra) => void;
			clear: () => void;
			filesChanged: () => void;
			openFile: () => string | undefined;
		},
	) {
		let pages = $state.raw<Slice<Item>[]>([{ ...initial, start: {} }]);
		let filters = $state.raw<LibraryFilters>({});
		let draft = $state<LibraryFilters>({});
		let expanded = $state(false);
		let progress = $state("");
		let failure = $state("");
		let notice = $state("");
		let stale = $state(false);
		let busy = $state(false);
		let bottom = $state(false);
		let current: AbortController | undefined;
		let pending = false;
		let locked = false;
		let closed = false;
		const items = $derived(shownItems(pages, key));
		const id = crypto.randomUUID();

		function cancel() {
			current?.abort();
			current = undefined;
			busy = false;
			bottom = false;
			progress = "";
		}

		function clear() {
			cancel();
			pages = [];
			filters = {};
			draft = {};
			failure = notice = "";
			extra?.clear();
			saved = undefined;
		}

		function discardPrompts() {
			const searched = draft.prompt || filters.prompt;
			cancel();
			// A turn with the old cursors would interrupt the refresh and fail again.
			stale = true;
			pages = withoutPrompts(pages, !!filters.prompt);
			const { prompt: _, ...metadata } = filters;
			filters = metadata;
			draft.prompt = "";
			if (searched) notice = "Saved prompts changed. Search again.";
		}

		function publish(result: Slice<Item>[]) {
			pages = result;
			failure = "";
			stale = false;
		}

		async function read(
			mode: "search" | "turn" | "refresh" | "around",
			start: Position = {},
			query = filters,
			focus = true,
		) {
			if (closed || locked) return;
			const automatic = mode === "refresh" || !focus;
			if (mode === "refresh" && current) {
				pending = true;
				return;
			}
			cancel();
			const controller = new AbortController();
			current = controller;
			const { signal } = controller;
			busy = !automatic || (mode === "turn" && !!query.prompt);
			bottom = mode === "turn" && !!start.after && focus;
			if (!automatic) failure = notice = "";
			const load = (position: Position) =>
				readSlice<Item>(
					{ view, filters: query, ...position },
					signal,
					automatic,
					(checked, found) => {
						progress = `Checked ${checked.toLocaleString()} saved ${checked === 1 ? "prompt" : "prompts"}. Found ${found}.`;
					},
				);
			try {
				if (mode === "refresh" && query.prompt) {
					const fresh = await refreshMatches({ view, filters: query }, pages, key, signal);
					signal.throwIfAborted();
					const restore = anchor();
					publish(fresh);
					await tick();
					if (!signal.aborted) restore?.();
					return;
				}
				let page = await load(mode === "refresh" ? (pages[0]?.start ?? {}) : start);
				signal.throwIfAborted();
				if (
					mode === "refresh" &&
					!page.items.length &&
					(page.start.around || page.start.before || page.start.after)
				) {
					// Cleanup may have removed the linked file or everything past this cursor.
					const nearby = items.find((item) => key(item) !== page.start.around);
					page = await load(nearby ? { around: key(nearby) } : {});
					if (!page.items.length && nearby) page = await load({});
					signal.throwIfAborted();
				}
				let result = mode === "turn" ? turn(pages, page) : [page];
				// Re-read adjoining pages from one boundary, even if a new result changed the seam.
				if (mode === "refresh" && pages.length > 1 && page.next) {
					const older = await load({ after: page.next });
					signal.throwIfAborted();
					result = turn(result, older);
				}
				const active = mode === "refresh" && extra?.openFile();
				if (active && !result.some((slice) => slice.items.some((item) => key(item) === active))) {
					// New arrivals can push an open file off the end of the last retained page.
					const around = await load({ around: active });
					signal.throwIfAborted();
					if (around.items.length) result = [around];
					else notice = "This file is no longer in Gallery.";
				}
				if (mode === "around" && !page.items.some((item) => key(item) === start.around)) {
					notice = "This file is no longer in Gallery.";
					return;
				}
				const restore = mode === "refresh" || !focus ? anchor() : undefined;
				publish(result);
				filters = query;
				bottom = false;
				await tick();
				if (signal.aborted) return;
				restore?.();
				if (mode === "turn" && focus) {
					const item = page.items.at(start.before ? -1 : 0);
					if (item) {
						const node = target(view, key(item));
						node?.focus({ preventScroll: true });
						node?.scrollIntoView({ block: "center" });
					} else progress = "No more matches.";
				}
				return page;
			} catch (error) {
				if (signal.aborted) return;
				if (error instanceof PromptsChanged) {
					discardPrompts();
					if (mode !== "refresh") void read("refresh");
				} else {
					progress = "";
					failure =
						mode === "around"
							? "The file could not be loaded. Try again."
							: "The list could not be updated. Try again.";
				}
			} finally {
				if (current === controller) {
					current = undefined;
					busy = false;
					if (pending) {
						pending = false;
						void read("refresh");
					}
				}
			}
		}

		const refresh = () => read("refresh");
		onMount(() => {
			let files: string | undefined;
			let deletion = initial.deletion;
			const stop = sessionClient().subscribe((state) => {
				if (state.lock) {
					locked = true;
					clear();
				} else if (locked) {
					locked = false;
					void refresh();
				}
			});
			const unwatch = activityPoller().subscribe((activity) => {
				const removed = deletion !== undefined && deletion !== activity.deletion;
				const changed = view === "gallery" && files !== undefined && files !== activity.files;
				if (removed) discardPrompts();
				if (changed) extra?.filesChanged();
				if (removed || changed) void refresh();
				files = activity.files;
				deletion = activity.deletion;
			});
			return () => {
				stop();
				unwatch();
			};
		});
		onDestroy(() => {
			closed = true;
			cancel();
		});
		onNavigate(({ shallow, from, to }) => {
			if (locked || shallow || from?.route.id === to?.route.id) return;
			saved = {
				id,
				place: { pages, filters, expanded },
				extra: extra?.capture(),
				y: scrollY,
				link: document.activeElement?.closest("a")?.getAttribute("href") ?? undefined,
			};
			forget?.();
			const client = sessionClient();
			const generation = client.remountKey;
			forget = client.subscribe((state) => {
				if (state.lock || generation !== state.remountKey) {
					saved = undefined;
					forget?.();
				}
			});
		});
		snapshot({
			id: view,
			capture: () => id,
			restore: (visit) => {
				if (!saved || saved.id !== visit || visit === id) return;
				const { place, y, link, extra: state } = saved;
				saved = undefined;
				forget?.();
				cancel();
				pages = place.pages;
				filters = place.filters;
				draft = { ...filters };
				expanded = place.expanded;
				if (state !== undefined) extra?.restore(state);
				if (place.pages[0]?.deletion !== initial.deletion) discardPrompts();
				void tick().then(() => {
					if (closed || locked) return;
					scrollTo(0, y);
					if (link)
						document
							.querySelector<HTMLElement>(`a[href="${CSS.escape(link)}"]`)
							?.focus({ preventScroll: true });
					void refresh();
				});
			},
		});

		return {
			view,
			get items() {
				return items;
			},
			get next() {
				return pages.at(-1)?.next;
			},
			get previous() {
				return pages[0]?.previous;
			},
			get draft() {
				return draft;
			},
			get expanded() {
				return expanded;
			},
			get count() {
				return Object.keys(filters).length;
			},
			get progress() {
				return progress;
			},
			get problem() {
				return failure || notice;
			},
			get canPage() {
				return !busy && !failure && !stale;
			},
			get busy() {
				return busy;
			},
			get bottom() {
				return bottom;
			},
			toggle() {
				expanded = !expanded;
			},
			cancel,
			refresh,
			search(reset = false) {
				if (reset) draft = {};
				const entries = Object.entries(draft).map(([name, value]) => [name, value?.trim()]);
				const clean = Object.fromEntries(entries.filter(([, value]) => value));
				return read("search", {}, clean);
			},
			move(start: Position, focus = true) {
				return read("turn", start, filters, focus);
			},
			find(around: string) {
				return read("around", { around }, {});
			},
			remove(id: string) {
				cancel();
				pages = pages.map((page) => ({
					...page,
					items: page.items.filter((item) => key(item) !== id),
				}));
			},
		};
	};
}

export type Library<Item> = ReturnType<ReturnType<typeof libraryView<Item>>>;
