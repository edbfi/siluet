import { describe, expect, test } from "bun:test";
import { committedBaseline, mirrorPath, quoteProblems } from "./drift";
import { sha256 } from "./project";

const url = "https://runware.ai/docs/models/bytedance-seedance-2-5.md";
const dimensions = [
	"The following dimension combinations are supported:",
	"| Configuration | Dimensions |",
	"| --- | --- |",
	"| `720p (16:9)` | `1280x720` |",
	"| `1080p (16:9)` | `1920x1080` |",
	"| `1080p (9:16)` | `1080x1920` |",
];
const identity = "# Seedance 2.5\n\n- **ID**: `bytedance:seedance@2.5`";
const page = (rows = dimensions) => `${identity}\n\n${rows.join("\n")}\n\n## Notes\n\nText mode.`;

describe("C2 Runware frame evidence", () => {
	function watch() {
		const matches = committedBaseline().pages.filter((entry) => entry.url === url);
		expect(matches).toHaveLength(1);
		const quoted = matches[0]?.quoted;
		if (quoted?.sections?.length !== 1) throw new Error("Missing Runware dimensions watch");
		return {
			...quoted,
			sections: [{ ...quoted.sections[0], sha256: sha256(dimensions.join(" ")) }],
		};
	}

	test("watches the official Markdown under its own mirror path", () => {
		expect(quoteProblems(page(), watch())).toEqual([]);
		expect(mirrorPath(url)).toBe("pages/runware.ai/docs/models/bytedance-seedance-2-5.md");
		expect(() => mirrorPath(url.replace("2-5.md", "2-5-flash.md"))).toThrow("unsafe page URL");
	});

	test("reports changes, removals and additions anywhere in the dimensions table", () => {
		const quoted = watch();
		for (const changed of [
			page().replace("1920x1080", "1920x1088"),
			page(dimensions.slice(0, -1)),
			page([...dimensions, "| `1080p (4:3)` | `1664x1248` |"]),
			page([...dimensions, "1080p is limited to final renders."]),
		]) {
			expect(quoteProblems(changed, quoted)).toEqual([
				"section changed: The following dimension combinations are supported:",
			]);
		}
	});

	test("requires the model identity and table, and ignores whitespace and later notes", () => {
		const quoted = watch();
		expect(quoteProblems(page().replace("@2.5`", "@2.5-flash`"), quoted)).toEqual([
			"quote not found: - **ID**: `bytedance:seedance@2.5`",
		]);
		expect(quoteProblems(page(dimensions.slice(1)), quoted)).toEqual([
			"section not found: The following dimension combinations are supported:",
		]);
		expect(
			quoteProblems(
				page().replaceAll("\n", "\r\n\r\n").replace("Text mode.", "Edited notes."),
				quoted,
			),
		).toEqual([]);
	});
});
