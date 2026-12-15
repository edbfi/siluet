import { createHash } from "node:crypto";
import { standardProfile } from "../../../shared/gallery/limits";
import {
	layerMetadataBytes,
	layerOperation,
	poyoLayerKey,
	qualifiedLayerMembers,
} from "../../../shared/gallery/positioned-layers";
import type { ImageTemplate } from "../../../shared/image-studio/derived-request";
import { poyoImageUrl } from "../../../shared/image-studio/poyo-derived";
import { isRecord } from "../../providers/connection-check";
import { maxImageResponseBytes } from "../../providers/image-job";
import { poyoLayerContractDigest } from "../../providers/poyo/layer-admission";
import { poyoLayerEvidence } from "../../providers/poyo/layer-evidence";
import { poyoLayerOcrStatusBytes } from "../../providers/poyo/layers";

const digest = createHash("sha256").update(JSON.stringify(poyoLayerEvidence)).digest("hex");
const limits = {
	bytes: standardProfile.bytes,
	pixels: standardProfile.pixels,
	edge: standardProfile.edge,
	headersMs: standardProfile.headersMs,
	totalMs: standardProfile.totalMs,
	verifySeconds: standardProfile.verifySeconds,
	metadataBytes: layerMetadataBytes,
	statusBytes: maxImageResponseBytes,
};

const ocrLimits = { ...limits, statusBytes: poyoLayerOcrStatusBytes };

export function positionedContract(count: number, base: "image/png" | "image/jpeg", ocr: boolean) {
	if (!Number.isInteger(count) || count < 2 || count > qualifiedLayerMembers)
		throw new Error("Unsupported positioned layer count.");
	return {
		v: 1,
		operationKey: poyoLayerKey,
		adapter: "poyo-positioned-v1",
		statusRoute: "GET /api/generate/status/{task_id}",
		evidence: digest,
		rowDigest: poyoLayerContractDigest,
		save: {
			version: 1,
			kind: "positioned-layers",
			count,
			base,
			ocr,
			limits: ocr ? ocrLimits : limits,
		},
	} as const;
}

export type PositionedSave = ReturnType<typeof positionedContract>["save"];

export function contractPositionedSave(
	contract: string | null,
	job: { provider: string; model: string; operation: string | null },
): PositionedSave | null {
	if (
		!contract ||
		job.provider !== poyoLayerKey.provider ||
		job.model !== poyoLayerKey.model ||
		job.operation !== layerOperation
	)
		return null;
	try {
		const parsed: unknown = JSON.parse(contract);
		if (!isRecord(parsed) || !isRecord(parsed.save)) return null;
		const { count, base, ocr } = parsed.save;
		if (
			typeof count !== "number" ||
			(base !== "image/png" && base !== "image/jpeg") ||
			typeof ocr !== "boolean"
		)
			return null;
		const expected = positionedContract(count, base, ocr);
		const validDigest = (value: unknown) =>
			typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
		if (!validDigest(parsed.evidence) || !validDigest(parsed.rowDigest)) return null;
		// A versioned contract keeps its original source pins after a re-pin.
		// Earlier OCR requests used the ordinary response bound. Keep it on every read.
		const save =
			ocr &&
			isRecord(parsed.save.limits) &&
			parsed.save.limits.statusBytes === maxImageResponseBytes
				? { ...expected.save, limits }
				: expected.save;
		const stored = { ...expected, save, evidence: parsed.evidence, rowDigest: parsed.rowDigest };
		return JSON.stringify(parsed) === JSON.stringify(stored) ? save : null;
	} catch {
		return null;
	}
}

/** The canonical Poyo request binds the layer cap, OCR and the base format to its Save policy. */
export function positionedContractFor(request: ImageTemplate) {
	if (request.url !== poyoImageUrl || request.body.model !== poyoLayerKey.model) return null;
	const { max_images, output_format, text_recognition } = request.body.input;
	if (
		typeof max_images !== "number" ||
		(output_format !== "png" && output_format !== "jpeg") ||
		typeof text_recognition !== "boolean"
	)
		throw new Error("Invalid positioned layer contract.");
	return positionedContract(
		max_images,
		output_format === "png" ? "image/png" : "image/jpeg",
		text_recognition,
	);
}
