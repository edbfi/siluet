// An authored Poyo.ai model page (`https://poyo.ai/models/<slug>/llms.txt`) in the shape the site
// publishes, and one variant per one-output condition it can fail. No real page is copied.
export const modelPage = `# Example Video Model

## Overview

Generate short clips from a prompt.

## API Information

### Input Schema

- \`prompt\` (\`string\`, required): What the clip shows.

### Output Schema

Submit returns a \`task_id\`. Poll \`GET /api/generate/status/{task_id}\` until \`status\` is \`finished\` or \`failed\`. Completed media is in \`data.files\`.

Example Response:

\`\`\`json
{
  "code": 200,
  "data": {
    "task_id": "task_example",
    "status": "finished",
    "files": [
      {
        "file_url": "https://storage.example.test/clip.mp4",
        "file_type": "video"
      }
    ]
  }
}
\`\`\`

## Usage Examples

Send one request per clip.
`;

const exampleFiles = `"files": [
      {
        "file_url": "https://storage.example.test/clip.mp4",
        "file_type": "video"
      }
    ]`;

/** Each body fails exactly one condition: two sections, a shape by mode, several text outputs. */
export const failingModelPages = {
	"two sections": modelPage.replace(
		"## Usage Examples",
		"### Output Schema\n\nA second section.\n\n## Usage Examples",
	),
	"shape by mode": modelPage.replace(
		"Example Response:",
		"#### Text-to-video\n\nExample Response:",
	),
	"several outputs": modelPage.replace(
		"Generate short clips from a prompt.",
		"Text-to-video returns up to 4 videos.",
	),
	/** A per-mode level 4 subheading after the first example, with a second example below it. */
	"later subheading": modelPage.replace(
		"## Usage Examples",
		'#### Image-to-video\n\nExample Response:\n\n```json\n{"code": 200}\n```\n\n## Usage Examples',
	),
	/** One example whose `files` array holds two items. */
	"two files": modelPage.replace(
		exampleFiles,
		exampleFiles.replace(
			"\n    ]",
			',\n      {\n        "file_url": "https://storage.example.test/second.mp4",\n        "file_type": "video"\n      }\n    ]',
		),
	),
} as const;

/**
 * An authored Poyo.ai image model page with a text model and an edit model: one Output Schema
 * whose example holds one image, an input that takes up to ten reference images, and an example
 * label over a request that sends no count.
 */
export const imageModelPage = modelPage
	.replace("# Example Video Model", "# Example Image Model")
	.replace("Generate short clips from a prompt.", "Generate or edit still images.")
	.replace(
		"- `prompt` (`string`, required): What the clip shows.",
		'- `prompt` (`string`, required): What the image shows.\n- `image_urls` (`list`, optional):\n  Reference image URLs for editing (1-10 images). Required for example-image-edit.\n\nExample Image Multiple Images:\n\n```json\n{"model": "example-image", "input": {"prompt": "A poster"}}\n```',
	)
	.replace(
		'"file_url": "https://storage.example.test/clip.mp4"',
		'"file_url": "https://storage.example.test/still.png?v=1"',
	)
	.replace('"file_type": "video"', '"file_type": "image"')
	.replace("Send one request per clip.", "Send one request per image.");
