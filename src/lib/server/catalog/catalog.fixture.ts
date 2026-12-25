import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CatalogIndex, ModelSpec } from "../../core/model";

export const sampleModel = (id: string, changes: Partial<ModelSpec> = {}): ModelSpec => ({
	provider: "poyo",
	operation: "generate",
	id,
	title: id,
	output: "image",
	input: { type: "object", properties: { prompt: { type: "string", maxLength: 100 } } },
	examples: [{ prompt: "A cat" }],
	price: {
		currency: "credits",
		basis: "exact",
		text: "2 credits",
		readAt: "2030-01-01T00:00:00.000Z",
		rule: { kind: "number", value: 2 },
	},
	source: { url: "https://example.com", readAt: "2030-01-01T00:00:00.000Z", hash: "1" },
	...changes,
});

/** Adds an index that matches the files. */
export function withIndex(
	files: Record<string, string>,
	builtAt: string,
	changes: Partial<CatalogIndex> = {},
) {
	const entries = Object.entries(files).map(([path, content]) => [
		path,
		{
			sha256: createHash("sha256").update(content).digest("hex"),
			bytes: Buffer.byteLength(content),
		},
	]);
	const index = { format: 1, builtAt, files: Object.fromEntries(entries), ...changes };
	return { ...files, "index.json": JSON.stringify(index) };
}

export const sampleCatalog = (
	models: unknown[],
	builtAt: string,
	changes?: Partial<CatalogIndex>,
): Record<string, string> =>
	withIndex(
		{ "poyo/models.json": JSON.stringify({ provider: "poyo", models }), "poyo/LICENSE": "Terms" },
		builtAt,
		changes,
	);

export async function writeFiles(folder: string, files: Record<string, string>) {
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(folder, path)), { recursive: true });
		await writeFile(join(folder, path), content);
	}
}
