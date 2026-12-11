// Jobs data echoes this tab-local generation. Authentication retries keep the original value.
export const promptReadHeader = "x-siluet-prompt-read";
export let promptReadGeneration = 0;

export function advancePromptRead() {
	return ++promptReadGeneration;
}
