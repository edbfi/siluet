import { expect, test } from "bun:test";
import { dialogBody, dialogCount, savedCount } from "./privacy";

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
	expect(dialogBody(null)).toBe(
		"Turning off Save prompts deletes every saved prompt from Siluet. Copies in a backup are not affected. Jobs stops showing them, and Run again can't fill them in. New jobs won't save their prompts.",
	);
	expect(dialogBody(2)).toContain("from Siluet. 2 prompts are saved right now. Copies in a backup");
});
