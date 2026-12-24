import type { Installation } from "../../db/installation";
import { type FinishRemoval, seedanceRemoval } from "../../db/pair-removal";
import { isRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { currentPairFile } from "./pair-detail";

type Selection = { position: number; revision: string; finish: FinishRemoval };

/** Direct fixture only. Storage-only fences and reopened installations own no files here. */
export function seedanceJointRemoval(
	installation: Installation,
	enabled: () => boolean,
	discard: (id: string) => void,
	capturing: (id: string) => boolean,
) {
	const entry = isRuntimeInstallation(installation) ? runtimeEntry(installation) : undefined;
	const fence = seedanceRemoval(installation);
	const pending = new Map<string, Selection>();
	const clear = () => pending.clear();
	entry?.closing.signal.addEventListener("abort", clear, { once: true });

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
			entry.pairRemovals.add(id);
			try {
				if (mode === "remove-both") {
					const result = await fence(
						id,
						position,
						revision,
						live,
						() => {
							for (const reader of [...(entry.pairReaders.get(id) ?? [])]) reader.abort();
						},
						(finish) => {
							pending.set(id, { position, revision, finish });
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
				const result = await selection.finish(() => pending.get(id) === selection && live());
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
