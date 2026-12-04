import { expect, test } from "bun:test";
import { routeEvidenced, statusRoute } from "./status-route";

// Authored Markdown, one page per case: it names the route, links the status page, does neither,
// or names it only for layer mode.
const names = [
	"# Fixture image",
	"",
	"**API:** POST https://toapis.com/v1/images/generations",
	"",
	"## Query Results",
	"",
	'curl "https://toapis.com/v1/images/generations/TASK_ID" \\',
].join("\n");
const links = [
	"# Fixture image",
	"",
	"**API:** POST https://toapis.com/v1/images/generations",
	"",
	"Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to get the image.",
].join("\n");
const neither = [
	"# Fixture image",
	"",
	"**API:** POST https://toapis.com/v1/images/generations",
	"",
	"The response returns a task `id`.",
].join("\n");
const layerOnly = [
	"# Fixture image",
	"",
	"**API:** POST https://toapis.com/v1/images/generations",
	"",
	"## Layer Decomposition",
	"",
	"Query a `layer_decomposition` task with `GET /v1/images/generations/{task_id}`.",
	"",
	"### Layer results",
	"",
	"See [Image task status](/docs/en/api-reference/tasks/image-status).",
].join("\n");

test("a page that writes out the status route names it, with the line and its text", () => {
	expect(statusRoute(names)).toEqual({
		names: [{ line: 7, quote: 'curl "https://toapis.com/v1/images/generations/TASK_ID" \\' }],
		links: [],
	});
	expect(routeEvidenced(statusRoute(names))).toBe(true);
});

test("a page that links the image-status page links the route", () => {
	expect(statusRoute(links)).toEqual({
		names: [],
		links: [
			{
				line: 5,
				quote:
					"Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to get the image.",
			},
		],
	});
	expect(routeEvidenced(statusRoute(links))).toBe(true);
});

test("the submit route alone neither names nor links the status route", () => {
	expect(statusRoute(neither)).toEqual({ names: [], links: [] });
	expect(routeEvidenced(statusRoute(neither))).toBe(false);
});

test("a route named or linked only for layer mode does not count", () => {
	expect(statusRoute(layerOnly)).toEqual({ names: [], links: [] });
	expect(routeEvidenced(statusRoute(layerOnly))).toBe(false);
	// A later section that is not about layers counts again.
	const plain = `${layerOnly}\n\n## Query Results\n\nQuery with \`GET /v1/images/generations/{task_id}\`.`;
	expect(statusRoute(plain)).toEqual({
		names: [{ line: 15, quote: "Query with `GET /v1/images/generations/{task_id}`." }],
		links: [],
	});
});
