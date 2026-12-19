import { standardProfile } from "../../../shared/gallery/limits";
import { type Classification, currentDelivery, type LayerReport } from "../../db/gallery-original";
import type { ImageJob } from "../../db/image-job-store";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { setCaptureStore } from "../../db/set-capture";
import type { PositionedEntry } from "../../providers/image-job";
import type { PositionedSave } from "../queue/positioned-contract";
import { type CaptureBudget, captureOriginal } from "./capture";
import { DeliveryPolicyError, type Transport } from "./download";
import { checkMember, fileIdentity } from "./file-integrity";
import { imageRefusal } from "./image-refusal";
import { deliveryRevision, originalStorage } from "./original-storage";
import type { createSlots } from "./slots";
import {
	DamagedGalleryImage,
	UnsupportedGalleryImage,
	verifyPositionedImage,
} from "./verify-image";

export class PositionedLinksExpired extends Error {}

function edge(value: unknown) {
	return typeof value === "number" &&
		Number.isInteger(value) &&
		value > 0 &&
		value <= standardProfile.edge
		? value
		: null;
}

// The contract fixes the MIME type. Compare size and format now so the
// pending capture never has to store untrusted provider fields.
export function layerReport(entry: PositionedEntry, mime: string, size: number): LayerReport {
	const formats = mime === "image/jpeg" ? ["jpg", "jpeg", "image/jpeg"] : ["png", "image/png"];
	const width = edge(entry.width);
	const height = edge(entry.height);
	const mismatch =
		(entry.size != null && entry.size !== size) ||
		(entry.contentType != null && entry.contentType !== mime) ||
		(entry.width != null && width === null) ||
		(entry.height != null && height === null) ||
		(entry.format != null &&
			(typeof entry.format !== "string" || !formats.includes(entry.format.toLowerCase())));
	return { reported_width: width, reported_height: height, report_mismatch: mismatch ? 1 : 0 };
}

export function checkReported(report: LayerReport, image: { width: number; height: number }) {
	if (
		report.report_mismatch ||
		(report.reported_width !== null && report.reported_width !== image.width) ||
		(report.reported_height !== null && report.reported_height !== image.height)
	)
		throw new UnsupportedGalleryImage();
}

export type LayerCapture = {
	reviewed?: ImageJob;
	installation: RuntimeInstallation;
	limits: CaptureBudget;
	id: string;
	token: string;
	transferred: () => void;
};
type Original = Awaited<ReturnType<ReturnType<typeof originalStorage>["pending"]>>[number];

export async function captureLayers(
	capture: LayerCapture,
	contract: PositionedSave,
	entries: readonly PositionedEntry[],
	{
		signal,
		transport,
		expired,
	}: { signal: AbortSignal; transport: Transport; expired: (deadline?: number | null) => boolean },
) {
	const { installation, limits, id, token, reviewed } = capture;
	const originals = originalStorage(installation);
	const queue = setCaptureStore(installation);
	const previous = new Map((await originals.list(id)).map((row) => [row.position, row.revision]));
	// A recovery read, DNS lookup or redirect can outlast the original link.
	const stopped = reviewed
		? async () => {
				const current = await installation.use((db) => currentDelivery(db, reviewed, token));
				return !current || expired(current.deadline);
			}
		: async () => !(await queue.authorized(id, token, limits.bytes));
	for (const entry of entries) {
		const { index, url } = entry;
		if (!(await queue.authorized(id, token, limits.bytes))) return null;
		signal.throwIfAborted();
		if (expired()) throw new PositionedLinksExpired();
		const position = index + 1;
		const file = await captureOriginal(
			installation,
			{ kind: "image", url },
			transport,
			signal,
			limits,
			stopped,
		).catch((error) => {
			if (error instanceof DeliveryPolicyError) throw new UnsupportedGalleryImage();
			throw error;
		});
		const result = await originals.publish(
			{
				jobId: id,
				reviewed,
				attempt: token,
				position,
				kind: "image",
				report: layerReport(entry, index ? "image/png" : contract.base, file.size),
				previousRevision: previous.get(position),
			},
			file,
		);
		if (result === "fenced") return null;
	}
	capture.transferred();
	// Never assemble a composition from separate provider responses. A retry can
	// have private replacement candidates as well as still-exportable originals.
	const rows = await originals.written(id, token);
	if (rows.length !== entries.length || rows.some((r, i) => r.position !== i + 1)) return null;
	return rows;
}

export type VerifiedLayer = {
	image: Buffer;
	verified: Awaited<ReturnType<typeof verifyPositionedImage>>;
};
type Checked =
	| (VerifiedLayer & { classification: "verified" })
	| Exclude<Classification, { classification: "verified" }>;
async function checkLayer(
	contract: PositionedSave,
	row: Original,
	signal: AbortSignal,
	beforeDecode: () => Promise<void>,
): Promise<Checked & { signature?: string | null }> {
	if (row.size > standardProfile.bytes) return { classification: "unsupported", reason: "size" };
	Bun.gc(true);
	const checked = await checkMember(row.path, row, standardProfile.bytes, true, signal);
	if (!checked?.bytes) return { classification: "damaged", reason: "decode", signature: null };
	const image = checked.bytes;
	const signature = fileIdentity(checked.identity);
	await beforeDecode();
	try {
		const layer = row.position > 1;
		const verified = await verifyPositionedImage(image, layer ? "image/png" : contract.base, layer);
		checkReported(row, verified);
		return { classification: "verified", image, verified, signature };
	} catch (error) {
		return { ...imageRefusal(error, image), signature };
	}
}

/** Only a complete live delivery has placement and private OCR for staging. */
export async function classifyLayer(
	installation: RuntimeInstallation,
	contract: PositionedSave | null,
	row: Original,
	{
		signal,
		verification,
		reviewed,
	}: { signal: AbortSignal; verification: ReturnType<typeof createSlots>; reviewed?: ImageJob },
	stage?: (file: VerifiedLayer) => Promise<void>,
) {
	const attempt = stage ? row.writing_attempt : undefined;
	async function checkReview(db: Parameters<typeof currentDelivery>[0]) {
		if (reviewed && !(await currentDelivery(db, reviewed, attempt)))
			throw new Error("The layer claim changed during verification.");
	}
	// Keep the full-size buffer inside the permit, including the staging write.
	return verification.run(signal, async () => {
		const result: Awaited<ReturnType<typeof checkLayer>> =
			contract &&
			row.kind === "image" &&
			row.position <= contract.count &&
			(!reviewed ||
				row.revision === deliveryRevision(reviewed, row.writing_attempt, row.position, row.digest))
				? await checkLayer(contract, row, signal, async () => {
						if (reviewed) await installation.use(checkReview);
						signal.throwIfAborted();
					})
				: { classification: "unsupported", reason: "profile" };
		signal.throwIfAborted();
		const current = await originalStorage(installation).classify(
			row.revision,
			result,
			async (tx, _retained, signature) => {
				await checkReview(tx);
				signal.throwIfAborted();
				// Retry locally if the file changed or reappeared after the verification read.
				if (result.signature !== undefined && result.signature !== signature)
					throw new Error("The captured layer changed during verification.");
			},
		);
		if (!stage) return current;
		if (result.classification === "damaged") throw new DamagedGalleryImage();
		if (result.classification === "unsupported") throw new UnsupportedGalleryImage();
		if (current) await stage(result);
		return current;
	});
}
