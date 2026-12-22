import { type SQL, sql } from "drizzle-orm";
import type { statusUpdate } from "../services/jobs/observation";
import { originalLinkExpiresAt, resultExpiresAt } from "../services/jobs/result-window";
import { enqueueImageSave } from "./gallery-staging";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import type { ResultLink, ResultObservation, resultLinkStore } from "./job-result-links";

export type FirstResult = {
	primary?: ResultLink;
	gaps: ResultObservation["gaps"];
	unsupported: boolean;
	tick: () => number;
	record: ReturnType<typeof resultLinkStore>["record"];
};

function outcome(first: FirstResult, mark: number, end: number, deadline: number) {
	if (first.unsupported) return { hold: "unsupported", note: "unsupported-video-result" };
	if (mark >= end) return { hold: null, note: "result-unavailable" };
	if (!first.primary || mark >= deadline) return { hold: "failed", note: "result-unavailable" };
	return { hold: null, note: null };
}

// The ordinary writer verifies the window seal. An ignored INSERT can still
// leave an empty window or no fallback, allowing a later read to renew a URL.
async function checkHistory(
	tx: InstallationTransaction,
	id: string,
	observed: number,
	end: number,
	deadline: number,
	primary: boolean,
	tick: FirstResult["tick"],
) {
	const window = await tx.get<{ origin: string; end_at: number; seal: string | null }>(
		sql`SELECT origin,end_at,seal FROM job_result_window WHERE job_id=${id}`,
	);
	const cutoff = await tx.get<{ deadline: number; end_at: number; covers_first: number }>(
		sql`SELECT * FROM job_result_cutoff WHERE job_id=${id}`,
	);
	const links = await tx.all<{
		position: number;
		role: string;
		observed_at: number;
		deadline: number;
		live: number;
	}>(
		sql`SELECT position,role,observed_at,deadline,ciphertext IS NOT NULL AND seal IS NOT NULL AS live FROM job_result_link WHERE job_id=${id}`,
	);
	const at = tick();
	if (at >= deadline) {
		await tx.run(
			sql`UPDATE job_result_link SET ciphertext=NULL WHERE job_id=${id} AND ciphertext IS NOT NULL`,
		);
		if (
			await tx.get(sql`SELECT 1 FROM job_result_link WHERE job_id=${id} AND ciphertext IS NOT NULL`)
		)
			throw Error("Expired Pro link retained");
		tick();
	}
	if (at >= end) return;
	if (
		!window &&
		cutoff?.covers_first === 1 &&
		cutoff.end_at === end &&
		Number.isSafeInteger(cutoff.deadline) &&
		cutoff.deadline >= 0 &&
		cutoff.deadline <= deadline &&
		!links.length
	)
		return;
	if (
		!window?.seal ||
		window.origin !== "https://api.poyo.ai" ||
		window.end_at !== end ||
		cutoff ||
		links.length !== Number(primary)
	)
		throw Error("Missing Pro link history");
	const link = links[0];
	if (
		link &&
		(link.position !== 1 ||
			link.role !== "primary" ||
			link.observed_at !== observed ||
			link.deadline !== deadline ||
			(at < deadline && !link.live))
	)
		throw Error("Missing Pro primary");
}

export async function recordFirstResult(
	tx: InstallationTransaction,
	where: SQL,
	job: ImageJob,
	observed: number,
	update: ReturnType<typeof statusUpdate>["update"],
	first: FirstResult,
) {
	const result = { ...job, expires_at: update.expiresAt };
	const end = resultExpiresAt(result);
	if (end === null) return;
	const deadline = originalLinkExpiresAt(result, observed);
	const mark = first.tick();
	const { hold, note } = outcome(first, mark, end, deadline);
	const live = note === null;
	const saved = await tx.get<ImageJob>(sql`UPDATE image_job SET state='completed',completion_seen=1,
 updated_at=${observed},phase_changed_at=${observed},expires_at=${update.expiresAt},
 next_read_at=${update.nextReadAt},read_failures=${update.failures},pause_reason=${note},
 billing=${update.billing && JSON.stringify(update.billing)},read_token=NULL,wallet_open=0,
 save_due=${live ? observed : null},save_hold=${hold},save_outcome=${live ? JSON.stringify({ retryUntil: deadline }) : null}
 WHERE ${where} RETURNING *`);
	if (!saved) return;
	if (live) {
		await enqueueImageSave(tx, job.id);
		if (
			!(await tx.get(
				sql`SELECT 1 FROM gallery_staging WHERE job_id=${job.id} AND media_position=0 AND attempt IS NULL AND bytes=0`,
			))
		)
			throw Error("Missing Pro staging reservation");
	}
	// Remember even an expired address until task retention ends. Its first
	// deadline must survive a repeat observation of the same URL.
	const primary = mark < end ? first.primary : undefined;
	await first.record(tx, {
		job: saved,
		observedAt: observed,
		firstCompletion: true,
		expiresAt: job.expires_at,
		origin: "https://api.poyo.ai",
		links: primary ? [primary] : [],
		gaps: first.gaps,
	});
	await checkHistory(tx, job.id, observed, end, deadline, !!primary, first.tick);
	return saved;
}
