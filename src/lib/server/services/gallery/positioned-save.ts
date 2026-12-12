import { standardProfile } from "../../../shared/gallery/limits";
import { fitsCanvas } from "../../../shared/gallery/positioned-layers";
import type { PositionedEntry } from "../../providers/image-job";
import type { PositionedSave } from "../queue/positioned-contract";
import {
	DeliveryPolicyError,
	type downloadImage,
	EncodedImageTooLarge,
	type Transport,
} from "./download";
import type { createSlots } from "./slots";
import type { galleryStorage } from "./storage";
import {
	DamagedGalleryImage,
	UnsupportedGalleryImage,
	verifyPositionedImage,
} from "./verify-image";

export class PositionedLinksExpired extends Error {}

function checkReported(
	entry: PositionedEntry,
	image: Awaited<ReturnType<typeof verifyPositionedImage>>,
	size: number,
) {
	const formats =
		image.mime === "image/jpeg" ? ["jpg", "jpeg", "image/jpeg"] : ["png", "image/png"];
	if (
		(entry.size != null && entry.size !== size) ||
		(entry.contentType != null && entry.contentType !== image.mime) ||
		(entry.width != null && entry.width !== image.width) ||
		(entry.height != null && entry.height !== image.height) ||
		(entry.format != null &&
			(typeof entry.format !== "string" || !formats.includes(entry.format.toLowerCase())))
	)
		throw new UnsupportedGalleryImage();
}

export async function savePositioned(
	save: ReturnType<ReturnType<typeof galleryStorage>["positionedAttempt"]>,
	contract: PositionedSave,
	entries: readonly PositionedEntry[],
	{
		signal,
		transferImage,
		transport,
		verification,
		expired,
	}: {
		signal: AbortSignal;
		transferImage: typeof downloadImage;
		transport: Transport;
		verification: ReturnType<typeof createSlots>;
		expired: () => boolean;
	},
) {
	if (!entries.length || entries.length > contract.count) throw new UnsupportedGalleryImage();
	const checkCancelled = () => signal.throwIfAborted();
	let canvas: { width: number; height: number } | undefined;
	for (const [index, entry] of entries.entries()) {
		checkCancelled();
		if (entry.index !== index) throw new UnsupportedGalleryImage();
		if (index && (!canvas || !entry.box || !fitsCanvas(entry.box, canvas.width, canvas.height)))
			throw new UnsupportedGalleryImage();
		Bun.gc(true);
		// Expiry gates each download. Fully retrieved members can still be verified and saved.
		if (expired()) throw new PositionedLinksExpired();
		const image = await transferImage(entry.url, transport, signal, standardProfile).catch(
			(error: unknown) => {
				if (error instanceof DeliveryPolicyError || error instanceof EncodedImageTooLarge)
					throw new UnsupportedGalleryImage();
				throw error;
			},
		);
		checkCancelled();
		const requestedMime = index ? "image/png" : contract.base;
		const verified = await verification
			.run(signal, () => verifyPositionedImage(image, requestedMime, index !== 0))
			.catch((error: unknown) => {
				if (error instanceof DamagedGalleryImage) throw new UnsupportedGalleryImage();
				throw error;
			});
		checkCancelled();
		checkReported(entry, verified, image.length);
		canvas ??= verified;
		let omitted = entry.omitted;
		let ocr = contract.ocr ? entry.ocr : undefined;
		if (ocr) {
			const { width, height } = canvas;
			const lines = ocr.lines.filter(({ box }) => fitsCanvas(box, width, height));
			if (lines.length !== ocr.lines.length) omitted = true;
			ocr = ocr.text || lines.length ? { ...ocr, lines } : undefined;
		}
		await save.stage(image, { ...verified, mime: requestedMime }, index ? entry.box : null, {
			...(entry.name && { name: entry.name }),
			...(entry.description && { description: entry.description }),
			...(ocr && { ocr }),
			...(omitted && { omitted }),
		});
	}
	checkCancelled();
	return save.publish(checkCancelled);
}
