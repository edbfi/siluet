import { sql } from "drizzle-orm";
import { isActive } from "../services/jobs/state";
import {
	extensionBindingPrefix,
	extensionRevision,
	extensionRevisionMarker,
	isExtensionClaim,
} from "../services/queue/contracts/seedance-extension";
import { sharedClosed, sharedVersion } from "../services/queue/contracts/shared-video-binding";
import { wanStatusProfile } from "../services/queue/contracts/wan-input";
import type { ImageJob } from "./image-job-store";
import { originalWorkEnabled, pairStoragePresent } from "./set-retry";

// A damaged delivery binding can resemble an extension. An acknowledged Wan
// job has an independent status profile, and never needs an upload handoff.
export function isExtensionRead(job: ImageJob) {
	return isExtensionClaim(job) && !wanStatusProfile(job);
}

// Keep an open Pro trial closed before a read is reserved. A refused read still
// pauses the job and stops readSeedanceTrial, the only reader that may check it.
export function jobStatusClosed(job: ImageJob, extensionTrial: boolean) {
	return (
		((sharedVersion(job.binding) === 6 && job.state !== "completed") ||
			sharedClosed(job) ||
			(!extensionTrial && isExtensionClaim(job))) &&
		!wanStatusProfile(job)
	);
}

/** An accepted Pro trial that this build may still check. Ordinary reads stay closed to it. */
export function isOpenProTrial(job: ImageJob) {
	return (
		sharedVersion(job.binding) === 6 &&
		isActive(job) &&
		!sharedClosed(job) &&
		!isExtensionClaim(job)
	);
}

// A Wan status exception cannot reopen other actions. Earlier shared
// video jobs still allow local prompt recovery.
export function jobActionsClosed(job: ImageJob, extensionTrial: boolean) {
	return (
		(!extensionTrial && isExtensionClaim(job)) || (sharedClosed(job) && !!wanStatusProfile(job))
	);
}

export const extensionMarker = sql`(image_job.operation IS 'video-extension'
	OR coalesce(instr(image_job.binding,${extensionBindingPrefix}),0)=1
	OR CASE WHEN instr(image_job.contract,${extensionRevision}) OR instr(image_job.contract,'\\u')
		THEN regexp(${extensionRevisionMarker.source},image_job.contract) ELSE 0 END)`;

export const extensionWorkEnabled = (enabled: boolean) =>
	enabled ? sql`1` : sql`(NOT ${extensionMarker})`;

// Match wanStatusProfile for status projections only. A foreign marker never
// grants permission to transfer a file or to disclose an address. A Wan
// job can have a damaged binding. A surviving member still blocks the read.
const hex = "[0-9a-f]";
const wan = `${hex.repeat(8)}-${hex.repeat(4)}-6${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`;
export const wanStatus = sql`coalesce(CASE WHEN image_job.provider='toapis' AND image_job.model='wan2.6'
	AND image_job.id GLOB ${wan} AND instr(image_job.id,char(0))=0
	AND image_job.submission_recorded_at IS NOT NULL AND image_job.business_id IS NULL
	AND length(image_job.task_id) BETWEEN 1 AND 256 AND instr(image_job.task_id,char(0))=0
	AND image_job.task_id NOT GLOB '*[^A-Za-z0-9_-]*'
	AND image_job.operation IN ('text-to-video','first-frame-to-video')
	AND instr(image_job.video_terms,char(0))=0 AND json_valid(image_job.video_terms) THEN
		json_extract(image_job.video_terms,'$.wanStatus.version') IS 'toapis-wan26-uncorrelated-v1'
		AND json_type(image_job.video_terms,'$.wanStatus.revision') IN ('integer','real')
		AND json_extract(image_job.video_terms,'$.wanStatus.revision') IS image_job.revision
		AND json_extract(image_job.video_terms,'$.wanStatus.operation') IS image_job.operation
		AND json_type(image_job.video_terms,'$.wanStatus.audio') IN ('true','false')
		AND NOT ${pairStoragePresent}
	ELSE 0 END,0)`;

export const jobWorkEnabled = (enabled: boolean) =>
	sql`((${originalWorkEnabled} AND ${extensionWorkEnabled(enabled)}) OR ${wanStatus})`;
