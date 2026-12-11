// Every redacted paid-check record committed beside a provider adapter, bound to a note or not,
// keeps only placeholders for task IDs and result links, and no credential or account identifier.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const records = ["poyo", "toapis"].flatMap((provider) =>
	readdirSync(new URL(`./${provider}/`, import.meta.url))
		.filter((name) => name.endsWith(".check.json"))
		.map((name) => `${provider}/${name}`),
);

// Each provider's API route and its documentation pages, besides the redacted placeholders.
const allowedUrl = (url: string) =>
	url === "https://REDACTED" ||
	url === "https://REDACTED." ||
	url === "https://toapis.com/v1/videos/generations" ||
	// The rule 6 acceptance criteria name the status route by its template.
	url === "https://toapis.com/v1/videos/generations/{id}" ||
	url === "https://api.poyo.ai/api/generate/submit" ||
	url.startsWith("https://docs.toapis.com/docs/en/api-reference/") ||
	url.startsWith("https://docs.poyo.ai/api-manual/");

test("the records cover both providers, the unbound ones included", () => {
	expect(records).toEqual(
		expect.arrayContaining([
			"poyo/seedance-2.5-c2.check.json",
			"poyo/veo3.1-lite-official.check.json",
			"poyo/wan2.2-text-to-video-fast.check.json",
			"toapis/wan2.6.check.json",
			"toapis/kling-4.0.check.json",
			"toapis/kling-4.0-flash.check.json",
			"toapis/MiniMax-Hailuo-02.check.json",
			"toapis/MiniMax-Hailuo-02.retry.check.json",
			"toapis/kling-video-o1.check.json",
			"toapis/wan3.0-video.check.json",
			"toapis/viduq3-pro.check.json",
			"toapis/viduq3-turbo.check.json",
			"toapis/kling-v3-omni.check.json",
			"toapis/kling-v2-6.check.json",
			"toapis/kling-3.0-turbo.check.json",
			"toapis/kling-v3.check.json",
		]),
	);
	expect(records).toHaveLength(26);
});

test.each(records)("%s holds no task ID, result link, credential or account identifier", (path) => {
	const text = readFileSync(new URL(`./${path}`, import.meta.url), "utf8");
	JSON.parse(text);
	// A note may quote a URL in Markdown code, so a backtick ends it.
	for (const [url] of text.matchAll(/https?:\/\/[^"\s`]*/g))
		expect([url, allowedUrl(url)]).toEqual([url, true]);
	// Task IDs are placeholders, whichever field carries them.
	expect(text).not.toMatch(/tsk_(?!vid_REDACTED\b)/);
	for (const [, field, value] of text.matchAll(/"(id|task_id)": "([^"]*)"/g))
		expect([field, value]).toEqual([field, expect.stringContaining("REDACTED")]);
	// The only business IDs are the checks' own, which Siluet generated for them.
	for (const [, id] of text.matchAll(/"client_business_id": "([^"]*)"/g))
		expect(id).toMatch(/^siluet-check-[0-9a-f-]{36}$/);
	expect(text).not.toMatch(/\bsk-[A-Za-z0-9]|\bBearer\s|api[_-]?key|Authorization/i);
	expect(text).not.toMatch(/"(account|user|email)[a-z_]*":|"request_id":/i);
});
