// The Save prompts row's words (SPEC-stored-prompts "Save prompts in Privacy"), shared by the
// Privacy page and its server actions.

/** `deleting`: storing is off and a deletion is unfinished. `unavailable`: the store is damaged. */
export type PromptStoreState = "available" | "unavailable" | "deleting";
/** The row's data: the setting, the count (null when unknown) and the store's state. */
export type PromptsView = {
	enabled: boolean;
	revision: number;
	count: number | null;
	state: PromptStoreState;
	/** An earlier period's file is still on disk. */
	remains: boolean;
};

export const promptMessages = {
	failed: "Siluet could not save this setting. Try again.",
	unconfirmed: "Siluet could not confirm whether this setting was saved. Reload Settings to check.",
	stale: "Changed in another tab",
	off: "Storing is off, but Siluet couldn't delete the saved prompts. Try again.",
	on: "Siluet couldn't delete the saved prompts, so Save prompts stays off. Try again.",
	remains: "Siluet couldn't delete the remaining prompt files. Try again.",
} as const;

export const promptCopy = {
	effect:
		"Keep each job's prompt and options on this computer, so Jobs can show them and run a failed job again. Saved prompts never go into diagnostics or support reports.",
	unavailable:
		"Saved prompts are unavailable. Turning Save prompts off deletes them, and you can then turn it on again.",
	deleting:
		"Storing is off, but saved prompts are still on this computer. If another link to a prompt file exists, for example in a backup made with hard links, remove it, then use Delete now.",
	remains: "Some deleted prompt files remain.",
	warning: "Turning off Save prompts deletes every saved prompt from Siluet.",
	consequences:
		"Copies in a backup are not affected. Jobs stops showing them, and Run again can't fill them in. New jobs won't save their prompts.",
	title: "Are you sure?",
	confirm: "Turn off and delete",
	pending: "Deleting…",
} as const;

const number = (count: number) => count.toLocaleString("en-US");

/** The row's count: "128 saved prompts", "1 saved prompt" or "No saved prompts". */
export function savedCount(count: number) {
	if (count === 0) return "No saved prompts";
	return count === 1 ? "1 saved prompt" : `${number(count)} saved prompts`;
}

/** The dialog's {count} sentence, or null when the count is unknown and is left out. */
export function dialogCount(count: number | null) {
	if (count === null) return null;
	if (count === 0)
		return "No prompts are saved right now. Any prompt saved before you confirm will be deleted.";
	return count === 1
		? "1 prompt is saved right now."
		: `${number(count)} prompts are saved right now.`;
}

/** The dialog's body, with its {count} sentence where known. */
export function dialogBody(count: number | null, copy: typeof promptCopy) {
	return [copy.warning, dialogCount(count), copy.consequences]
		.filter((sentence) => sentence !== null)
		.join(" ");
}

/** What a Save prompts action asked: turn storing on, turn it off, or Delete now while it is on. */
export type PromptIntent = "on" | "off" | "sweep";

/**
 * Whether an action whose answer was lost finished, from the stored row read afterwards. A
 * turn-on is done once storing is on; a turn-off once it is off and nothing is left deleting; a
 * Delete now while on once no earlier period's file remains.
 */
export function recoveredPrompts(
	intent: PromptIntent,
	current: Pick<PromptsView, "enabled" | "state" | "remains">,
	messages: typeof promptMessages,
): { done: true } | { done: false; message: string } {
	const deleting = current.state === "deleting";
	const done = {
		on: current.enabled,
		off: !current.enabled && !deleting,
		sweep: current.enabled && !current.remains,
	}[intent];
	if (done) return { done: true };
	if (intent === "sweep" && current.enabled) return { done: false, message: messages.remains };
	if (intent !== "sweep" && deleting) return { done: false, message: messages[intent] };
	return { done: false, message: messages.failed };
}
