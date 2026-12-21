import { describe, expect, test } from "bun:test";
import {
	dialogBody,
	dialogCount,
	type PromptStoreState,
	promptCopy,
	promptMessages,
	recoveredPrompts,
	savedCount,
} from "./privacy";

test("the row counts saved prompts in words", () => {
	expect(savedCount(128)).toBe("128 saved prompts");
	expect(savedCount(1)).toBe("1 saved prompt");
	expect(savedCount(0)).toBe("No saved prompts");
	expect(savedCount(1200)).toBe("1,200 saved prompts");
});

test("the dialog's count sentence covers many, one, zero and unknown", () => {
	expect(dialogCount(128)).toBe("128 prompts are saved right now.");
	expect(dialogCount(1)).toBe("1 prompt is saved right now.");
	expect(dialogCount(0)).toBe(
		"No prompts are saved right now. Any prompt saved before you confirm will be deleted.",
	);
	expect(dialogCount(null)).toBeNull();
	expect(dialogBody(null, promptCopy)).toBe(
		"Turning off Save prompts deletes every saved prompt from Siluet. Copies in a backup are not affected. Jobs stops showing them, and Run again can't fill them in. New jobs won't save their prompts.",
	);
	expect(dialogBody(2, promptCopy)).toContain(
		"from Siluet. 2 prompts are saved right now. Copies in a backup",
	);
});

describe("a lost Save prompts answer, recovered from the stored state", () => {
	const row = (enabled: boolean, state: PromptStoreState, remains: boolean) => ({
		enabled,
		state,
		remains,
	});
	test("a turn-on is done once storing is on", () => {
		expect(recoveredPrompts("on", row(true, "available", false), promptMessages)).toEqual({
			done: true,
		});
		expect(recoveredPrompts("on", row(false, "deleting", false), promptMessages)).toEqual({
			done: false,
			message: promptMessages.on,
		});
	});
	test("a turn-off is done once storing is off and nothing is left deleting", () => {
		expect(recoveredPrompts("off", row(false, "available", false), promptMessages)).toEqual({
			done: true,
		});
		expect(recoveredPrompts("off", row(false, "deleting", false), promptMessages)).toEqual({
			done: false,
			message: promptMessages.off,
		});
	});
	test("a sweep is done only once no earlier period's file remains", () => {
		expect(recoveredPrompts("sweep", row(true, "available", true), promptMessages)).toEqual({
			done: false,
			message: promptMessages.remains,
		});
		expect(recoveredPrompts("sweep", row(true, "available", false), promptMessages)).toEqual({
			done: true,
		});
		expect(recoveredPrompts("sweep", row(false, "available", false), promptMessages)).toEqual({
			done: false,
			message: "Siluet could not save this setting. Try again.",
		});
	});
});
