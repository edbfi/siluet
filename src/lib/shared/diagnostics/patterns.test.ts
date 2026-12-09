import { describe, expect, test } from "bun:test";
import { fastestRun } from "../../../../tests/linear-time";
import { redactPrompt } from "../image-studio/review";
import { patternSpans, redactPatterns, urlSpans } from "./patterns";

const hide = (text: string) => redactPatterns(text);

describe("urlSpans", () => {
	test("returns the spans redactPrompt replaces", () => {
		const text =
			"see https://a.example.test/x?y=1, and user:pw@host.example.test/p then www.example.org.";
		const spans = urlSpans(text);
		expect(spans.map(({ start, end }) => text.slice(start, end))).toEqual([
			"https://a.example.test/x?y=1,",
			"user:pw@host.example.test/p",
			"www.example.org",
		]);
		expect(redactPrompt(text)).toBe("see [URL hidden] and [URL hidden] then [URL hidden].");
	});

	test("keeps redactPrompt's wrapper and punctuation handling", () => {
		expect(redactPrompt('("https://x.example.test/a")')).toBe('("[URL hidden]")');
		expect(redactPrompt("<https://x.example.test/a>")).toBe("<[URL hidden]>");
		expect(redactPrompt("credit: @artist_name")).toBe("credit: @artist_name");
		expect(redactPrompt("[::1]:80/x")).toBe("[URL hidden]");
		expect(redactPrompt("http://[::1]:80/x.")).toBe("[URL hidden].");
	});
});

describe("a link after an emoji variation selector", () => {
	test("is hidden, as before the combining-mark guard", () => {
		for (const link of [
			"www.example.org",
			"localhost:8080/admin",
			"10.0.0.1/admin",
			"[::1]:80/x",
			"studio:8080/private",
		])
			expect(hide(`see 😀\uFE0F${link} now`)).toBe("see 😀\uFE0F[URL hidden] now");
	});

	test("is found in linear time after a long run of marks", () => {
		for (const text of [
			`${"\uFE0F".repeat(40_000)}www.example.org`,
			`${"\uFE0F".repeat(40_000)}localhost:80/x`,
			"\uFE0Fwww.".repeat(10_000),
			"\u0301localhost/".repeat(8_000),
			`${"\uFE0F".repeat(40_000)}studio:8080/x`,
			`\uFE0F${"a".repeat(40_000)}:8080/x`,
			"\u0301a".repeat(20_000),
		])
			expect(fastestRun(() => hide(text))).toBeLessThan(50);
	});
});

describe("patternSpans", () => {
	test("hides bearers and authorization values", () => {
		expect(hide("Authorization: Bearer abc.def-ghi")).toBe("Authorization: Bearer [hidden]");
		expect(hide("authorization=Basic dXNlcjpwYXNz")).toBe("authorization=Bearer [hidden]");
		expect(hide("sent bearer sk-live-123 again")).toBe("sent Bearer [hidden] again");
		expect(hide('{"Authorization": "Basic dXNlcjpwYXNz"}')).toBe(
			'{"Authorization": "Bearer [hidden]"}',
		);
		// No header's credential survives the one before it.
		for (const text of [
			"Authorization: abc Authorization: def",
			"Authorization: abc\nAuthorization: def",
			"Authorization: Token\nAuthorization: Basic dXNlcjpwYXNzd29yZA",
			"Authorization: Basic\nAuthorization: Digest dXNlcjpwYXNz",
			"Authorization: Basic abc Authorization: Bearer def",
			'{"Authorization":"abc","Authorization":"def"}',
			'{"Authorization": "Token", "authorization": "Basic dXNlcjpwYXNz"}',
			"Authorization: Token\nProxy-Authorization: Basic dXNlcjpwYXNz",
			// A field that ends in a header name never hides the real header after it.
			"{ message: 'see Authorization:', headers: { Authorization: 'Basic dXNlcjpwYXNz' } }",
			'{"message": "Authorization:", "Authorization": "Basic dXNlcjpwYXNz"}',
		]) {
			const hidden = hide(text);
			expect({ text, hidden }).toEqual({
				text,
				hidden: expect.not.stringMatching(/abc|def|Token|Basic|Digest|dXNl/u),
			});
			expect(hidden).toContain("Bearer [hidden]");
		}
	});

	test("hides an Authorization value through the header's end", () => {
		const digest =
			'Digest username="alice", realm="x", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", uri="/a", response="6629fae49393a05397450978507c4ef1"';
		const secret = /alice|realm|dcd98b|response|6629fae|Credential|AKIA|Signature=|dXNl/u;
		for (const [text, hidden] of [
			[`Authorization: ${digest}`, "Authorization: Bearer [hidden]"],
			[
				`Authorization: ${digest}\nAuthorization: Basic dXNlcjpwYXNz`,
				"Authorization: Bearer [hidden]\nAuthorization: Bearer [hidden]",
			],
			[
				`Authorization: ${digest} Authorization: Basic dXNlcjpwYXNz`,
				"Authorization: Bearer [hidden]",
			],
			[
				'Authorization: Digest username = "alice", realm = "x", response = "6629fae49393a05397450978507c4ef1"',
				"Authorization: Bearer [hidden]",
			],
			// The name inside the quoted value is a candidate too. Unquoted, it hides the rest of
			// the line: over-redaction is the safe side.
			[
				`{"Authorization": ${JSON.stringify('Digest uri="/x?Authorization: y", response="6629fae4"')}, "Accept": "x"}`,
				'{"Authorization": "Bearer [hidden]',
			],
			[
				`{"Authorization": ${JSON.stringify(digest)}, "Accept": "text/plain"}`,
				'{"Authorization": "Bearer [hidden]", "Accept": "text/plain"}',
			],
			[
				`{'Authorization': '${digest}', 'Accept': 'x'}`,
				"{'Authorization': 'Bearer [hidden]', 'Accept': 'x'}",
			],
			[
				"Authorization: AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261209/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=fe5f80f77d5fa3beca038a248ff027",
				"Authorization: Bearer [hidden]",
			],
		] as const) {
			expect(hide(text)).toBe(hidden);
			expect(hide(text)).not.toMatch(secret);
		}
		// Unquoted, the rest of the line goes with the value: over-redaction is the safe side.
		expect(hide("Authorization: Basic dXNlcg== was sent\nnext")).toBe(
			"Authorization: Bearer [hidden]\nnext",
		);
	});

	test("a quote after an even run of backslashes closes the value", () => {
		// `secret\\` ends in one literal backslash, written escaped; its quote closes the value.
		expect(hide('{"Authorization": "secret\\\\", "Accept": "x"}')).toBe(
			'{"Authorization": "Bearer [hidden]", "Accept": "x"}',
		);
		// An odd run escapes the quote, so the value runs on to the real closing quote.
		expect(hide('{"Authorization": "a\\\\\\"b", "Accept": "x"}')).toBe(
			'{"Authorization": "Bearer [hidden]", "Accept": "x"}',
		);
		expect(fastestRun(() => hide(`"Authorization": "${"\\".repeat(60_000)}"`))).toBeLessThan(50);
	});

	test("hides a credential in a serialized header pair that starts with an auth scheme", () => {
		for (const scheme of [
			"Basic dXNlcjpwYXNz",
			"bearer abc",
			"DIGEST username=x",
			"Token abc123",
			"AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/x",
			"Negotiate YIIBhgYGKwYB",
		]) {
			expect(hide(`["authorization","${scheme}"]`)).toBe('["authorization","Bearer [hidden]"]');
			expect(hide(`'Authorization' , '${scheme}', 'Host'`)).toBe(
				"'Authorization' , 'Bearer [hidden]', 'Host'",
			);
		}
		for (const text of [
			'["Authorization", "Content-Type"]',
			'["authorization","Basically fine"]',
			'["authorization", "x-token"]',
		])
			expect(hide(text)).toBe(text);
		expect(fastestRun(() => hide('"authorization","Basic '.repeat(5_000)))).toBeLessThan(50);
		expect(fastestRun(() => hide(`"authorization",${" ".repeat(60_000)}x`))).toBeLessThan(50);
	});

	test("keeps many registered endpoints beside many spans in linear time", () => {
		const endpoint = "https://toapis.com/v1/uploads/images";
		const keep = (url: string) => url === endpoint;
		const text = `${endpoint} a@b.example.test `.repeat(12_000);
		let hidden = "";
		expect(
			fastestRun(() => {
				hidden = redactPatterns(text, { keep });
			}),
		).toBeLessThan(120);
		expect(hidden).toBe(`${endpoint} [email hidden] `.repeat(12_000));
	});

	test("hides URLs except a registered endpoint", () => {
		const keep = (url: string) => url === "https://toapis.com/v1/uploads/images";
		expect(redactPatterns("POST https://toapis.com/v1/uploads/images failed", { keep })).toBe(
			"POST https://toapis.com/v1/uploads/images failed",
		);
		expect(redactPatterns("see https://toapis.com/v1/uploads/abc", { keep })).toBe(
			"see [URL hidden]",
		);
		expect(redactPatterns("see https://toapis.com/v1/uploads/images?sig=1", { keep })).toBe(
			"see [URL hidden]",
		);
	});

	test("hides absolute paths", () => {
		expect(hide("at /home/creator/art.png now")).toBe("at [path hidden] now");
		expect(hide("at ~/art.png")).toBe("at [path hidden]");
		expect(hide("open file:secret.png")).toBe("open [path hidden]");
		expect(hide("open:/home/creator/secret.png")).toBe("open:[path hidden]");
		expect(hide("dir:~/secret.png")).toBe("dir:[path hidden]");
		expect(hide("route /tmp only")).toBe("route /tmp only");
		expect(hide("image/png stays")).toBe("image/png stays");
	});

	test("hides a quoted absolute path through its closing quote", () => {
		expect(hide('open "/tmp/owner project/a.png" failed')).toBe('open "[path hidden]" failed');
		expect(hide("open '/tmp/owner project/a.png' failed")).toBe("open '[path hidden]' failed");
		expect(hide('open "~/My Pictures/a.png" failed')).toBe('open "[path hidden]" failed');
		expect(hide("open '~/My Pictures/a.png'.")).toBe("open '[path hidden]'.");
		expect(hide('{"path":"/Users/Ana Lima/Desktop/a b.png","ok":true}')).toBe(
			'{"path":"[path hidden]","ok":true}',
		);
		// An apostrophe inside a single-quoted path does not end it.
		expect(hide("open '/Users/O'Brien files/a.png' now")).toBe("open '[path hidden]' now");
		// A path's first segment can hold a space too.
		expect(hide('open "/My Documents/a.png"')).toBe('open "[path hidden]"');
	});

	test("hides a quoted file URL through its closing quote", () => {
		expect(hide('open "file:///tmp/owner project/a.png" failed')).toBe(
			'open "[path hidden]" failed',
		);
		expect(hide("open 'file://localhost/tmp/owner project/a.png' failed")).toBe(
			"open '[path hidden]' failed",
		);
		expect(hide('open "FILE:///My Pictures/a.png".')).toBe('open "[path hidden]".');
	});

	test("hides a long quoted path, and an unclosed one through the line", () => {
		const long = `/tmp/owner project/${"x".repeat(2_000)}SUFFIX`;
		expect(hide(`open "${long}" failed`)).toBe('open "[path hidden]" failed');
		expect(hide(`open '/tmp/owner${"x".repeat(2_000)} project/SUFFIX' failed`)).toBe(
			"open '[path hidden]' failed",
		);
		expect(hide(`open "${long}`)).toBe('open "[path hidden]');
		expect(hide('open "/tmp/owner project/a SUFFIX\nnext line')).toBe(
			'open "[path hidden]\nnext line',
		);
	});

	test("scans adversarial quoting in linear time", () => {
		for (const text of [
			`"/a/${"x".repeat(40_000)}`,
			`"/a ${"x ".repeat(20_000)}`,
			'"/a/"x'.repeat(8_000),
			"'/a/b'c".repeat(6_000),
			`"/${"a/".repeat(20_000)}`,
			'"/x"'.repeat(10_000),
			`"file:${" x".repeat(20_000)}`,
		]) {
			expect(fastestRun(() => hide(text))).toBeLessThan(50);
		}
	});

	test("scans combining marks and long whitespace runs in linear time", () => {
		for (const text of [
			"́".repeat(40_000),
			`a${"́".repeat(40_000)}.example.test/x`,
			" ".repeat(60_000),
			`authorization${" ".repeat(60_000)}: x`,
			"authorization=".repeat(10_000),
			"Authorization: Token ".repeat(5_000),
			`Authorization: Digest a="${"x".repeat(60_000)}`,
			`"Authorization": "Digest a=\\"${"\\x".repeat(30_000)}`,
			'Authorization: Digest a="b", '.repeat(4_000),
		]) {
			expect(fastestRun(() => hide(text))).toBeLessThan(50);
		}
		// The whitespace bound around `:` or `=` still covers ordinary header spellings.
		expect(hide('{"Authorization": "Basic abc123"}')).toBe('{"Authorization": "Bearer [hidden]"}');
		expect(hide("authorization = Bearer tok123")).toBe("authorization = Bearer [hidden]");
		// However far the value is padded, it is still hidden.
		const padded = `authorization:${" ".repeat(20)}Basic abc123`;
		expect(hide(padded)).toBe(`authorization:${" ".repeat(20)}Bearer [hidden]`);
		expect(
			fastestRun(() =>
				hide(`authorization${" ".repeat(60_000)}:${" ".repeat(60_000)}Basic abc123`),
			),
		).toBeLessThan(50);
	});

	test("hides a quoted path's punctuation up to its quote, and a long run in linear time", () => {
		expect(hide("open '/tmp/a b/c.png...' now")).toBe("open '[path hidden]' now");
		expect(hide('open "/tmp/a b/c.png.')).toBe('open "[path hidden]');
		expect(hide("at /tmp/a/c.png...")).toBe("at [path hidden]...");
		for (const size of [32_000, 64_000]) {
			const run = ".,;:!?".repeat(size / 6);
			for (const text of [
				`open "/a/b ${run}x" failed`,
				`open '/a/b ${run}x`,
				`at /a/b${run}x now`,
			]) {
				expect(fastestRun(() => hide(text))).toBeLessThan(50);
			}
		}
	});

	test("leaves ordinary quoted prose alone", () => {
		for (const text of [
			"he said \"hello world\" and 'fine then'",
			'use "and/or" here, not "either / or"',
			"it's /tmp only, isn't it",
			'"/ leading slash" stays',
			'"/tmp" alone stays',
			"it's a 'quoted' word and the /tmp dir",
			'an unclosed "/tmp quote stays',
			'a 5" / 3" ratio and "file" names',
		])
			expect(hide(text)).toBe(text);
	});

	test("hides tokens but keeps codes, model IDs and UUIDs", () => {
		expect(hide("key sk-abcdef1234567890")).toBe("key [token hidden]");
		expect(hide("sig AbC123dEf456GhI789jKl0mN")).toBe("sig [token hidden]");
		expect(hide("x_ab12cd34ef56gh78ij90kl")).toBe("[token hidden]");
		for (const kept of [
			"provider_capability_not_supported",
			"content_policy_violation",
			"first-and-last-frame-to-video",
			"doubao-seedream-5-5",
			"0b8e7d0c-3a5f-4e7b-9c1d-2f3a4b5c6d7e",
		])
			expect(hide(kept)).toBe(kept);
	});

	test("hides emails and phone numbers", () => {
		expect(hide("mail nora.vale+x@example.test now")).toBe("mail [email hidden] now");
		expect(hide("call +1 (555) 010-9999.")).toBe("call [number hidden].");
		expect(hide("took 56.0 s, 18,204,331 bytes, HTTP 504")).toBe(
			"took 56.0 s, 18,204,331 bytes, HTTP 504",
		);
	});

	test("spans carry labels and never overlap", () => {
		const spans = patternSpans("x https://u:p@h.example.test/a?b=c y");
		expect(spans).toEqual([{ start: 2, end: 34, label: "[URL hidden]" }]);
	});

	test("is idempotent", () => {
		const once = hide(
			"Bearer abc https://a.example.test/x /home/a/b sk-abcdefghij123456 me@example.test +1 555 010 9999",
		);
		expect(hide(once)).toBe(once);
	});
});
