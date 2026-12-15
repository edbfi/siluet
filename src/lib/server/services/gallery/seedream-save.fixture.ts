import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import type { ResultDelivery } from "../jobs/tracking";
import { originalBinding, originalClaim } from "../queue/contracts/original-claim";
import { productionSeedream } from "../queue/contracts/seedream-delivery";
import { productionReviewId, reviewSigner } from "../queue/review-signature";
import { createAutoSave } from "./auto-save";
import { type DeliveryFixture, delivery, now, openDelivery } from "./original-delivery.fixture";

export const day = 86_400_000;
export const handoff = (jobId: string, observedAt = now) => ({ ...delivery, jobId, observedAt });

/** Signed, completed twins have the same provider task and settings. */
export async function insert(f: DeliveryFixture, legacy = false) {
	const id = legacy ? crypto.randomUUID() : productionReviewId();
	const binding = legacy ? "legacy" : originalBinding("a".repeat(64));
	const contract = legacy
		? null
		: originalClaim(
				await reviewSigner(f.db),
				id,
				1,
				binding,
				productionSeedream(),
				delivery.taskId,
			);
	await f.db.use((tx) =>
		tx.run(sql`INSERT INTO image_job
			(id,binding,contract,provider,model,operation,revision,quote,state,created_at,submission_recorded_at,task_id,save_due)
			VALUES (${id},${binding},${contract},'poyo','seedream-5.5','text-to-image',1,'{}','completed',${now - 1000},${now},${delivery.taskId},${now})`),
	);
	await galleryStagingStore(f.db).enqueue(id);
	return id;
}

export async function productionSave() {
	const f = await openDelivery();
	const id = await insert(f);
	const state = {
		time: now,
		result: (): ResultDelivery => handoff(id, state.time),
		response: async (_url: URL): Promise<Response> => new Response(referencePng),
	};
	function start(
		link: ResultDelivery | null = handoff(id),
		overrides: Partial<Parameters<typeof createAutoSave>[1]> = {},
	) {
		const worker = createAutoSave(f.db, {
			now: () => state.time,
			readability: providerStore(f.db).jobReadability,
			readForSave: async () => {
				f.calls.push("status");
				return { kind: "delivered", delivery: state.result() };
			},
			transport: {
				resolve: async () => {
					await f.interrupt?.("resolve");
					return "93.184.216.34";
				},
				request: async (url) => {
					f.calls.push(url.pathname);
					return state.response(url);
				},
			},
			...overrides,
		});
		f.worker = worker;
		if (link) worker.deliver(id, link);
		worker.start();
		return worker;
	}
	return {
		f,
		id,
		state,
		start,
		calls: f.calls,
		job: () => imageJobStore(f.db).get(id),
		change: (fields: ReturnType<typeof sql>) =>
			f.db.use((tx) => tx.run(sql`UPDATE image_job SET ${fields} WHERE id=${id}`)),
		[Symbol.asyncDispose]: () => f[Symbol.asyncDispose](),
	};
}
