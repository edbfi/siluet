import { expect, test } from "bun:test";
import type { JsonObject } from "./json";
import { promptLine } from "./prompt-line";

test("a prompt is known by its first line that is not empty", () => {
	expect(promptLine({ prompt: " \n\r\n  A harbor at dawn \r\nwith gulls" })).toBe(
		"A harbor at dawn",
	);
	const without: JsonObject[] = [
		{},
		{ prompt: "" },
		{ prompt: " \n\t" },
		{ prompt: ["A"] },
		{ text: "A" },
	];
	for (const input of without) expect(promptLine(input)).toBeUndefined();
});

test("a long line is shortened between characters", () => {
	for (const whole of ["a".repeat(200), "🌊".repeat(200)])
		expect(promptLine({ prompt: whole })).toBe(whole);
	expect(promptLine({ prompt: "🌊".repeat(30_000) })).toBe(`${"🌊".repeat(200)}…`);
});
