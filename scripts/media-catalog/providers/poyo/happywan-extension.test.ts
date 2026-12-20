import { expect, test } from "bun:test";
import { happyWanExtension } from "../../../../src/lib/server/services/queue/happywan-extension";
import catalog from "../../sources/poyo-695a325.json";
import record from "../../sources/sources.json";
import { poyoExtensionEvidence } from "./happywan-extension";
import { pinned } from "./row-sources";

for (const model of ["happywan", "happywan-prime"] as const) {
	test(`${model} binds the extension to its own sources and accounts for every input field`, () => {
		const evidence = poyoExtensionEvidence(model);
		if (!evidence) throw Error("Missing extension evidence");
		const key = {
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "video-extension",
		} as const;
		expect(evidence.key).toEqual(key);
		expect(evidence.countNote.key).toEqual(key);
		expect(evidence.recoveryNote.key).toEqual(key);
		expect(evidence.save).toEqual({ seconds: 45, basis: "provider" });
		expect(evidence.qualification.representative).toEqual({ ...key, model: "happywan" });
		const built = happyWanExtension(key, {
			duration: 2,
			resolution: "480p",
			direction: "before",
			audio: false,
			prompt: "Snow falls.",
			frames: [{ role: "reference_video", url: "https://media.example.org/clip.mov" }],
		});
		if (!built || !("input" in built.body)) throw Error("Missing request");
		const { input } = built.body;
		expect(input).toMatchObject(evidence.fixed);
		const row = catalog.entries.find((entry) => entry.model_id === model);
		if (!row) throw Error("Missing catalog model");
		for (const schema of [row.input_schema, pinned.schemas[pinned.models[model].input]]) {
			expect(schema.additionalProperties).toBe(false);
			expect([...Object.keys(input), ...evidence.omitted].sort()).toEqual(
				Object.keys(schema.properties ?? {}).sort(),
			);
		}
	});
}

test("hold extension on a missing or crossed Poyo source even when the schema is unchanged", () => {
	const model = "happywan-prime";
	const evidence = poyoExtensionEvidence(model);
	if (!evidence) throw Error("Missing extension evidence");
	expect(poyoExtensionEvidence("happywan-beta")).toBeNull();
	const api = pinned.models[model];
	expect(
		poyoExtensionEvidence(model, {
			...pinned,
			models: { ...pinned.models, [model]: { ...api, spec: "/other.json" } },
		}),
	).toBeNull();
	expect(poyoExtensionEvidence(model, { ...pinned, manifest: {} })).toBeNull();
	expect(poyoExtensionEvidence(model, { ...pinned, schemas: {} })).toBeNull();
	for (const source of [
		evidence.sources.manual,
		evidence.sources.modelPage,
		evidence.sources.status,
	]) {
		const pages = { ...pinned.pages };
		delete pages[source.url];
		expect(poyoExtensionEvidence(model, { ...pinned, pages })).toBeNull();
	}
});

test("the watched Poyo catalog and OpenAPI index must keep their reviewed locations", () => {
	const { upstream } = record.catalog;
	const { index } = record.openapi;
	try {
		record.catalog.upstream = upstream.replace("PoyoAPI", "other");
		expect(poyoExtensionEvidence("happywan")).toBeNull();
		record.catalog.upstream = upstream;
		record.openapi.index = "https://example.org/llms.txt";
		expect(poyoExtensionEvidence("happywan-prime")).toBeNull();
	} finally {
		record.catalog.upstream = upstream;
		record.openapi.index = index;
	}
});
