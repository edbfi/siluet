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
