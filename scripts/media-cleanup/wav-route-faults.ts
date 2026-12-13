import { type FileHandle, stat } from "node:fs/promises";
import { join } from "node:path";
import {
	type RuntimeInstallation,
	runtimeEntry,
} from "../../src/lib/server/db/runtime-installation";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { verifyImage } from "../../src/lib/server/services/gallery/verify-image";
import { acquirePreparation } from "../../src/lib/server/services/media-cleanup/preparation";
import type { ScratchPool } from "../../src/lib/server/services/media-staging/scratch";
import { orderedSetSave } from "../../src/lib/shared/gallery/image-set";
import { referencePng } from "../../tests/fixtures/reference-image";

export type ScratchCommand =
	| "stage-gallery"
	| "inspect-scratch"
	| "fail-next-write"
	| "hold-preparation"
	| "slow-next-write"
	| "clean-gallery";

export function wavRouteFaults(installation: RuntimeInstallation, scratch: ScratchPool) {
	const attempt = galleryStorage(installation).imageSetAttempt(
		crypto.randomUUID(),
		crypto.randomUUID(),
		orderedSetSave(3, ["image/png"], "8k"),
	);
	let failNext = false;
	let slowNext = false;
	let writes = 0;
	let partialBytes = 0;
	return {
		async writeStage(file: FileHandle, write: (file: FileHandle) => Promise<string>) {
			writes++;
			if (slowNext) {
				slowNext = false;
				await Bun.sleep(18_000);
			}
			if (failNext) {
				failNext = false;
				await file.writeFile(new Uint8Array(4));
				partialBytes = (await file.stat()).size;
				throw Object.assign(new Error("Fixture volume full."), { code: "ENOSPC" });
			}
			return write(file);
		},
		async command(command: ScratchCommand) {
			if (command === "fail-next-write") failNext = true;
			if (command === "slow-next-write") slowNext = true;
			if (command === "hold-preparation") {
				const slot = acquirePreparation(installation);
				setTimeout(() => slot.release(), 20_000).unref();
			}
			if (command === "stage-gallery") {
				const member = await attempt.stage(1, referencePng, await verifyImage(referencePng));
				const scratchDir = join(installation.directory, "scratch", "av");
				if ((await stat(scratchDir)).dev !== (await stat(member.staged)).dev)
					throw new Error("D9 Save and A/V scratch are on different volumes.");
			}
			if (command === "clean-gallery") await attempt.cleanup();
			return {
				used: scratch.used,
				preparing: Boolean(runtimeEntry(installation).preparation),
				receiving: Boolean(runtimeEntry(installation).sourceReceive),
				writes,
				partialBytes,
				galleryPath: attempt.staged()[0]?.staged ?? null,
			};
		},
	};
}

export type ScratchState = Awaited<ReturnType<ReturnType<typeof wavRouteFaults>["command"]>>;
