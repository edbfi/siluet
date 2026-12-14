import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { poyoLayerRow } from "../../../shared/media-catalog/poyo-layer";
import { type QueueKey, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { poyoLayerEvidence } from "./layer-evidence";
import schemas from "./layer-schemas.json";

export const poyoLayerContractDigest = createHash("sha256")
	.update(canonicalJson({ row: poyoLayerRow, schemas, evidence: poyoLayerEvidence }))
	.digest("hex");

export function poyoLayerAdmission(key: QueueKey) {
	return sameQueueKey(poyoLayerRow.key, key)
		? { schemas, contract: poyoLayerContractDigest }
		: null;
}
