import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import {
	type SeedanceProTextEvidence,
	seedanceProTextCandidate,
	seedanceProTextKey,
} from "../../../../src/lib/server/providers/poyo/seedance-pro-text";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { VideoQueueRow } from "../../../../src/lib/shared/media-catalog/queue-row";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import { queueProjection } from "../../queue";
import { rowSchemas, shippedRow } from "../../queue-build";
import { frameSourcePages } from "./frame-sources";
import { pinned } from "./row-sources";

const spec = "/api-manual/video-series/seedance-1.0-pro.json";
const page = "https://poyo.ai/models/seedance-1-pro/llms.txt";
const maker = "https://docs.byteplus.com/docs/en/modelark/model-pricing.md";

// BytePlus, 2026-12-21, 297–304. Bind both durations and the exact Pro
// heading that scopes them. The four distinct sizes alone lose that context.
export function seedanceProTextEvidence(): SeedanceProTextEvidence | undefined {
	const openapi = pinned.manifest?.[spec];
	const modelPage = pinned.pages?.[page]?.sha256;
	const sections = frameSourcePages().find(({ url }) => url === maker)?.quoted?.sections;
	const bound = frameBounds.find(
		({ model, tier }) => model === seedanceProTextKey.model && tier === "1080p",
	);
	if (!openapi || !modelPage || !sections || !bound) return;
	return { openapi, modelPage, bytePlus: sha256(canonicalJson({ url: maker, sections })), bound };
}

/** Opt in only after ordinary Queue eligibility. Never change the published projection. */
export function offlineSeedanceProText(row: DerivedRow) {
	const { model, operation, route } = seedanceProTextKey;
	if (
		row.model !== model ||
		row.media !== "video" ||
		row.route !== route ||
		row.spec !== spec ||
		!row.catalog ||
		!row.rest
	)
		return;
	const { catalog, rest } = rowSchemas(row);
	if (
		!rest?.schema ||
		sha256(canonicalJson(catalog.schema)) !== row.catalog ||
		sha256(canonicalJson(rest.schema)) !== row.rest
	)
		return;
	const held = queueProjection([row]).rows.find(({ key }) => key.operation === operation);
	const evidence = seedanceProTextEvidence();
	if (!held || !evidence) return;
	return seedanceProTextCandidate(shippedRow(held) as VideoQueueRow, evidence);
}
