import type { GalleryItem } from "#lib/core/contract.ts";

/** Joins pages that were read at different times, newest first. A later reading wins. */
export function joinItems(...pages: GalleryItem[][]) {
	const items = new Map(pages.flat().map((item) => [item.id, item]));
	return [...items.values()].sort((a, b) => b.savedAt - a.savedAt);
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
