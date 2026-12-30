import type { Provider } from "#lib/core/contract.ts";
import { type ModelSpec, modelKey } from "#lib/core/model.ts";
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
			const text = plain(
				`${spec.title} ${spec.id} ${operationName(spec.operation)} ${provider.name}`,
			);
			if (!words.every((word) => text.includes(word))) continue;
			const key = familyKey(spec);
			const title = names.get(modelKey(spec))?.family ?? spec.title;
			const group = groups.get(key) ?? { key, title, specs: [] };
			group.specs.push(spec);
			groups.set(key, group);
		}
		const sorted = [...groups.values()].sort((a, b) =>
			a.title.localeCompare(b.title, "en", { numeric: true }),
		);
		return sorted.length ? [{ provider, groups: sorted }] : [];
	});
}
