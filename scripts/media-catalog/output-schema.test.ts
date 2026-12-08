import { expect, test } from "bun:test";
import { failingModelPages, imageModelPage, modelPage } from "../../tests/fixtures/poyo-model-page";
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

test("an image page's modes read one image and their own prose: text-to-image and edits", () => {
	// The example label names no mode, so it counts against both until a review reads it by hand.
	const label = "Example Image Multiple Images:";
	for (const mode of ["image", "edit"] as const) {
		const name = mode === "image" ? "text-to-image" : "edit";
		expect(outputSchemaProblems(imageModelPage, mode)).toEqual([
			`${name} prose promises several outputs: ${JSON.stringify(label)}`,
		]);
		expect(outputSchemaProblems(imageModelPage, mode, [label])).toEqual([]);
	}
	// An input count is not an output: "(1-10 images)" follows no verb that makes images.
	expect(imageModelPage).toContain("(1-10 images)");
	// A video page fails the image modes, and an image page the video ones.
	expect(outputSchemaProblems(modelPage, "image")).toEqual([
		"the example response's files array holds other than one image",
	]);
	expect(outputSchemaProblems(imageModelPage)).toEqual([
		"the example response's files array holds other than one video",
	]);
	const text = imageModelPage.replace(
		"Generate or edit still images.",
		"Text-to-image returns up to 4 images per request.",
	);
	expect(outputSchemaProblems(text, "image", [label])).toEqual([
		'text-to-image prose promises several outputs: "Text-to-image returns up to 4 images per request."',
	]);
	expect(outputSchemaProblems(text, "edit", [label])).toEqual([]);
	const edit = imageModelPage.replace(
		"Generate or edit still images.",
		"Editing generates multiple images from your references.",
	);
	expect(outputSchemaProblems(edit, "image", [label])).toEqual([]);
	expect(outputSchemaProblems(edit, "edit", [label])).toEqual([
		'edit prose promises several outputs: "Editing generates multiple images from your references."',
	]);
	// A labelled output count reads as an output, with no verb before it.
	const labelled = imageModelPage.replace(
		"Generate or edit still images.",
		"Output count: up to 4 images per request.",
	);
	expect(outputSchemaProblems(labelled, "image", [label])).toEqual([
		'text-to-image prose promises several outputs: "Output count: up to 4 images per request."',
	]);
	// An example image that names no file is no evidence of one.
	const unnamed = imageModelPage.replace("https://storage.example.test/still.png?v=1", "");
	expect(outputSchemaProblems(unnamed, "image", [label])).toEqual([
		"the example response's files array holds other than one image",
	]);
	// An example scoped to one image mode is not the page's one shape.
	for (const scope of ["Text-to-image response only:", "Text to Image response only:"])
		expect(
			outputSchemaProblems(imageModelPage.replace("Example Response:", scope), "edit", [label]),
		).toContain("the Output Schema varies by mode or holds other than one example");
	const two = imageModelPage.replace(
		/"files": \[[\s\S]*?\n {4}\]/,
		'"files": [{"file_url": "https://storage.example.test/a.png", "file_type": "image"}, {"file_url": "https://storage.example.test/b.png", "file_type": "image"}]',
	);
	expect(outputSchemaProblems(two, "image", [label])).toEqual([
		"the example response's files array holds other than one image",
	]);
});

test("a reviewed sentence quiets only itself, in the mode that reads it", () => {
	const input = "Reference videos for reference-to-video, up to 5 videos.";
	const body = modelPage.replace("Generate short clips from a prompt.", input);
	const problem = `reference-mode prose promises several outputs: ${JSON.stringify(input)}`;
	expect(outputSchemaProblems(body, "reference")).toEqual([problem]);
	expect(outputSchemaProblems(body, "reference", [input])).toEqual([]);
	expect(outputSchemaProblems(body, "reference", [`${input} `])).toEqual([problem]);
});
