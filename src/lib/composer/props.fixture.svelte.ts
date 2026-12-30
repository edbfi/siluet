import { type Draft, emptyDraft } from "./composer.svelte.ts";

/** Keeps the draft as a page that binds it does. */
export function boundDraft(): { draft: Draft } {
	let draft = $state.raw(emptyDraft);
	return {
		get draft() {
			return draft;
		},
		set draft(next) {
			draft = next;
		},
	};
}
