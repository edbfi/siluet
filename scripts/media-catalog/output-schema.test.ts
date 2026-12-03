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
	// A level 4 subheading stays inside the section, with any example after it.
	expect(outputSchemaSection(failingModelPages["later subheading"])).toContain(
		"#### Image-to-video",
	);
	expect(outputSchemaProblems(failingModelPages["later subheading"])).toEqual([
		"the Output Schema varies by mode or holds other than one example",
	]);
	expect(outputSchemaProblems(failingModelPages["two files"])).toEqual([
		"the example response's files array holds other than one video",
	]);
	for (const files of [
		"[]",
		'[{"file_url": "https://storage.example.test/still.png", "file_type": "image"}]',
	])
		expect(
			outputSchemaProblems(modelPage.replace(/"files": \[[\s\S]*?\n {4}\]/, `"files": ${files}`)),
		).toEqual(["the example response's files array holds other than one video"]);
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

test("the frame modes read their own prose (G8): several outputs for image input fail them alone", () => {
	const body = modelPage.replace(
		"### Output Schema",
		"Image-to-video returns up to 4 videos per request.\n\n### Output Schema",
	);
	expect(outputSchemaProblems(body)).toEqual([]);
	expect(outputSchemaProblems(body, "frames")).toEqual([
		'frame-mode prose promises several outputs: "Image-to-video returns up to 4 videos per request."',
	]);
	expect(outputSchemaProblems(modelPage, "frames")).toEqual([]);
});

test("reference mode reads its own prose (G8b): several outputs in a reference sentence fail it alone", () => {
	const body = modelPage.replace(
		"### Output Schema",
		"Reference to video returns up to 4 videos per request.\n\n### Output Schema",
	);
	expect(outputSchemaProblems(body)).toEqual([]);
	expect(outputSchemaProblems(body, "frames")).toEqual([]);
	expect(outputSchemaProblems(body, "reference")).toEqual([
		'reference-mode prose promises several outputs: "Reference to video returns up to 4 videos per request."',
	]);
	expect(outputSchemaProblems(modelPage, "reference")).toEqual([]);
});
