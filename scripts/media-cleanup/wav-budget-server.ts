import { providerStore } from "../../src/lib/server/db/provider-store";
import type { RuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import type { createGallery } from "../../src/lib/server/services/gallery/gallery";
import type { measureGalleryContention } from "../gallery/measure-save";
import type { ScratchCommand, ScratchState, wavRouteFaults } from "./wav-route-faults";

export type GalleryPaths = [png: string, adam7: string, saved: string];
type GalleryMeasurement = Awaited<ReturnType<typeof measureGalleryContention>>;
export type BudgetCommand = { paths: GalleryPaths } | "committed" | "stop" | ScratchCommand;
export type BudgetEvent =
	| { type: "verifying" }
	| { type: "scratch"; state: ScratchState }
	| { type: "error"; message: string }
	| { type: "measured"; pid: number; maxRSS: number; gallery?: GalleryMeasurement };

/** Installed only in the isolated budget build. IPC keeps the control path off the listener. */
export function attachWavBudget(
	installation: RuntimeInstallation,
	gallery: ReturnType<typeof createGallery>,
	faults: ReturnType<typeof wavRouteFaults> | undefined,
) {
	const send = (event: BudgetEvent) => process.send?.(event);
	const committed = Promise.withResolvers<string>();
	let workload: Promise<GalleryMeasurement> | undefined;
	const fail = (error: unknown) =>
		send({ type: "error", message: error instanceof Error ? error.message : String(error) });

	process.on("message", (command: BudgetCommand) => {
		if (command === "committed") {
			committed.resolve("prepared");
			void Promise.resolve(workload).then(
				(gallery) =>
					send({
						type: "measured",
						pid: process.pid,
						maxRSS: process.resourceUsage().maxRSS,
						gallery,
					}),
				fail,
			);
		} else if (typeof command === "object") {
			const paths = command.paths;
			workload = (async () => {
				const { measureGalleryContention } = await import("../gallery/measure-save");
				// Qualify with disk-backed fixture transfers and no provider requests.
				await providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
				return measureGalleryContention(installation, gallery, paths, () => {
					send({ type: "verifying" });
					return committed.promise;
				});
			})();
			void workload.catch(fail);
		} else if (faults && command !== "stop") {
			void faults.command(command).then((state) => send({ type: "scratch", state }), fail);
		}
	});
}
