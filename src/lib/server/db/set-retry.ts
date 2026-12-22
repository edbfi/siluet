import { type SQL, sql } from "drizzle-orm";
import { poyoResultWindowMs, resultWindowMs } from "../services/jobs/result-window";
import {
	pairIntentMarker,
	pairRemovalMarker,
	pairRemovedMarker,
} from "../services/queue/contracts/contract-marker";
import {
	originalLayerPrefix,
	originalSetPrefix,
} from "../services/queue/contracts/original-set-binding";
import {
	activeSeedanceStamp,
	checkBuildStamp,
	invalidTrialNumber,
	pairBindingPrefix,
	pairMarker,
	type SharedVersion,
	sharedBindingPrefix,
	sharedIssuerMarker,
	sharedSingleMarker,
	sharedSinglePrefix,
} from "../services/queue/contracts/shared-video-binding";

// Keep in step with linksExpireAt (covered by Retry missing positions tests).
export const linksEnd = sql`COALESCE(image_job.expires_at, CASE WHEN image_job.provider='poyo'
	THEN COALESCE(image_job.submission_recorded_at,image_job.created_at)+${poyoResultWindowMs} END)`;
export const liveLinks = (now: number) => sql`(${linksEnd} IS NULL OR ${linksEnd}>${now})`;

// Match the reserved UUIDv5, UUIDv7 and UUIDv8 namespaces in hasOriginalClaim, including the RFC 9562 variant.
const hex = "[0-9a-f]";
const reservedId = `${hex.repeat(8)}-${hex.repeat(4)}-[578]${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`;

export const productionId = sql`(image_job.id GLOB ${reservedId} AND instr(image_job.id,char(0))=0)`;

export const sharedOriginal = sql`(${productionId} AND substr(image_job.id,15,1)='7')`;

const sharedProfile = (
	version: SharedVersion,
) => sql`(CASE WHEN image_job.binding GLOB ${sharedSinglePrefix(version) + hex.repeat(64)}
	AND instr(image_job.binding,char(0))=0 AND instr(image_job.contract,char(0))=0
	AND json_valid(image_job.contract) THEN
		json_extract(image_job.contract,'$.delivery.version') IS ${version}
		AND json_extract(image_job.contract,'$.delivery.issuer') IS 'shared-original'
		AND json_extract(image_job.contract,'$.delivery.kind') IS 'single-video'
	ELSE 0 END)`;

// Warning only. A damaged signature still matches, so this must never permit work.
export const pairClaimShape = sql`(${sharedOriginal} AND image_job.model='happywan' AND image_job.operation='text-to-video'
	AND image_job.video_terms IS NOT NULL AND image_job.business_id IS NULL AND CASE WHEN image_job.binding GLOB ${`${pairBindingPrefix}v1:${hex.repeat(64)}`}
	AND instr(image_job.binding,char(0))=0 AND instr(image_job.contract,char(0))=0
	AND json_valid(image_job.contract) THEN
		json_extract(image_job.contract,'$.delivery.issuer') IS 'shared-original'
		AND json_extract(image_job.contract,'$.delivery.kind') IS 'video-and-last-frame'
		AND json_type(image_job.contract,'$.delivery.version')='integer'
		AND json_extract(image_job.contract,'$.delivery.version') IN (1,2)
	ELSE 0 END)`;

/** A pair member `m` without a limit of its own keeps its job's result window. */
export const pairMemberInTime = (time: number | SQL) =>
	sql`COALESCE(json_extract(m.details,'$.retryUntil')>${time},1)`;

export const pairStoragePresent = sql`(EXISTS (SELECT 1 FROM gallery_pair_member WHERE job_id=image_job.id)
 OR EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=image_job.id AND media_position>0))`;

// Check raw fields before parsing. Duplicate JSON keys can otherwise hide a
// pair marker from one of the two readers. Even one surviving member
// rules out ordinary work if the binding and contract were both lost.
const outcomePresent = (
	key: string,
	marker: RegExp,
) => sql`(CASE WHEN instr(image_job.save_outcome,${key}) OR instr(image_job.save_outcome,'\\u')
 THEN regexp(${marker.source},image_job.save_outcome) ELSE 0 END)`;
const pairIntentPresent = outcomePresent("pairIntent", pairIntentMarker);
export const pairRemovalPresent = outcomePresent("pairRemoval", pairRemovalMarker);
const pairRemovedPresent = outcomePresent("pairRemoved", pairRemovedMarker);
export const pairRemovalState = sql`(${pairRemovalPresent} OR ${pairRemovedPresent})`;
export const pairOutcomePresent = sql`(${pairIntentPresent} OR ${pairRemovalState})`;
export const pairMarkerPresent = sql`(${pairOutcomePresent} OR coalesce(instr(image_job.binding,${pairBindingPrefix}),0)=1 OR CASE WHEN instr(image_job.contract,'video-and-last-frame') OR instr(image_job.contract,'\\u')
	THEN regexp(${pairMarker.source},image_job.contract) ELSE 0 END
	OR ${pairStoragePresent})`;
const misplaced = sql`(coalesce(instr(image_job.binding,${sharedBindingPrefix}),0)=1
	OR CASE WHEN instr(image_job.contract,'shared-original') OR instr(image_job.contract,'single-video') OR instr(image_job.contract,'\\u')
	THEN regexp(${sharedIssuerMarker.source},image_job.contract) OR regexp(${sharedSingleMarker.source},image_job.contract) ELSE 0 END)`;

// A stripped v7 job still goes through the staging refusal. Never process a
// disabled pair or a shared delivery moved under a different ID as a single.
export const singleSaveEnabled = sql`(NOT ${pairMarkerPresent} AND (${sharedOriginal} OR NOT ${misplaced}))`;

/** Match sharedClosed for Jobs and Activity. Provider and preview operations
 * authenticate the complete claim independently. */
export function sharedRoutingSql(stamp: string | null) {
	checkBuildStamp(stamp);
	const key = '"candidateStamp"';
	// Turso can evaluate the table function before the outer CASE. Guard its input too.
	const active =
		stamp === null
			? sql.empty()
			: sql` OR CASE WHEN ${sharedProfile(6)} THEN
				json_extract(image_job.contract,'$.candidateStamp') IS ${stamp}
				AND instr(image_job.contract,char(92))=0
				AND NOT regexp(${invalidTrialNumber.source},image_job.contract)
				AND json(image_job.contract)=image_job.contract
				AND NOT EXISTS (SELECT 1 FROM json_tree(
					CASE WHEN json_valid(image_job.contract) THEN image_job.contract ELSE '{}' END)
					GROUP BY parent,key HAVING COUNT(*)>1)
				AND instr(image_job.contract,${`${key}:"${stamp}"`})>0
				AND instr(substr(image_job.contract,instr(image_job.contract,${key})+${key.length}),${key})=0
			ELSE 0 END`;
	const originalWorkEnabled = sql`(CASE WHEN ${pairMarkerPresent} THEN 0 WHEN ${sharedOriginal} THEN ${sharedProfile(2)} OR ${sharedProfile(3)} OR ${sharedProfile(4)} OR ${sharedProfile(5)} OR ${sharedProfile(7)}${active} ELSE NOT ${misplaced} END)`;
	// In a Pro archive even a damaged or mismatched v6 may represent a charge.
	const trials =
		stamp === null ? sql`(${sharedProfile(1)} OR ${sharedProfile(6)})` : sharedProfile(1);
	const offlineTrial = sql`(${sharedOriginal} AND ${trials} AND NOT ${pairMarkerPresent})`;
	// Only the owning archive may work on a v6 row. Match the prefix, so a damaged
	// digest or another build's stamp also keeps its Save and reservation untouched.
	const trialRow = sql`(${sharedOriginal} AND coalesce(instr(image_job.binding,${sharedSinglePrefix(6)}),0)=1)`;
	const saveIntentEnabled =
		stamp === null
			? singleSaveEnabled
			: sql`(${singleSaveEnabled} AND (NOT ${trialRow} OR ${originalWorkEnabled}))`;
	// Nothing checks an open trial yet, so its page shows it as paused
	// (jobStatusClosed). Count it the same way in Jobs lists and Activity.
	const listedWorkEnabled =
		stamp === null
			? originalWorkEnabled
			: sql`(${originalWorkEnabled} AND (image_job.state IN ('submitting','completed') OR NOT ${trialRow}))`;
	return { originalWorkEnabled, offlineTrial, saveIntentEnabled, listedWorkEnabled };
}
export const { originalWorkEnabled, offlineTrial, saveIntentEnabled, listedWorkEnabled } =
	sharedRoutingSql(activeSeedanceStamp);

/** A contract beyond the SQL JSON depth limit can still carry a delivery marker.
 * GLOB and json_valid read only the prefix before an embedded NUL. */
export const originalClaimSql = sql`(${productionId}
	OR image_job.binding GLOB 'original-*'
	OR CASE WHEN image_job.contract IS NULL THEN 0
		WHEN instr(image_job.contract,char(0)) THEN 1
		WHEN json_valid(image_job.contract) THEN json_type(image_job.contract,'$.delivery') IS NOT NULL
		ELSE 1 END)`;

// This prefix lets the SQL queue consider a set. Save authenticates the
// complete claim again before queuing a retry and before the status read.
export const originalSet = sql`(NOT ${productionId} AND image_job.binding GLOB ${`${originalSetPrefix}*`})`;

// SQL twin of resultExpiresAt. SQLite would coerce malformed dates to
// numbers in arithmetic or compare text as later than every timestamp.
const from = sql`COALESCE(image_job.submission_recorded_at,image_job.created_at)`;
const retention = sql`(${from}+CASE
	WHEN image_job.provider='poyo' THEN ${resultWindowMs.poyo}
	WHEN image_job.provider='toapis' AND substr(image_job.id,15,1)='7' THEN ${resultWindowMs.toapis}
	END)`;
const originalEnd = sql`CASE WHEN typeof(${from})='integer' AND ${from}>=0
	AND ${retention} BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
	AND (image_job.expires_at IS NULL OR (typeof(image_job.expires_at)='integer'
	AND image_job.expires_at BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}))
	THEN MIN(${retention},COALESCE(image_job.expires_at,${retention})) ELSE 0 END`;
export const resultEnd = sql`(CASE WHEN ${productionId} THEN ${originalEnd} ELSE image_job.expires_at END)`;

// Keep in step with saveExpiresAt, including already claimed sets with NULL expires_at.
const originalLayer = sql`(NOT ${productionId} AND image_job.binding GLOB ${`${originalLayerPrefix}*`})`;
export const saveEnd = sql`(CASE WHEN ${originalSet} OR ${originalLayer} THEN ${linksEnd} ELSE ${resultEnd} END)`;
export const expiredSave = (now: number) => sql`COALESCE(${saveEnd}<=${now},0)`;

/** The unavailable position must still belong to the exact saved revision the owner asked for. */
export const missingPositions = (revision?: string | SQL) =>
	sql`image_job.state='completed' AND (NOT ${originalClaimSql} OR ${originalSet})
		AND image_job.save_hold IS NULL AND image_job.save_due IS NULL
		AND json_type(image_job.save_outcome,'$.captureSet') IS NULL
		AND EXISTS (SELECT 1 FROM gallery_image g JOIN gallery_member m
			ON m.job_id=g.job_id AND m.set_attempt=g.set_attempt
			WHERE g.job_id=image_job.id AND g.state='saved' AND m.state='unavailable'
			${revision === undefined ? sql.empty() : sql`AND g.set_attempt=${revision}`})`;
