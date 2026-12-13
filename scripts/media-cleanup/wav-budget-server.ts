import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { providerStore } from "../../src/lib/server/db/provider-store";
import {
	type RuntimeInstallation,
	runtimeEntry,
} from "../../src/lib/server/db/runtime-installation";
import type { createGallery } from "../../src/lib/server/services/gallery/gallery";
import { createMediaPreparation } from "../../src/lib/server/services/media-cleanup/preparation";
import type { FileStages, StageOptions } from "../../src/lib/server/services/media-staging/stages";
import type { measureGalleryContention } from "../gallery/measure-save";
import { wavDispatchWorkload } from "./wav-dispatch-workload";
import type { ScratchCommand, ScratchState, wavRouteFaults } from "./wav-route-faults";

export type GalleryPaths = [png: string, adam7: string, saved: string];
type GalleryMeasurement = Awaited<ReturnType<typeof measureGalleryContention>>;
export type BudgetCommand =
	| { paths: GalleryPaths }
	| { image: string }
	| "committed"
	| "prepare-with-receive"
	| ScratchCommand;
export type BudgetEvent =
	| { type: "verifying" }
	| { type: "preparing" }
	| { type: "scratch"; state: ScratchState }
	| { type: "error"; message: string }
	| {
			type: "measured";
			pid: number;
			maxRSS: number;
			gallery?: GalleryMeasurement;
			imageElapsedMs?: number;
			dispatchOverlapBytes?: number;
	  };

/** Installed only in the isolated budget build. IPC keeps the control path off the listener. */
export function createWavBudget(
	installation: RuntimeInstallation,
	faults: ReturnType<typeof wavRouteFaults> | undefined,
) {
	let overlap: ((write: () => Promise<string>) => Promise<string>) | undefined;
	const writeStreamed: NonNullable<StageOptions["writeStreamed"]> = async (file, write) => {
		const next = overlap;
		if (next) {
			overlap = undefined;
			return next(() => write(file));
		}
		return faults ? faults.writeStage(file, write) : write(file);
	};
	return { writeStreamed, attach };

	async function receivingBytes() {
		if (!runtimeEntry(installation).sourceReceive) return false;
		const directory = join(installation.directory, "scratch", "source");
		const files = await readdir(directory);
		// The first source is still borrowed by the preparation. Wait for the
		// second receiver to actually have written some bytes beside it.
		return (
			files.length === 2 &&
			(await Promise.all(files.map((file) => stat(join(directory, file))))).every(
				({ size }) => size > 0,
			)
		);
	}

	function attach(gallery: ReturnType<typeof createGallery>, stages: FileStages) {
		const send = (event: BudgetEvent) => process.send?.(event);
		const committed = Promise.withResolvers<string>();
		let workload: Promise<GalleryMeasurement> | undefined;
		let dispatchOverlapBytes: number | undefined;
		const concurrentReceive = Promise.withResolvers<void>();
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
							dispatchOverlapBytes,
						}),
					fail,
				);
			} else if (command === "prepare-with-receive") {
				concurrentReceive.resolve();
			} else if (typeof command === "object" && "image" in command) {
				void imageWithDispatch(installation, stages, command.image).then(
					(measured) =>
						send({
							type: "measured",
							pid: process.pid,
							maxRSS: process.resourceUsage().maxRSS,
							...measured,
						}),
					fail,
				);
			} else if (typeof command === "object") {
				const paths = command.paths;
				workload = (async () => {
					const { measureGalleryContention } = await import("../gallery/measure-save");
					// Qualify with disk-backed fixture transfers and no provider requests.
					await providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
					const dispatch = await wavDispatchWorkload(stages);
					try {
						return await measureGalleryContention(
							installation,
							gallery,
							paths,
							() => {
								overlap = async (write) => {
									send({ type: "preparing" });
									await concurrentReceive.promise;
									for (let tries = 0; !(await receivingBytes()); tries++) {
										if (tries === 100)
											throw new Error("The second receive did not overlap streamed preparation.");
										await Bun.sleep(5);
									}
									const measured = await dispatch.during(write);
									dispatchOverlapBytes = measured.dispatchOverlapBytes;
									return measured.value;
								};
								send({ type: "verifying" });
								return committed.promise;
							},
							{ synchronize: true },
						);
					} finally {
						await dispatch.release();
					}
				})();
				void workload.catch(fail);
			} else if (faults) {
				void faults.command(command).then((state) => send({ type: "scratch", state }), fail);
			}
		});
	}
}

async function imageWithDispatch(
	installation: RuntimeInstallation,
	stages: FileStages,
	path: string,
) {
	const dispatch = await wavDispatchWorkload(stages);
	const scope = { owner: "fixture", session: "fixture", draft: crypto.randomUUID() };
	const prepare = createMediaPreparation(installation);
	try {
		Bun.gc(true);
		const start = performance.now();
		const { value: stage, dispatchOverlapBytes } = await dispatch.during(() =>
			prepare(Bun.file(path).stream(), new AbortController().signal, (media, stop) =>
				stages.put(scope, media, stop),
			),
		);
		if (stage.mime !== "image/png" || stage.transform !== "none")
			throw new Error("The image fixture did not stage a cleaned PNG.");
		return { imageElapsedMs: performance.now() - start, dispatchOverlapBytes };
	} finally {
		await stages.discardDraft(scope);
		await dispatch.release();
	}
}
