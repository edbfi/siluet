import { sql } from "drizzle-orm";
import type { ImageJob } from "../../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../../src/lib/server/db/installation";
import { resultLinkStore } from "../../../src/lib/server/db/job-result-links";
import { providerStore } from "../../../src/lib/server/db/provider-store";
import { toapisOrigin } from "../../../src/lib/shared/providers/toapis-origin";

const [, , directory, cut] = process.argv;
const installation = await openInstallation(directory);
await providerStore(installation).save("toapis", "fixture", 100, true, 0);
await installation.use(async (db) => {
	await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,business_id)
		VALUES ('recovered','claim','toapis',1,'{}','unknown','seedance-2-5',100,'correlation')`);
	await db.transaction(
		async (tx) => {
			const job = await tx.get<ImageJob>(sql`UPDATE image_job SET state='completed',
			task_id='recovered-task',submission_recorded_at=500,completion_seen=1,
			billing='{}',save_due=500 WHERE id='recovered' RETURNING *`);
			if (!job) throw new Error("Missing recovered job.");
			await resultLinkStore(installation, () => 500).record(tx, {
				job,
				origin: toapisOrigin,
				firstCompletion: true,
				observedAt: 500,
				links: [
					{
						position: 1,
						role: "primary",
						url: "https://media.example.com/recovered?QUERY_MARKER#FRAGMENT_MARKER",
					},
				],
			});
			if (cut === "before") process.kill(process.pid, "SIGKILL");
		},
		{ behavior: "immediate" },
	);
});
process.kill(process.pid, "SIGKILL");
