import type { Installation } from "../../db/installation";
import { seedanceRemoval } from "../../db/pair-removal";
import { isRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { currentPairFile } from "./pair-detail";
import { pairUnlinker } from "./pair-retirement";

type Selection = { position: number; revision: string; raw: string };

/** Direct fixture only. Storage-only fences and reopened installations own no files here. */
export function seedanceJointRemoval(
	installation: Installation,
	enabled: () => boolean,
	discard: (id: string) => void,
	capturing: (id: string) => boolean,
) {
	const entry = isRuntimeInstallation(installation) ? runtimeEntry(installation) : undefined;
	if (entry) entry.seedanceTrackers = entry.seedanceTrackers ? "multiple" : "single";
	const pending = new Map<string, Selection>();
	const clear = () => pending.clear();
	entry?.closing.signal.addEventListener("abort", clear, { once: true });
	const unlink = pairUnlinker(installation.directory, "seedance");

	function remove(gallery: boolean) {
		return async (
			id: string,
			position: number,
			revision: string,
			mode: "remove-both" | "retry",
			signal: AbortSignal,
		): Promise<"refused" | "pending" | "complete"> => {
			const live = () =>
				entry?.seedanceTrackers === "single" &&
				!entry.closing.signal.aborted &&
				!signal.aborted &&
				enabled() &&
				!capturing(id);
			if (!entry || !(signal instanceof AbortSignal) || !live() || entry.pairRemovals.has(id))
				return "refused";
			const records = seedanceRemoval(installation, live);
			entry.pairRemovals.add(id);
			try {
				if (mode === "remove-both") {
					const result = await records.fence(
						id,
						position,
						revision,
						() => {
							for (const reader of [...(entry.pairReaders.get(id) ?? [])]) reader.abort();
						},
						(raw) => {
							pending.set(id, { position, revision, raw });
							discard(id);
						},
						gallery ? (file) => currentPairFile(installation, file) : undefined,
					);
					if (result !== "committed") return result;
				} else if (mode !== "retry" || gallery) return "refused";
				// Closing the tracker can forget the selection after the fence committed.
				const selection = pending.get(id);
				if (!selection || selection.position !== position || selection.revision !== revision)
					return mode === "remove-both" ? "pending" : "refused";
				if (!live()) return "pending";
				const result = await records.finish(id, selection.raw, (files) => unlink(files, live));
				if (result === "complete") {
					pending.delete(id);
					return "complete";
				}
				if (mode === "retry" && result === "quarantined") return "refused";
				return "pending";
			} finally {
				entry.pairRemovals.delete(id);
			}
		};
	}
	return { jobs: remove(false), gallery: remove(true), clear };
}
