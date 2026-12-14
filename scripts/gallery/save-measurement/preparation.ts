import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import { qwenWebpProfile } from "../../../src/lib/shared/image-studio/local-webp";
import type { Modules } from "./runtime";

/** Prepare `path` through the D7 cleanup slot, as a staged reference upload would. */
export async function prepare(modules: Modules, installation: RuntimeInstallation, path: string) {
	const prepareMedia = modules.createMediaPreparation(installation);
	const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
	return prepareMedia(bytes, new AbortController().signal, async () => "prepared");
}

export type StagedInput = { enabled: boolean; gif?: true };

/** Set up the stage before timing preparation or opening the Gallery reads. */
export async function createStagedPreparation(
	modules: Modules,
	installation: RuntimeInstallation,
	{ enabled, gif }: StagedInput,
) {
	const [{ createScratchPool }, { createStages }] = await Promise.all([
		import("../../../src/lib/server/services/media-staging/scratch"),
		import("../../../src/lib/server/services/media-staging/stages"),
	]);
	const scratch = createScratchPool(installation);
	await scratch.reclaim();
	const stages = createStages(await scratch.scope("image"));
	const scope = { owner: "fixture", session: "fixture", draft: crypto.randomUUID() };
	const prepareMedia = modules.createMediaPreparation(installation, {
		readCleaning: async () => ({ enabled, revision: 0 }),
	});
	return {
		async prepare(path: string) {
			const stage = await prepareMedia(
				Bun.file(path).stream(),
				new AbortController().signal,
				(media, stop) => stages.put(scope, media, stop),
				undefined,
				gif ? undefined : qwenWebpProfile,
			);
			if (
				stage.mime !== (gif ? "image/gif" : "image/webp") ||
				stage.transform !== (enabled ? "none" : "original") ||
				scratch.used !== stage.size
			)
				throw new Error("Preparation produced an unexpected stage.");
			if (gif) {
				await stages.discardDraft(scope);
				if (scratch.used !== 0) throw new Error("GIF stage retained a scratch reservation.");
			}
			return "prepared";
		},
		async close() {
			await stages.close();
			if (scratch.used !== 0) throw new Error("Preparation left a scratch reservation.");
		},
	};
}

export type StagedPreparation = Awaited<ReturnType<typeof createStagedPreparation>>;
