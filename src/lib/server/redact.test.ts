import { expect, test } from "bun:test";
import { redact } from "./redact";

test.each([
	["see https://files.example.com/a.png?sig=1 now", "see [link] now"],
	["Authorization: Bearer abc.def-123", "Authorization: [secret]"],
	['{"api_key":"abc123"}', '{"api_key":"[secret]"}'],
	["token=abc&next", "token=[secret]&next"],
	["key sk-live-4f9a8b7c6d5e4f3a2b1c is wrong", "key [secret] is wrong"],
	["id 3f2b8c1e-9d4a-4b6f-8e21-7a5c3d9f0b12", "id [secret]"],
	[
		"Model maker-dance-1-5-pro-251215 is not on the Basic plan.",
		"Model maker-dance-1-5-pro-251215 is not on the Basic plan.",
	],
	["bAsIc dXNlcjpwYXNz", "bAsIc [secret]"],
	['Sent {\\"Authorization\\": \\"Bearer abc\\"}', 'Sent {\\"Authorization: [secret]'],
	["authorization: ApiKey abc", "authorization: [secret]"],
	['Authorization: Digest username="a", response="b"', "Authorization: [secret]"],
	['sent Bearer "abc"', 'sent Bearer [secret]"'],
	["sent BeArEr abc", "sent BeArEr [secret]"],
	["wrote /home/ada/.cache/file.png", "wrote [path]"],
	["mail ada@example.com or 10.0.0.12", "mail [email] or [address]"],
	["image data:image/png;base64,AAAA was bad", "image [data] was bad"],
	["prompt must be under 500 characters", "prompt must be under 500 characters"],
	["aspect_ratio 16:9 and/or size", "aspect_ratio 16:9 and/or size"],
	["one\n\u0000two", "one two"],
])("%j becomes %j", (text, clean) => {
	expect(redact(text)).toBe(clean);
});

test("known private values are removed wherever they appear, the longest first", () => {
	expect(
		redact("Rejected: a red fox. Try a red fox at dawn.", ["a red fox", "a red fox at dawn"]),
	).toBe("Rejected: [withheld]. Try [withheld].");
	expect(redact("an ox", ["an"])).toBe("an ox");
});

test("long text is cut", () => {
	expect(redact("word ".repeat(500))).toHaveLength(500);
});
