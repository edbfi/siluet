import { readonly, writable } from "svelte/store";

export const preparing = "Preparing files · will queue when ready";
type Intent = { name: string; status: typeof preparing; cancel: () => void };
const current = writable<Intent | null>(null);
export const queueIntent = readonly(current);

/** Only the visible composer's status crosses into Activity. No tokens or draft data. */
export function showQueueIntent(name: string, cancel: () => void) {
	const intent = { name, status: preparing, cancel } as const;
	current.set(intent);
	return () => current.update((value) => (value === intent ? null : value));
}
