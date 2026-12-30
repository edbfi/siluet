import { readFile } from "node:fs/promises";
import { drivers } from "../src/lib/providers";
import type { Corrections, Source } from "./source";

/** `license` is the text of the license that must accompany the provider's data. */
export type Entry = { source: Source; corrections: Corrections; license?: string };

/** Every provider in the app's list, with the source and corrections from its folder. */
export function loadProviders(): Promise<Entry[]> {
	return Promise.all(
		drivers.map(async ({ id, operations }) => {
			const folder = `../src/lib/providers/${id}`;
			const { source }: { source: Omit<Source, "operations"> } = await import(`${folder}/source`);
			const text = (name: string) =>
				readFile(new URL(`${folder}/${name}`, import.meta.url), "utf8");
			return {
				source: { ...source, operations },
				corrections: JSON.parse(await text("corrections.json")),
				license: source.license && (await text(source.license)),
			};
		}),
	);
}
