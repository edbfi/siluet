import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { arrange } from "../../composer/arrange";
import { type Field, readForm } from "../../core/form/fields";
import type { ModelSpec } from "../../core/model";
import { validate } from "../../core/validate";
import { drivers } from "../../providers";
import { openCatalog, readFrom } from "./catalog";
import { readFiles, readIndex } from "./check";

const root = join(import.meta.dir, "../../../..");
const bundled = join(root, "catalog");
let models: ModelSpec[];
beforeAll(async () => {
	const { index } = await readIndex(readFrom(bundled));
	models = (await readFiles(index, readFrom(bundled))).models;
});

test("the bundled catalog has models of every provider, and the app keeps them all", async () => {
	const fetch = () => Promise.reject(new Error("No network"));
	const catalog = await openCatalog({ drivers, folder: join(root, "none"), bundled, fetch });
	expect(catalog.models).toEqual(models);
	expect(new Set(models.map(({ provider }) => provider))).toEqual(
		new Set(drivers.map(({ id }) => id)),
	);
});

test("a form can be made for every model of the bundled catalog", () => {
	const names = (fields: Field[]) => fields.map(({ name }) => name).sort();
	for (const { provider, id, input, referenceField } of models) {
		const { reservedFields = [] } = drivers.find((driver) => driver.id === provider) ?? {};
		const reserved = [...reservedFields, ...(referenceField ? [referenceField] : [])];
		const { common, more } = arrange(readForm(input, reserved));
		const expected = Object.keys(input.properties ?? {}).filter((name) => !reserved.includes(name));
		expect(common.length, id).toBeGreaterThan(0);
		expect(names([...common, ...more]), id).toEqual(expect.arrayContaining(expected.sort()));
	}
});

test("every example in the bundled catalog fits its model", () => {
	const misfits = models.flatMap(({ id, input, examples }) =>
		examples.flatMap((example) => validate(input, example).map((issue) => ({ id, ...issue }))),
	);
	expect(misfits).toEqual([]);
});

const codeFolders = ["pipeline", "src"];

test.each(codeFolders)("the code in %s names no model", async (folder) => {
	const names = [...new Set(models.map(({ id }) => id))];
	const found: string[] = [];
	let files = 0;
	for await (const path of new Bun.Glob("**/*.{ts,js,svelte,json}").scan(join(root, folder))) {
		if (/(^|\/)fixtures\/|\.fixture\.ts$|(^|\/)corrections\.json$/.test(path)) continue;
		files++;
		const text = await Bun.file(join(root, folder, path)).text();
		for (const name of names)
			if (['"', "'", "`"].some((quote) => text.includes(quote + name + quote)))
				found.push(`${path}: ${name}`);
	}
	expect(files).toBeGreaterThan(0);
	expect(found).toEqual([]);
});
