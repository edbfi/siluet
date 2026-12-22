// Queues one trial in its own process and kills it at a named point, so a test can restart on
// what is really left behind. Started by seedance-pro-queue tests in a stamped copy.
import { existsSync, realpathSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { seedanceProTextEvidence } from "../../../../../scripts/media-catalog/providers/poyo/seedance-pro-text";
import { task } from "../../../../../tests/fixtures/poyo-video";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import type { StudioDatabase } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createDraftBatches } from "../file-edit/draft-batches";
import { createVideoAccess } from "../providers/video-access";
import { activeSeedanceStamp } from "../queue/contracts/shared-video-binding";
import { createDerivedVideoQueue, type DerivedVideoRequest } from "../queue/derived-video";
import { createJobTracking } from "./tracking";

const trial = sql`SELECT 1 FROM image_job WHERE id<>'ordinary'`;
/** A committed row, or a request that has reached the provider without an answer. */
const points = {
	"claim committed": sql`${trial} AND state='submitting' AND dispatch_started_at IS NULL`,
	"start committed": sql`${trial} AND dispatch_started_at IS NOT NULL`,
	"balance requested": "/api/user/balance",
	"request sent": "/api/generate/submit",
	"receipt committed": sql`${trial} AND state='waiting'`,
} as const satisfies Record<string, string | SQL>;
export type SendPoint = keyof typeof points;
export const sendMarker = "seedance-pro-send-crash-fixture";
export type SendCommand = {
	directory: string;
	now: number;
	crash: SendPoint;
	request: DerivedVideoRequest;
};

async function run({ directory, now, crash, request }: SendCommand) {
	if (
		realpathSync(directory) !== realpathSync(tmpdir()) ||
		!existsSync(join(directory, sendMarker))
	)
		throw Error("Not a crash fixture directory.");
	const stamp = activeSeedanceStamp;
	const evidence = seedanceProTextEvidence();
	if (!stamp || !evidence) throw Error("Missing the trial stamp or evidence.");
	const say = (line: string) => writeSync(1, `${line}\n`);
	const point = points[crash];
	function die(): never {
		say(`crash ${crash}`);
		process.kill(process.pid, "SIGKILL");
		throw Error("Still running after SIGKILL.");
	}
	const opened = await openRuntimeInstallation(directory);
	const installation: RuntimeInstallation = {
		...opened,
		use: (work) =>
			opened.use((db) => {
				const watched: StudioDatabase = Object.create(db);
				watched.transaction = async (fn, options) => {
					const result = await db.transaction(fn, options);
					if (typeof point === "object" && (await db.get(point))) die();
					return result;
				};
				return work(watched);
			}),
	};
	const creds = providerStore(installation);
	const jobs = createJobTracking(installation, creds, {
		now: () => now + 1,
		random: () => 0,
		scheduleRead: () => () => {},
		offlinePro: {
			enabled: () => true,
			request: (invoke, allowed) =>
				allowed()
					? {
							reply: invoke(async (url) => {
								const { pathname } = new URL(url);
								say(`request ${pathname}`);
								if (pathname === point) die();
								return Response.json({ code: 200, data: { credits_amount: 5, task_id: task } });
							}),
						}
					: null,
		},
	});
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, creds),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => ({ poyo: decodePoyoPricingFeed(poyo), poyoBasis }),
			seedanceTrial: () => ({ stamp, evidence }),
			drafts: { batches: createDraftBatches(10, () => now), runtime: "crashed" },
		},
	);
	say(JSON.stringify(await queue.submit("owner", request)));
}

if (import.meta.main) await run(JSON.parse(Bun.argv[2]));
