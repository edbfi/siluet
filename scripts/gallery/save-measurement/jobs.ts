import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import { galleryProfile, largeImageKeys } from "../../../src/lib/shared/gallery/limits";
import type { Modules } from "./runtime";

/** The job the `backoff` scenario's series run as: the Kling series, on the 8K profile (S9). */
export const seriesJob = {
	provider: "poyo",
	model: "kling-4.0-image",
	operation: "sequential-image-set",
} as const;

/** The job each profile's saves run as: the standard profile's Seedream, or Kling's 8K (G13b). */
export const profileJobs = {
	standard: { provider: "poyo", model: "seedream-5.5", operation: null },
	"8k": largeImageKeys[0],
} as const;
export type ProfileName = keyof typeof profileJobs;
export type ProfileJob = (typeof profileJobs)[ProfileName] | typeof seriesJob;
export const savingProfile = ({ provider, model, operation }: ProfileJob) =>
	galleryProfile(provider, model, operation);

/** A completed job that is due to save, as the worker finds it after a completing read. */
export async function due(
	{ sql }: Modules,
	installation: RuntimeInstallation,
	id: string,
	job: ProfileJob = profileJobs.standard,
	contract: string | null = null,
) {
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,save_due,
				contract)
			VALUES (${id},${id},${job.provider},1,'{}','completed',${job.model},${job.operation},0,120000,0,
				${contract})`),
	);
}

/** A completed job whose save intent is claimed, as the worker would claim it. */
export async function claim(
	modules: Modules,
	installation: RuntimeInstallation,
	id: string,
	job: ProfileJob = profileJobs.standard,
) {
	await due(modules, installation, id, job);
	const { saveIntentStore } = modules;
	const token = crypto.randomUUID();
	if (!(await saveIntentStore(installation).claim(id, token, Date.now())))
		throw new Error("The fixture job could not be claimed.");
	return token;
}

/** Where Save left `id`: saved in the Gallery, held, or neither yet. */
export async function outcome({ sql }: Modules, installation: RuntimeInstallation, id: string) {
	return installation.use(async (db) => {
		const saved = await db.get<{ state: string }>(
			sql`SELECT state FROM gallery_image WHERE job_id=${id}`,
		);
		if (saved) return saved.state;
		const job = await db.get<{ save_hold: string | null; save_tries: number }>(
			sql`SELECT save_hold, save_tries FROM image_job WHERE id=${id}`,
		);
		return job?.save_hold ?? (job?.save_tries ? "failed" : null);
	});
}
