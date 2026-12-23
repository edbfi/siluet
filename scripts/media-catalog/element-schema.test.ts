import { expect, test } from "bun:test";
import { committedBaseline, drift, mirrorPath } from "./drift";
import { elementSchemaDigest } from "./element-schema";

const input = "KlingImageO3ImageToImageInput";
const document = (over: { front?: object; elements?: object; other?: string } = {}) => ({
	info: { title: over.other ?? "one" },
	components: {
		schemas: {
			Unrelated: { type: "string" },
			ElementInput: {
				type: "object",
				properties: { frontal_image_url: { type: "string", ...over.front } },
			},
			[input]: {
				properties: {
					elements: { type: "array", examples: [{ b: 1, a: 2 }], ...over.elements },
					image_urls: { type: "array" },
				},
			},
		},
	},
});
const digest = (value: object, name = input) => elementSchemaDigest(JSON.stringify(value), name);

test("a host schema's digest reads its element fields without examples or key order", () => {
	const base = digest(document());
	expect(digest(document({ elements: { examples: [{ a: 2, b: 1 }] } }))).toBe(base);
	expect(digest(document({ other: "two" }))).toBe(base);
	const { info, components } = document();
	expect(digest({ components, info })).toBe(base);
	expect(digest(document({ front: { maxLength: 9 } }))).not.toBe(base);
	expect(digest(document({ elements: { maxItems: 3 } }))).not.toBe(base);
	const parts = document();
	const properties = parts.components.schemas[input].properties as Record<string, unknown>;
	delete properties.image_urls;
	expect(digest(parts)).not.toBe(base);
	// A missing input or an unreadable reply never matches a pin.
	expect(digest(document(), "Other")).not.toBe(base);
	expect(elementSchemaDigest("<html>", input)).not.toBe(base);
});

test("drift reads only the three reviewed host schemas and reports a changed field", () => {
	const baseline = committedBaseline();
	const pages = baseline.pages.filter((page) => page.elementSchema);
	expect(pages.map(({ url }) => mirrorPath(url))).toEqual([
		"pages/fal.ai/kling-image/o1.json",
		"pages/fal.ai/kling-image/o3/image-to-image.json",
		"pages/fal.ai/kling-image/o3/text-to-image.json",
	]);
	for (const url of [
		"https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-image/o2",
		"https://fal.ai/api/openapi/queue/openapi.json",
		"https://fal.ai/models/fal-ai/kling-image/o1/llms.txt",
	])
		expect(() => mirrorPath(url)).toThrow("Refusing unsafe page URL");
	const [page] = pages.slice(1);
	const pinned = { ...page, sha256: digest(document()) };
	const findings = (value: object) =>
		drift({ ...baseline, pages: [pinned] }, (path) =>
			path === mirrorPath(page.url) ? JSON.stringify(value) : undefined,
		).findings.filter(({ subject }) => subject === page.url);
	expect(findings(document({ elements: { examples: [] } }))).toEqual([]);
	expect(findings(document({ elements: { maxItems: 3 } }))).toMatchObject([{ change: "changed" }]);
});
