import type { GalleryItem, GalleryPage } from "#lib/core/contract.ts";

const withoutPrompt = ({ promptLine: _, ...item }: GalleryItem): GalleryItem => item;

/**
 * Joins pages that were read at different times, newest first. A later reading wins. Saved prompts
 * may have been deleted between two readings, so only those read since the last deletion are kept.
 */
export function joinPages(deletion: string, ...pages: GalleryPage[]): GalleryPage {
	const read = pages.flatMap((page) =>
		page.deletion === deletion ? page.items : page.items.map(withoutPrompt),
	);
	const items = new Map(read.map((item) => [item.id, item]));
	return { items: [...items.values()].sort((a, b) => b.savedAt - a.savedAt), deletion };
}

/** The items of each day, for items that are already in order. */
export function byDay(items: GalleryItem[], now: number) {
	const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);
	const today = dayOf(now);
	const yesterday = dayOf(today - 1);
	const format = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });
	const days: { day: number; label: string; items: GalleryItem[] }[] = [];
	for (const item of items) {
		const day = dayOf(item.savedAt);
		const last = days.at(-1);
		if (last?.day === day) last.items.push(item);
		else {
			const label = day === today ? "Today" : day === yesterday ? "Yesterday" : format.format(day);
			days.push({ day, label, items: [item] });
		}
	}
	return days;
}
