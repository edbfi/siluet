// Only the disposable pair candidate imports this probe. Each request owns
// its waits, and only the first successfully published thumbnail records them.
import { writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { createSlots } from "../../src/lib/server/services/gallery/slots";
import { encodeThumbnail } from "../../src/lib/server/services/gallery/thumbnail";

type Slots = ReturnType<typeof createSlots>;
let recorded = false;

export function timePairThumbnail(
	id: string,
	revision: string,
	thumbnails: Slots,
	reads: Slots,
	verification: Slots,
) {
	const path = process.env.SILUET_PAIR_THUMBNAIL_TIMING;
	if (!path || recorded) return { thumbnails, reads, verification, encode: encodeThumbnail };
	if (!isAbsolute(path)) throw new Error("Expected an absolute thumbnail timing path.");

	const waits = { thumbnailWaitMs: 0, readWaitMs: 0, verificationWaitMs: 0 };
	function timed(slots: Slots, field: keyof typeof waits): Slots {
		return {
			...slots,
			run(signal, work) {
				const queued = performance.now();
				return slots.run(signal, () => {
					waits[field] = performance.now() - queued;
					return work();
				});
			},
		};
	}

	let generationMs = 0;
	return {
		thumbnails: timed(thumbnails, "thumbnailWaitMs"),
		reads: timed(reads, "readWaitMs"),
		verification: timed(verification, "verificationWaitMs"),
		async encode(...args: Parameters<typeof encodeThumbnail>) {
			const start = performance.now();
			const bytes = await encodeThumbnail(...args);
			generationMs = performance.now() - start;
			return bytes;
		},
		record(webpBytes: number) {
			if (recorded) return;
			const sample = { id, revision, ...waits, generationMs, webpBytes };
			writeFileSync(path, JSON.stringify(sample), { flag: "wx", mode: 0o600 });
			recorded = true;
		},
	};
}
