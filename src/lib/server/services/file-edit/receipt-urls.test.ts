import { describe, expect, test } from "bun:test";
import { redactEvent } from "../diagnostics/redaction";
import { linkCandidates, receiptUrls } from "./receipt-urls";
import { receipt, start, uploadRun } from "./upload-retries.fixture";

// SPEC-upload-activity §6: an unusable receipt's links and their query values never reach a
// stored event, however the provider's text spells or surrounds them.

/** The stored `upload.failed` of an unusable receipt whose message is `msg`. */
async function storedFailure(msg: string, extra: Record<string, unknown> = {}) {
	const reply = receipt("poyo", 1, { mime_type: "image/jpeg", ...extra });
	const run = await uploadRun("poyo", [{ ...reply, body: { ...reply.body, msg } }]);
	const failed = run.events.at(-1);
	expect(failed?.type).toBe("upload.failed");
	if (!failed) throw new Error("No event");
	const result = redactEvent(failed, { runtime: "runtime-fixture", now: start });
	expect(result.rejected).toBe(0);
	return JSON.stringify(result.event);
}

describe("a receipt's links and their echoed query values are hidden", () => {
	const cases: { name: string; msg: string; hidden: string[]; extra?: Record<string, unknown> }[] =
		[
			{
				name: "a signed URL in a JSON field",
				msg: "Stored, sig json-field-secret-01",
				extra: { link: "https://cdn.example.net/a.png?sig=json-field-secret-01" },
				hidden: ["json-field-secret-01", "cdn.example.net"],
			},
			{
				name: "a signed URL in prose",
				msg: "Stored at https://cdn.example.net/a.png?sig=prose-secret-01 today; sig prose-secret-01",
				hidden: ["prose-secret-01", "cdn.example.net"],
			},
			{
				name: "a signed URL in parentheses",
				msg: "Stored (https://cdn.example.net/a.png?sig=paren-secret-02), sig paren-secret-02",
				hidden: ["paren-secret-02", "cdn.example.net"],
			},
			{
				name: "a signed URL in markup",
				msg: "Stored <a href=https://x.example.com/a?t=markup-secret-04>link</a>, t markup-secret-04",
				hidden: ["markup-secret-04", "x.example.com"],
			},
			{
				name: "adjacent angle-bracketed links",
				msg: "Stored <https://a.example/x?sig=adjacent-one-01><https://b.example/y?sig=adjacent-two-02>, sig adjacent-two-02 and adjacent-one-01",
				hidden: ["adjacent-one-01", "adjacent-two-02", "a.example", "b.example"],
			},
			{
				name: "a URL with another URL in its query",
				msg: "Stored https://cdn.example.net/a?redirect=https://other.example/b&sig=nested-secret-05 then sig nested-secret-05",
				hidden: ["nested-secret-05", "cdn.example.net", "other.example"],
			},
			{
				name: "a scheme-relative link",
				msg: "Stored at //cdn.example/x?sig=relative-secret-06, sig relative-secret-06",
				hidden: ["relative-secret-06"],
			},
			{
				name: "a bare-host link",
				msg: "Stored at cdn.example.net/x?sig=bare-host-secret-07 and sig bare-host-secret-07",
				hidden: ["bare-host-secret-07", "cdn.example.net"],
			},
			{
				name: "a query value that ends in a full stop",
				// Trimmed, the value would be too short to register at all.
				msg: "Stored at https://cdn.example.net/x?sig=d0t....... Value: d0t....... alone",
				hidden: ["d0t."],
			},
			{
				name: "a query value that ends in an exclamation mark",
				msg: "Stored at https://cdn.example.net/x?sig=b4ng!!!!!! Value b4ng!!!!!! alone",
				hidden: ["b4ng!"],
			},
			{
				name: "a curly-quoted link",
				msg: "Stored “https://cdn.example.net/x?sig=curly-secret-10”, sig curly-secret-10",
				hidden: ["curly-secret-10", "cdn.example.net"],
			},
			{
				name: "a percent-encoded echo",
				msg: "Stored https://cdn.example.net/x?sig=percent/secret-11 then sig percent%2Fsecret-11",
				hidden: ["secret-11", "cdn.example.net"],
			},
			{
				name: "a JSON-escaped echo",
				msg: 'Stored https://cdn.example.net/x?sig=escaped"secret-12 then {\\"sig\\":\\"escaped\\\\\\"secret-12\\"}',
				hidden: ["secret-12", "cdn.example.net"],
			},
			{
				name: "an isolated surrogate in a link",
				msg: "Stored https://cdn.example.net/x?sig=lone-\uD800-surrogate-13 then lone-\uD800-surrogate-13",
				hidden: ["surrogate-13", "cdn.example.net"],
			},
		];
	for (const { name, msg, hidden, extra } of cases)
		test(name, async () => {
			const text = await storedFailure(msg, extra);
			expect(text).toContain("hidden]");
			for (const marker of hidden) expect(text).not.toContain(marker);
		});
});

describe("linkCandidates", () => {
	test("a link with a link in its query counts unsplit and split", () => {
		const outer = "https://a.example/x?redirect=https://b.example/y&sig=X1";
		const found = linkCandidates(`see ${outer} now`);
		expect(found).toContain(outer);
		expect(found).toContain("https://a.example/x?redirect=");
		expect(found).toContain("https://b.example/y&sig=X1");
	});

	test("adjacent links split at their boundary, with and without the opening bracket", () => {
		const found = linkCandidates("(https://a.example/x?s=1)(https://b.example/y?s=2)");
		expect(found).toContain("https://a.example/x?s=1");
		expect(found).toContain("https://b.example/y?s=2");
	});

	test("trailing punctuation is trimmed only as a second form", () => {
		const found = linkCandidates("at https://a.example/x?sig=v.! and (https://b.example/w_(1)).");
		expect(found).toContain("https://a.example/x?sig=v.!");
		expect(found).toContain("https://a.example/x?sig=v");
		// The balanced form keeps the bracket the link itself opened.
		expect(found).toContain("https://b.example/w_(1)");
		expect(found).toContain("https://b.example/w_(1");
	});

	test("a curly closing quote ends the link", () => {
		expect(linkCandidates("“https://a.example/x?sig=q”")).toContain("https://a.example/x?sig=q");
		expect(linkCandidates("‘https://a.example/x?sig=q’ ok")).toContain("https://a.example/x?sig=q");
		for (const form of linkCandidates("“https://a.example/x?sig=q” and ‘more’"))
			expect(form).not.toMatch(/[“”‘’]/u);
	});

	test("a word before a colon, a bare scheme or `//` is no candidate", () => {
		expect(linkCandidates("Invalid file: unsupported type; data: a // b; https:// alone")).toEqual(
			[],
		);
	});

	test("a URL field and a link inside another field are both registered", () => {
		const body = new TextEncoder().encode(
			JSON.stringify({ data: { file_url: "opaque-value", note: "at //cdn.example/k?sig=abc" } }),
		);
		const urls = receiptUrls(body);
		expect(urls).toContain("opaque-value");
		expect(urls).toContain("//cdn.example/k?sig=abc");
	});

	test("a 64 KiB adversarial string is scanned in linear time", () => {
		const unit = "a".repeat(200);
		const texts = [
			`${unit}://`.repeat(Math.ceil(65_536 / 203)),
			"(".repeat(32_768) + ")".repeat(32_768),
			`https://x.example/${"()".repeat(32_000)}`,
			`https://x.example/${"a://".repeat(16_000)}`,
			`${"ab".repeat(32_000)} https://x.example/`,
			"x://(".repeat(13_000),
			`https://x.example/${")".repeat(65_000)}`,
			`https://x.example/?q=${".)".repeat(32_000)}`,
		];
		for (const text of texts) {
			const begun = performance.now();
			linkCandidates(text.slice(0, 65_536));
			// A quadratic scan takes seconds; a generous bound holds on a loaded host.
			expect(performance.now() - begun).toBeLessThan(200);
		}
	});
});
