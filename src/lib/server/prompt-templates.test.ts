import { expect, test } from "bun:test";
import { type EnhanceInput, isEnhanceInput, promptLimit } from "../core/enhancer";
import { messagesFor, parseAnswer } from "./prompt-templates";

const request: EnhanceInput = {
	requestId: crypto.randomUUID(),
	revision: 3,
	output: "video",
	action: "format",
	prompt: 'Keep the title "Havn" and move slowly.',
	instructions: "",
	images: 1,
	videos: 0,
	audio: 0,
};

test("the studio supplies the template and only sends text and counts", () => {
	expect(isEnhanceInput(request)).toBe(true);
	const [system, user] = messagesFor({ ...request, privateLink: "ignored" } as EnhanceInput);
	expect(system.content).toContain("[Plot Outline]");
	const [refine] = messagesFor({
		...request,
		action: "refine",
		instructions: "Hold the last shot.",
	});
	for (const message of [system, refine]) {
		expect(message.content).toContain("State each detail once");
		expect(message.content).toContain("[Camera and Core Constraints]");
	}
	expect(system.content).not.toContain(request.prompt);
	expect(JSON.parse(user.content)).toEqual({
		prompt: request.prompt,
		instructions: "",
		references: { images: 1, videos: 0, audio: 0 },
	});
	const image = messagesFor({ ...request, output: "image" });
	expect(image[0].content).toContain("Image 1");
	expect(image[0].content).not.toContain("[Plot Outline]");
	for (const change of [
		{ action: "send" },
		{ output: "audio" },
		{ images: -1 },
		{ prompt: " " },
		{ prompt: "x".repeat(promptLimit + 1) },
		{ requestId: "" },
		{ action: "refine" },
		{ action: "suggest", instructions: "edit" },
	])
		expect(isEnhanceInput({ ...request, ...change })).toBe(false);
});

test("suggestions require a critique and three complete edits", () => {
	const suggestion = { ...request, action: "suggest" as const };
	const reply = {
		critique: "Try a slower ending.",
		ideas: ["Turn up the light.", "Shift to dusk.", "Hold the final shot."],
	};
	expect(parseAnswer(suggestion, JSON.stringify(reply))).toEqual(reply);
	for (const body of [
		"no suggestions",
		JSON.stringify({ ...reply, ideas: [null] }),
		JSON.stringify({ ...reply, critique: " " }),
	])
		expect(parseAnswer(suggestion, body)).toHaveProperty("error");
	expect(parseAnswer(request, "\x60\x60\x60markdown\nA harbor.\n\x60\x60\x60")).toEqual({
		prompt: "A harbor.",
	});
});
