import { type ComposerProps, type Draft, emptyDraft } from "./composer.svelte.ts";

/** Keeps the draft as a page that binds it does. */
export function boundProps(props: Omit<ComposerProps, "draft">): ComposerProps & { draft: Draft } {
	let draft = $state.raw(emptyDraft);
	return {
		...props,
		get draft() {
			return draft;
		},
		set draft(next) {
			draft = next;
		},
	};
}
