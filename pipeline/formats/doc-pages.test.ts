import { expect, test } from "bun:test";
import type { Json, JsonObject } from "../../src/lib/core/json";
import type { Corrections, DocPagesSource, Source } from "../source";
import { matchOperation, readDocPages } from "./doc-pages";

const docs = "https://docs.example.com";
const source: Source & DocPagesSource = {
	provider: "demo",
	hosts: ["docs.example.com"],
	format: "doc-pages",
	index: `${docs}/llms.txt`,
	pages: ["/reference/"],
	models: { url: `${docs}/models.md`, headings: { image: "Image models", video: "Video models" } },
	operations: {
		"image.generate": { route: "POST /v1/images", output: "image" },
		"video.generate": { route: "POST /v1/videos", output: "video" },
		"video.extend": { route: "POST /v1/videos/{video_id}/extend", output: "video" },
		"video.extend-url": { route: "POST /v1/videos/extend", output: "video" },
		"studio.{action}": { route: "POST /v1/studio/{action}", output: "image" },
	},
	referenceField: "order_id",
	prices: { list: `${docs}/prices`, guides: `${docs}/guide/`, field: "tables" },
};

type Field = {
	name: string;
	type?: string;
	required?: boolean;
	default?: string;
	enum?: Json[];
	location?: string;
	html?: string;
	children?: Field[];
};

const field = (entry: Field): string => `
	<div class="docs-field" data-field="${entry.name}"><div class="docs-field-meta">
		<code class="docs-field-name">${entry.name}</code>
		<span class="docs-field-type">${entry.type ?? "string"}</span>
		<span class="docs-field-loc">${entry.location ?? "body"}</span>
		${entry.required ? '<span class="docs-field-req">required</span>' : ""}
		${entry.default ? `<span class="docs-field-def">default: <code>${entry.default}</code></span>` : ""}
	</div><div class="docs-field-body">${entry.html ?? ""}
		<details>${(entry.children ?? []).map(field).join("")}</details></div></div>`;

const describe = (entry: Field): JsonObject => ({
	name: entry.name,
	...(entry.enum ? { enum: entry.enum } : {}),
	children: (entry.children ?? []).map(describe),
});

type PageData = {
	route: string;
	fields: Field[];
	examples?: [string, JsonObject][];
	text?: string;
};

function page({ route, fields, examples = [], text = "" }: PageData) {
	const data = {
		api: `POST https://api.example.com${route}`,
		title: "Demo page",
		description: "Makes things.",
		fields: fields.map(describe),
		examples: {
			request: examples.map(([path, body]) => ({
				code: `curl --url https://api.example.com${path} \\\n  --data '${JSON.stringify(body)}'`,
			})),
		},
	};
	return `<html><script type="application/json" id="docs-playground-data">${JSON.stringify(data)}</script>
		<article class="docs-api-main"><h1>Demo page</h1>${text}${fields.map(field).join("")}
		<div class="docs-field"><div class="docs-field-meta"><code class="docs-field-name">status</code>
		</div><div class="docs-field-body">In the reply</div></div></article></html>`;
}

async function read(
	pages: (string | undefined)[],
	corrections: Corrections = {},
	listed = ["demo-1", "demo-2"],
) {
	const files: Record<string, string> = {
		[source.index]: pages.map((_, at) => `- [Page](${docs}/reference/p${at}.md)`).join("\n"),
		[source.models.url]:
			`## Image models (2)\n\n| ID |\n| --- |\n${listed.map((id) => `| \`${id}\` |`).join("\n")}\n
## Video models (1)\n\n| ID |\n| --- |\n| \`clip-1\` |\n`,
	};
	for (const [at, html] of pages.entries()) if (html) files[`${docs}/reference/p${at}`] = html;
	const get = async (url: string) => files[url] ?? Promise.reject(new Error("not found"));
	const reading = await readDocPages(source, corrections, get, "2030-01-01T00:00:00Z", new Set());
	const spec = (operation: string, id: string) =>
		reading.drafts.find(({ key }) => key.operation === operation && key.id === id)?.spec;
	return { ...reading, spec };
}

const model = (html: string): Field => ({ name: "model", required: true, html });

test("reads types, requirements, defaults and nested options", async () => {
	const { spec, drafts } = await read([
		page({
			route: "/v1/images",
			fields: [
				{ name: "Authorization", location: "header", required: true },
				model("Always <code>demo-1</code>."),
				{ name: "prompt", required: true, html: "What to draw &amp; how." },
				{
					name: "n",
					type: "integer",
					default: "1",
					html: "From <code>1</code> to <code>4</code>.",
				},
				{ name: "style", enum: ["ink", "oil"], default: "ink" },
				{ name: "order_id" },
				{
					name: "metadata",
					type: "object",
					children: [
						{ name: "metadata.extra.mode", html: "<ul><li><code>fast</code>: quick</li></ul>" },
					],
				},
			],
			examples: [["/v1/images", { model: "demo-1", prompt: "A cat's hat", n: 2 }]],
		}),
	]);
	const found = spec("image.generate", "demo-1");
	expect(found).toMatchObject({
		provider: "demo",
		title: "Demo page",
		output: "image",
		referenceField: "order_id",
		examples: [{ prompt: "A cat's hat", n: 2 }],
	});
	expect(found?.input).toMatchObject({
		required: ["prompt"],
		properties: {
			prompt: { type: "string", description: "What to draw & how." },
			n: { type: "integer", default: 1, "x-suggestions": [1, 2, 3, 4] },
			style: { enum: ["ink", "oil"], default: "ink" },
			metadata: { properties: { extra: { properties: { mode: { "x-suggestions": ["fast"] } } } } },
		},
	});
	expect(Object.keys(found?.input.properties ?? {})).not.toContain("model");
	expect(Object.keys(found?.input.properties ?? {})).not.toContain("status");
	expect(drafts[0]?.evidence.find(({ path }) => path[0] === "prompt")?.quote).toBe(
		"prompt (string, required): What to draw & how.",
	);
});

test("gives each model of a page its own choices", async () => {
	const { spec } = await read([
		page({
			route: "/v1/images",
			fields: [
				model("<ul><li><code>demo-1</code>: small</li><li><code>demo-2</code>: large</li></ul>"),
				{
					name: "resolution",
					default: "1K",
					html: `<ul><li><code>demo-1</code>: <code>1K</code>, <code>2K</code></li>
						<li><code>demo-2</code>: <code>2K</code> or <code>4K</code> (default <code>4K</code>)</li></ul>`,
				},
				{
					name: "format",
					html: `<ul><li><code>png</code>: plain</li>
						<li><code>gif</code>: moving, not supported by <code>demo-1</code></li></ul>
						<p>Also accepts <code>file_format</code>. <code>bmp</code> and <code>tga</code> are not supported.</p>`,
				},
			],
		}),
	]);
	const choices = (id: string) => {
		const { resolution, format } = spec("image.generate", id)?.input.properties ?? {};
		return [resolution?.["x-suggestions"], resolution?.default, format?.["x-suggestions"]];
	};
	expect(choices("demo-1")).toEqual([["1K", "2K"], "1K", ["png"]]);
	expect(choices("demo-2")).toEqual([["2K", "4K"], "4K", ["png", "gif"]]);
});

test("does not offer what comes with a fixed value as another choice", async () => {
	const html = "Fixed to <code>720p</code> (<code>24 fps</code>, <code>mp4</code>).";
	const fields = [model("<code>demo-1</code>"), { name: "resolution", html }];
	const { spec } = await read([page({ route: "/v1/images", fields })]);
	const { resolution } = spec("image.generate", "demo-1")?.input.properties ?? {};
	expect(resolution?.["x-suggestions"]).toEqual(["720p"]);
});

test("describes list entries from prose without requiring anything", async () => {
	const { spec } = await read([
		page({
			route: "/v1/images",
			fields: [
				model("<code>demo-1</code>"),
				{
					name: "references",
					type: "object[]",
					html: `<p>Each item contains a required <code>url</code> (<code>png</code>) and <code>role</code>.</p>
						<p>Roles: <code>first_frame</code> or <code>last_frame</code>.</p>`,
				},
			],
		}),
	]);
	expect(spec("image.generate", "demo-1")?.input.properties?.references?.items).toEqual({
		type: "object",
		properties: {
			url: { type: "string" },
			role: { type: "string", "x-suggestions": ["first_frame", "last_frame"] },
		},
	});
});

test("makes one entry for each route that a page describes", async () => {
	const extend = page({
		route: "/v1/videos/{video_id}/extend",
		text: "<p>For any clip use <code>POST /v1/videos/extend</code> or <code>POST /v1/unknown</code>.</p>",
		fields: [
			{ name: "video_id", location: "path", required: true },
			model("<code>clip-1</code>"),
			{ name: "video_urls", type: "string[]" },
		],
		examples: [
			["/v1/videos/task_9/extend", { model: "clip-1" }],
			["/v1/videos/extend", { model: "clip-1", video_urls: ["https://example.com/a"] }],
		],
	});
	const studio = page({
		route: "/v1/studio/remix-strong",
		text: "<table><tr><td>POST /v1/studio/remix-subtle</td></tr></table>",
		fields: [model("<code>demo-1</code>"), { name: "task_id", required: true }],
	});
	const { drafts, notes, spec } = await read([extend, studio]);
	expect(drafts.map(({ key }) => key.operation)).toEqual([
		"video.extend",
		"video.extend-url",
		"studio.remix-strong",
		"studio.remix-subtle",
	]);
	expect(spec("video.extend", "clip-1")).toMatchObject({
		output: "video",
		input: { required: ["video_id"] },
		examples: [{ video_id: "task_9" }],
	});
	expect(spec("video.extend-url", "clip-1")?.input.required).toBeUndefined();
	expect(notes).toContainEqual({
		about: "route",
		subject: "POST /v1/unknown",
		text: `Unknown route on ${docs}/reference/p0`,
	});
});

test("takes the shape of an option that only an example shows", async () => {
	const body = {
		model: "demo-1",
		image_urls: ["https://example.com/a"],
		frames: [{ url: "https://example.com/b", at: 2 }],
		mixed: [1, "two"],
	};
	const { spec } = await read([
		page({
			route: "/v1/images",
			fields: [model("<code>demo-1</code>")],
			examples: [["/v1/images", body]],
		}),
	]);
	const input = spec("image.generate", "demo-1")?.input;
	expect(input?.properties).toMatchObject({
		image_urls: { type: "array", items: { type: "string" } },
		frames: { items: { properties: { url: { type: "string" }, at: { type: "number" } } } },
		mixed: { type: "array" },
	});
	expect(input?.properties?.mixed?.items).toBeUndefined();
	expect(input?.required).toBeUndefined();
});

test("merges pages of one model and requires only what both require", async () => {
	const first: Field[] = [
		model("<code>demo-1</code>"),
		{ name: "prompt", required: true },
		{ name: "seed", type: "integer" },
	];
	const draft: Field[] = [
		model("<code>demo-1</code>"),
		{ name: "prompt" },
		{ name: "draft", type: "boolean" },
	];
	const { spec } = await read([
		page({ route: "/v1/images", fields: first }),
		page({ route: "/v1/images", fields: draft }),
	]);
	const { input } = spec("image.generate", "demo-1") ?? {};
	expect(Object.keys(input?.properties ?? {})).toEqual(["prompt", "seed", "draft"]);
	expect(input?.required).toBeUndefined();

	const conflict = [model("<code>demo-1</code>"), { name: "seed", type: "string" }];
	const other = await read([
		page({ route: "/v1/images", fields: first }),
		page({ route: "/v1/images", fields: conflict }),
	]);
	expect(other.spec("image.generate", "demo-1")).toBeUndefined();
	expect(other.notes).toContainEqual({
		about: "model",
		subject: "image.generate demo-1",
		text: "seed is integer on one page and string on another",
		urgent: true,
	});
});

test("applies corrections and reports what only one listing has", async () => {
	const imagine = [
		model("<code>demo-1</code> or <code>demo-9</code>"),
		{ name: "seed", type: "integer" },
	];
	const { spec, notes, listings, unread } = await read(
		[
			page({ route: "/v1/studio/imagine", fields: imagine }),
			page({
				route: "/v1/studio/video",
				fields: [model("<code>demo-1</code>"), { name: "prompt" }],
			}),
			"<html><article>A guide</article></html>",
		],
		{
			copyFields: { "studio.video": { from: "studio.imagine", fields: ["seed"] } },
		},
	);
	expect(spec("studio.video", "demo-1")).toMatchObject({
		input: { properties: { prompt: {}, seed: { type: "integer" } } },
	});
	expect(spec("studio.imagine", "demo-9")?.possiblyWithdrawn).toBe(true);
	expect(notes).toContainEqual({
		about: "model",
		subject: "demo-2",
		text: "It is listed but no page describes it.",
	});
	expect(listings.map((ids) => [...ids])).toEqual([
		["demo-1", "demo-2", "clip-1"],
		["demo-1", "demo-9"],
	]);
	expect(unread).toEqual([]);
});

test("an operation is free only while its page says so", async () => {
	const words = "This does not charge again.";
	const about = (text: string) =>
		page({ route: "/v1/studio/finish", text, fields: [model("<code>demo-1</code>")] });
	const corrections: Corrections = { free: { "studio.finish": words } };
	const free = await read([about(`<p>${words}</p>`)], corrections);
	expect(free.spec("studio.finish", "demo-1")?.price).toMatchObject({
		basis: "exact",
		text: words,
		rule: { kind: "number", value: 0 },
	});
	const paid = await read([about("<p>This is charged.</p>")], corrections);
	expect(paid.spec("studio.finish", "demo-1")?.price?.rule).toBeUndefined();
	expect(paid.notes).toContainEqual({
		about: "price",
		subject: "studio.finish demo-1",
		text: `Its page does not say "${words}"`,
		urgent: true,
	});
});

test("keeps going past a page with another layout, and one that does not answer", async () => {
	const broken =
		'<script type="application/json" id="docs-playground-data">{"api":"POST /x"}</script>';
	const good = page({ route: "/v1/images", fields: [model("<code>demo-1</code>")] });
	const { drafts, notes, unread } = await read([broken, undefined, good]);
	expect(drafts).toHaveLength(1);
	expect(unread).toEqual([`${docs}/reference/p0`, `${docs}/reference/p1`]);
	const reported = notes.filter(({ about, urgent }) => about === "page" && urgent);
	expect(reported.map(({ subject }) => subject)).toEqual(unread);
});

test("accepts only plain actions in a route", () => {
	const name = (route: string) => matchOperation(source.operations, route)?.name;
	expect(name("/v1/studio/high-variation")).toBe("studio.high-variation");
	for (const route of [
		"/v1/studio/",
		"/v1/studio/../keys",
		"/v1/studio/a/b",
		"/v1/studio/{action}",
	])
		expect(name(route)).toBeUndefined();
	expect(name("/v1/videos/{video_id}/extend")).toBe("video.extend");
});
