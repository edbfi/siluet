import type { SetPosition } from "../../../shared/gallery/image-set";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import type { RecordEvent } from "../diagnostics/recorder";
import type { OpenedImage } from "./image-response";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";

/** Image buffers the Gallery route holds at once, from read to the end of each response (D5). */
const imageReads = 2;

/** The owner's view of the local Gallery. Automatic Save (auto-save.ts) publishes into it. */
export function createGallery(
	installation: RuntimeInstallation,
	{
		record,
		onRemovalCommitted,
	}: {
		record?: RecordEvent;
		onRemovalCommitted?: (id: string) => Promise<void>;
	} = {},
) {
	const storage = galleryStorage(installation, record);
	const reads = createSlots(imageReads);
	return {
		/** Startup: finish interrupted removal, drop unindexed files and leftover video scratch. */
		recover: storage.recover,
		openVideo: storage.openVideo,
		get: storage.get,
		series: storage.series,
		list: storage.list,
		headImage(id: string, signal = new AbortController().signal, position?: SetPosition) {
			return storage.headImage(id, (work) => reads.run(signal, work), signal, position);
		},
		/**
		 * Read a saved image under one of the route's permits, waiting for one unless `signal`
		 * aborts; a request that aborts before or during the read releases its permit. The caller
		 * releases it once the response is done with the bytes.
		 */
		async openImage(
			id: string,
			signal: AbortSignal,
			position?: SetPosition,
		): Promise<OpenedImage | null> {
			const release = await reads.take(signal);
			try {
				signal.throwIfAborted();
				const image = await storage.read(id, signal, position);
				signal.throwIfAborted();
				if (image) return { ...image, size: image.bytes.length, release };
			} catch (error) {
				release();
				// An aborted read rejects with the request's own reason.
				signal.throwIfAborted();
				throw error;
			}
			release();
			return null;
		},
		remove: (id: string) => storage.remove(id, onRemovalCommitted),
	};
}
