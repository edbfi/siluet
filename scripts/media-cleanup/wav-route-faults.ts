import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type RuntimeInstallation,
	runtimeEntry,
} from "../../src/lib/server/db/runtime-installation";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { verifyImage } from "../../src/lib/server/services/gallery/verify-image";
import type { ScratchPool } from "../../src/lib/server/services/media-staging/scratch";
import { orderedSetSave } from "../../src/lib/shared/gallery/image-set";
import { referencePng } from "../../tests/fixtures/reference-image";

export type ScratchCommand =
	| "stage-gallery"
	| "inspect-scratch"
	| "fail-next-write"
	| "clean-gallery";

export function wavRouteFaults(installation: RuntimeInstallation, scratch: ScratchPool) {
	const attempt = galleryStorage(installation).imageSetAttempt(
		crypto.randomUUID(),
		crypto.randomUUID(),
		orderedSetSave(3, ["image/png"], "8k"),
	);
	let failNext = false;
	let writes = 0;
	let partialBytes = 0;
	return {
		async writeStage(path: string, bytes: Uint8Array) {
			writes++;
			const fault = failNext;
			failNext = false;
			await writeFile(path, fault ? bytes.subarray(0, 4) : bytes, { flag: "wx", mode: 0o600 });
			if (fault) {
				partialBytes = (await stat(path)).size;
				throw Object.assign(new Error("Fixture volume full."), { code: "ENOSPC" });
			}
		},
		async command(command: ScratchCommand) {
			if (command === "fail-next-write") failNext = true;
			if (command === "stage-gallery") {
				const member = await attempt.stage(1, referencePng, await verifyImage(referencePng));
				const scratchDir = join(installation.directory, "scratch", "image");
				if ((await stat(scratchDir)).dev !== (await stat(member.staged)).dev)
					throw new Error("D9 Save and W1 scratch are on different volumes.");
			}
			if (command === "clean-gallery") await attempt.cleanup();
			return {
				used: scratch.used,
				preparing: Boolean(runtimeEntry(installation).preparation),
				writes,
				partialBytes,
				galleryPath: attempt.staged()[0]?.staged ?? null,
			};
		},
	};
}

export type ScratchState = Awaited<ReturnType<ReturnType<typeof wavRouteFaults>["command"]>>;
