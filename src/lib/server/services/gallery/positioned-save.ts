import { standardProfile } from "../../../shared/gallery/limits";
import { fitsCanvas } from "../../../shared/gallery/positioned-layers";
import type { PositionedEntry } from "../../providers/image-job";
import { reserveDisk } from "../media-staging/disk-space";
import type { PositionedSave } from "../queue/positioned-contract";
import {
	DeliveryPolicyError,
	type downloadImage,
	EncodedImageTooLarge,
	type Transport,
} from "./download";
import {
	captureLayers,
	checkReported,
	classifyLayer,
	type LayerCapture,
	layerReport,
	PositionedLinksExpired,
	type VerifiedLayer,
} from "./positioned-capture";
import type { createSlots } from "./slots";
import type { galleryStorage } from "./storage";
import {
	DamagedGalleryImage,
	UnsupportedGalleryImage,
	verifyPositionedImage,
} from "./verify-image";

type Attempt = ReturnType<ReturnType<typeof galleryStorage>["positionedAttempt"]>;
type Options = {
	signal: AbortSignal;
	transferImage: typeof downloadImage;
	stopped: () => Promise<boolean>;
	transport: Transport;
	verification: ReturnType<typeof createSlots>;
	expired: (deadline?: number | null) => boolean;
	capture?: LayerCapture;
};

async function download(
	entry: PositionedEntry,
	contract: PositionedSave,
	{ signal, transport, transferImage, verification, expired, stopped }: Options,
) {
	Bun.gc(true);
	if (expired()) throw new PositionedLinksExpired();
	const image = await transferImage(
		entry.url,
		transport,
		signal,
		standardProfile,
		undefined,
		stopped,
	).catch((error: unknown) => {
		if (error instanceof DeliveryPolicyError || error instanceof EncodedImageTooLarge)
			throw new UnsupportedGalleryImage();
		throw error;
	});
	signal.throwIfAborted();
	const verified = await verification
		.run(signal, () =>
			verifyPositionedImage(image, entry.index ? "image/png" : contract.base, entry.index !== 0),
		)
		.catch((error: unknown) => {
			if (error instanceof DamagedGalleryImage) throw new UnsupportedGalleryImage();
			throw error;
		});
	checkReported(layerReport(entry, verified.mime, image.length), verified);
	return { image, verified };
}

export async function savePositioned(
	save: Attempt,
	contract: PositionedSave,
	entries: readonly PositionedEntry[],
	options: Options,
) {
	if (
		!entries.length ||
		entries.length > contract.count ||
		entries.some((entry, index) => entry.index !== index || (index > 0 && !entry.box))
	)
		throw new UnsupportedGalleryImage();
	const { signal, capture } = options;
	const rows = capture && (await captureLayers(capture, contract, entries, options));
	if (rows === null) return "fenced" as const;
	const checkCancelled = () => signal.throwIfAborted();
	let canvas: { width: number; height: number } | undefined;
	for (const [index, entry] of entries.entries()) {
		checkCancelled();
		if (index && (!canvas || !entry.box || !fitsCanvas(entry.box, canvas.width, canvas.height)))
			throw new UnsupportedGalleryImage();
		const stage = async ({ image, verified }: VerifiedLayer) => {
			checkCancelled();
			const requestedMime = index ? "image/png" : contract.base;
			canvas ??= verified;
			let omitted = entry.omitted;
			let ocr = contract.ocr ? entry.ocr : undefined;
			if (ocr) {
				const { width, height } = canvas;
				const lines = ocr.lines.filter(({ box }) => fitsCanvas(box, width, height));
				if (lines.length !== ocr.lines.length) omitted = true;
				ocr = ocr.text || lines.length ? { ...ocr, lines } : undefined;
			}
			using _disk =
				capture && reserveDisk(capture.installation, capture.installation.directory, image.length);
			await save.stage(image, { ...verified, mime: requestedMime }, index ? entry.box : null, {
				...(entry.name && { name: entry.name }),
				...(entry.description && { description: entry.description }),
				...(ocr && { ocr }),
				...(omitted && { omitted }),
			});
		};
		if (capture && rows) {
			if (
				!(await classifyLayer(
					capture.installation,
					contract,
					rows[index],
					{ ...options, reviewed: capture.reviewed },
					stage,
				))
			)
				return "fenced" as const;
		} else await stage(await download(entry, contract, options));
	}
	checkCancelled();
	using _metadata =
		capture &&
		reserveDisk(
			capture.installation,
			capture.installation.directory,
			contract.limits.metadataBytes,
		);
	return await save.publish(checkCancelled);
}
