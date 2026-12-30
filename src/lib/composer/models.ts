import type { Provider } from "#lib/core/contract.ts";
import { type Field, readForm } from "#lib/core/form/fields.ts";
import { type MediaKind, mediaKinds } from "#lib/core/form/media.ts";
import { type ModelSpec, modelKey, reservedFor } from "#lib/core/model.ts";
import { familyKey, namesOf, operationName } from "#lib/core/model-names.ts";

type ModelGroup = {
	key: string;
	title: string;
	/** One entry for each operation, in the order of the catalog. */
	specs: ModelSpec[];
};

/** Lower case with every separator as one space, so `gen 2` finds `Gen-2`. */
const plain = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ")} `;

/** The models of each provider by title, with their operations, that contain every searched word. */
export function groupModels(models: ModelSpec[], providers: Provider[], query = "") {
	const words = plain(query).split(" ").filter(Boolean);
	const names = namesOf(models);
	return providers.flatMap((provider) => {
		const groups = new Map<string, ModelGroup>();
		for (const spec of models) {
			if (spec.provider !== provider.id) continue;
			const { title, id, maker = "", operation } = spec;
			const text = plain(`${title} ${id} ${maker} ${operationName(operation)} ${provider.name}`);
			if (!words.every((word) => text.includes(word))) continue;
			const key = familyKey(spec);
			const family = names.get(modelKey(spec))?.family ?? title;
			const group = groups.get(key) ?? { key, title: family, specs: [] };
			group.specs.push(spec);
			groups.set(key, group);
		}
		const sorted = [...groups.values()].sort((a, b) =>
			a.title.localeCompare(b.title, "en", { numeric: true }),
		);
		return sorted.length ? [{ provider, groups: sorted }] : [];
	});
}

/** The kinds of file that a model takes beside its prompt, such as `Takes images and audio`. */
export function takes(spec: ModelSpec, reservedFields?: string[]) {
	const found = new Set(kindsIn(readForm(spec.input, reservedFor(spec, reservedFields))));
	const words = mediaKinds.filter((kind) => found.has(kind)).map((kind) => plural[kind]);
	return words.length ? `Takes ${new Intl.ListFormat("en-GB").format(words)}` : undefined;
}
const plural: Record<MediaKind, string> = { image: "images", video: "video", audio: "audio" };

function kindsIn(fields: Field[]): MediaKind[] {
	return fields.flatMap(({ control }) => {
		switch (control.kind) {
			case "media":
				// A field that takes any file does not say what the model does with it.
				return control.accepts.length < mediaKinds.length ? control.accepts : [];
			case "list":
				return kindsIn([control.item]);
			case "group":
				return kindsIn(control.fields);
			case "forms":
				return kindsIn(control.forms);
			default:
				return [];
		}
	});
}
