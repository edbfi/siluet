import { expect, test } from "bun:test";
import { failingModelPages, modelPage } from "../../tests/fixtures/poyo-model-page";
import { outputSchemaProblems, outputSchemaSection } from "./output-schema";

test("a page with one model-level Output Schema and one example passes", () => {
	expect(outputSchemaProblems(modelPage)).toEqual([]);
	expect(outputSchemaSection(modelPage)).toContain("Completed media is in `data.files`.");
});

test("each other-mode condition fails on its own", () => {
	expect(outputSchemaProblems(failingModelPages["two sections"])).toEqual([
		"the page has 2 Output Schema sections, not one model-level section",
	]);
	expect(outputSchemaProblems(failingModelPages["shape by mode"])).toEqual([
		"the Output Schema varies by mode or holds other than one example",
	]);
	expect(outputSchemaProblems(failingModelPages["several outputs"])).toEqual([
		'text-mode prose promises several outputs: "Text-to-video returns up to 4 videos."',
	]);
	// A second example response, or a per-mode table, varies the shape too.
	const second = modelPage.replace("## Usage Examples", "```json\n{}\n```\n\n## Usage Examples");
	expect(outputSchemaProblems(second)).toEqual([
		"the Output Schema varies by mode or holds other than one example",
	]);
	const table = modelPage.replace(
		"Example Response:",
		"| Mode | Files |\n| --- | --- |\n\nExample Response:",
	);
	expect(outputSchemaProblems(table)).toEqual([
		"the Output Schema varies by mode or holds other than one example",
	]);
});
