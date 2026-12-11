import { describe, expect, test } from "bun:test";
import { committedBaseline, drift, mirrorPath } from "./drift";
import { sha256 } from "./project";

const url = "https://runware.ai/docs/models/bytedance-seedance-2-5.md";
const dimensions = [
	"The following dimension combinations are supported:",
	"",
	"| Configuration | Dimensions |",
	"| --- | --- |",
	"| `480p (~16:9)` | `854x480` |",
	"| `480p (~4:3)` | `752x560` |",
	"| `480p (1:1)` | `640x640` |",
	"| `480p (~3:4)` | `560x752` |",
	"| `480p (~9:16)` | `480x854` |",
	"| `480p (~21:9)` | `992x432` |",
	"| `720p (16:9)` | `1280x720` |",
	"| `720p (4:3)` | `1112x834` |",
	"| `720p (1:1)` | `960x960` |",
	"| `720p (3:4)` | `834x1112` |",
	"| `720p (9:16)` | `720x1280` |",
	"| `720p (21:9)` | `1470x630` |",
	"| `1080p (16:9)` | `1920x1080` |",
	"| `1080p (4:3)` | `1664x1248` |",
	"| `1080p (1:1)` | `1440x1440` |",
	"| `1080p (3:4)` | `1248x1664` |",
	"| `1080p (9:16)` | `1080x1920` |",
	"| `1080p (~21:9)` | `2206x946` |",
	"| `4K (16:9)` | `3840x2160` |",
	"| `4K (~4:3)` | `3326x2494` |",
	"| `4K (1:1)` | `2880x2880` |",
	"| `4K (~3:4)` | `2494x3326` |",
	"| `4K (9:16)` | `2160x3840` |",
	"| `4K (~21:9)` | `4398x1886` |",
];
const identity = "# Seedance 2.5\n\n- **ID**: `bytedance:seedance@2.5`";
const fixtureRule = "Fixture: the table applies to text-to-video.";
const page = (rows = dimensions) =>
	`${identity}\n\n## Compatibility & Validation\n\n${fixtureRule}\n\n${rows.join("\n")}\n\n## Notes\n\nText mode.`;

describe("C2 Runware frame evidence", () => {
	// The production table and identity run against the committed watch. Use a short authored
	// compatibility rule to exercise changes to the prose that precedes the provider’s table.
	const contextFinding =
		"Markdown compatibility rules changed; reviewed for C2 Seedance 2.5 text frame evidence";
	function problems(text: string, usePublishedContext = false) {
		const baseline = committedBaseline();
		const pages = baseline.pages.filter((entry) => entry.url === url);
		expect(pages).toHaveLength(1);
		const page = pages[0];
		const model = page.quoted?.markdownModel;
		if (!page.quoted || !model) throw new Error("Missing C2 model evidence");
		const watched = usePublishedContext
			? page
			: {
					...page,
					quoted: {
						...page.quoted,
						markdownModel: { ...model, contextSha256: sha256(fixtureRule) },
					},
				};
		return drift({ ...baseline, pages: [watched] }, (path) =>
			path === mirrorPath(url) ? text : undefined,
		)
			.findings.filter((finding) => finding.subject === url)
			.map((finding) => finding.detail);
	}

	test("reads the reviewed dimensions and the primary model identity", () => {
		expect(problems(page())).toEqual([]);
		expect(problems(page(), true)).toEqual([contextFinding]);
		expect(mirrorPath(url)).toBe("pages/runware.ai/docs/models/bytedance-seedance-2-5.md");
		expect(() => mirrorPath(url.replace("2-5.md", "2-5-flash.md"))).toThrow("unsafe page URL");
	});

	test("reports changed dimensions, even when the expected cell still appears elsewhere", () => {
		expect(problems(`${page().replace("1920x1080", "1920x1088")}\n1920x1080`)).toHaveLength(1);
		expect(problems(page(dimensions.slice(0, -1)))).toHaveLength(1);
	});

	test("requires the exact primary title and the ID under that title", () => {
		expect(problems(page().replace("# Seedance 2.5", "# Seedance 2.5 Flash"))).toHaveLength(1);
		expect(problems(`${page().replace("@2.5`", "@2.5-flash`")}\n${identity}`)).toHaveLength(1);
	});

	test("requires a current, contiguous table in Compatibility & Validation", () => {
		for (const changed of [
			page().replace("## Compatibility & Validation", "## History"),
			page().replace("The following", "Historical dimensions only: The following"),
			page().replace("| `1080p (16:9)`", "\n| `1080p (16:9)`"),
		]) {
			expect(problems(changed)).toEqual([expect.stringContaining("Markdown dimensions")]);
		}
	});

	test("requires the first heading even with tab separators", () => {
		expect(problems(`#\tSeedance 2.5 Flash\n\n${page()}`)).toEqual([
			expect.stringContaining("primary Markdown model"),
			expect.stringContaining("Markdown dimensions"),
		]);
	});

	test("reports a changed compatibility rule above the frame table", () => {
		const history = page().replace("The following", "### Historical dimensions\n\nThe following");
		expect(problems(history)).toEqual([contextFinding]);
	});

	test("accepts CRLF and unrelated later notes", () => {
		expect(
			problems(page().replaceAll("\n", "\r\n").replace("Text mode.", "Edited notes.")),
		).toEqual([]);
	});
});
