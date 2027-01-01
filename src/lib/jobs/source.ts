import type { Draft } from "#lib/composer/composer.svelte.ts";
import { attachmentIds } from "#lib/core/form/request.ts";
import type { MediaItem } from "#lib/core/media.ts";

export type Source = { item: MediaItem; waiting: boolean };

/** A saved file can be brought back to a draft that already holds it. */
export function draftSource({ attachments, values }: Draft, arrived?: string): Source | undefined {
	const file =
		attachments.find(({ id }) => id === arrived) ?? attachments.findLast(({ saved }) => saved);
	if (!file?.saved) return;
	const { id, type } = file.saved;
	return { item: { id, type, name: file.name }, waiting: !attachmentIds(values).includes(file.id) };
}
