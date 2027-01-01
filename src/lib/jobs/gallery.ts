import type { GalleryItem } from "#lib/core/contract.ts";
import { maxDownloadFiles } from "#lib/core/media.ts";

/** Keep just the selected files when their page leaves the grid. A selection needs no prompt. */
export function selection(ids: string[], chosen: GalleryItem[], shown: GalleryItem[]) {
	const files = new Map([...chosen, ...shown].map((item) => [item.id, item]));
	const result: GalleryItem[] = [];
	for (const id of new Set(ids)) {
		const item = files.get(id);
		if (!item) continue;
		const { promptLine: _, ...file } = item;
		result.push(file);
		if (result.length === maxDownloadFiles) break;
	}
	return result;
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
