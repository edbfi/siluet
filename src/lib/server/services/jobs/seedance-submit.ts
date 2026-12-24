import { sql } from "drizzle-orm";
import { ordinaryOwner } from "../../db/gallery-ownership";
import { type ImageJob, type imageJobStore, skipImageSend } from "../../db/image-job-store";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import type { CheckFetch } from "../../providers/connection-check";
import type { Submission } from "../../providers/image-job";
import { createPoyoImage } from "../../providers/poyo/image";
import { createPoyoVideo } from "../../providers/poyo/video";
import { videoDispatchCheck } from "../queue/contracts/video-dispatch";
import type { createSubmitGate } from "../queue/submit-gate";
import type { VideoTarget } from "../queue/video";
import { pollCadence } from "./providers/cadence";

export type ProFixture = {
	enabled: () => boolean;
	request: <T>(
		invoke: (read: CheckFetch) => Promise<T>,
		allowed: () => boolean,
	) => { reply: Promise<T> } | null;
};

// Only a stamped, standalone claim can use this path. The sender never
// falls back to the installation's usual transport.
export async function submitSeedanceTrial(
	{
		installation,
		store,
		gate,
		fixture,
		closed,
		credential,
		now,
	}: {
		installation: Installation;
		store: ReturnType<typeof imageJobStore>;
		gate: ReturnType<typeof createSubmitGate>;
		fixture: ProFixture | undefined;
		closed: () => boolean;
		credential: (
			job: ImageJob,
			db: Pick<StudioDatabase, "get">,
		) => Promise<{ key: string; revision: number } | null>;
		now: () => number;
	},
	id: string,
	key: string,
	target: Extract<VideoTarget, { provider: "poyo" }>,
	started: number,
	proof?: string,
) {
	const check = videoDispatchCheck(id, key, target, started, undefined, proof);
	let latest = started;
	function advance(time: number) {
		if (!Number.isSafeInteger(time) || time < latest) return false;
		latest = time;
		return true;
	}
	function live() {
		return !!fixture?.enabled() && !closed();
	}
	async function current(db: Pick<StudioDatabase, "get">, time = now()) {
		try {
			if (!advance(time) || !live() || !(await check(db)) || !(await ordinaryOwner(db, id)))
				return false;
			const job = await db.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
			if (!job) return false;
			const active = await credential(job, db);
			return active?.revision === job.revision && active.key === key && live() && advance(now());
		} catch {
			return false;
		}
	}
	async function checkDispatch(tx: InstallationTransaction) {
		return (await current(tx)) || { interruptedAt: latest };
	}
	if (!(await store.beginDispatch(id, "poyo", started, checkDispatch))) return;
	const interrupt = (tx: InstallationTransaction) =>
		skipImageSend(tx, id, "interrupted", latest, null);
	const allowed = () => live() && advance(now());
	const balance = await installation.use(async (db) => {
		const sent =
			fixture &&
			(await current(db)) &&
			fixture.request((read) => createPoyoImage(read).balance(key), allowed);
		if (!sent) {
			await db.transaction(interrupt, { behavior: "immediate" });
			return null;
		}
		return { reply: sent.reply.catch(() => null) };
	});
	if (!balance) return;
	const sample = await balance.reply;
	const recorded = now();
	const valid = advance(recorded);
	if (
		!(await store.recordBefore(id, sample, latest, (tx) =>
			valid ? checkDispatch(tx) : Promise.resolve(false),
		))
	)
		return;
	const outcome = await gate(
		"poyo",
		Infinity,
		1,
		() => {
			throw Error("Missing trial handoff");
		},
		{
			allowed: current,
			blocked: (tx, reason, until) => skipImageSend(tx, id, reason, latest, until),
			offlineHandoff: {
				async verified(db, maySend) {
					if (!fixture || !(await current(db))) return null;
					const sent = fixture.request(
						(read) =>
							createPoyoVideo(read).submit(key, target.body, undefined, "shared-single-video-v1"),
						() => allowed() && maySend(latest),
					);
					if (!sent) return null;
					return {
						time: latest,
						receipt: sent.reply.catch((): Submission => ({ kind: "unknown" })),
					};
				},
				finish(time) {
					advance(time);
					return latest;
				},
			},
		},
	);
	if ("blocked" in outcome) return;
	// Once handed off, the receipt belongs to the signed request even when
	// the credential has since been withdrawn or the server is closing.
	const job = await store.recordSubmission(
		id,
		outcome.result,
		outcome.finished,
		pollCadence.poyo.initial,
		outcome.retryAt,
		undefined,
		check,
	);
	if (job?.state === "rejected") await store.finishWallet(job, null, outcome.finished);
	return job;
}
