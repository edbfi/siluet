import { sql } from "drizzle-orm";
import type { PairSlot } from "../../db/pair-staging";
import { type DeliveryFixture, now } from "../gallery/original-delivery.fixture";
import { claimOfflineSeedancePair } from "../queue/derived-video/seedance-pair-lock";
import { models, owner, storedReview } from "../queue/seedance-pair.fixture";
import { seedancePairHandoffs } from "./pair-handoff";
import { queryHolds } from "./query-holds";
import { lookupOfflineSeedancePair, pollOfflineSeedancePair } from "./seedance-pair-lookup";

export const item = {
	url: "https://cdn.example.net/clip",
	last_frame_url: "https://cdn.example.net/frame",
};

export async function setup(f: DeliveryFixture, model = models[0]) {
	const { id, fixture, click, job, record } = await storedReview(f, model);
	const controls = { time: now, enabled: true, posts: 0, reads: [] as string[] };
	const clock = () => controls.time;
	const claim = (respond: () => Response | Promise<Response> = () => Response.error()) =>
		claimOfflineSeedancePair(f.db, owner, click, {
			...fixture,
			now: clock,
			send: {
				enabled: () => true,
				respond() {
					controls.posts++;
					return respond();
				},
			},
		});
	const task = {
		id: "pair_task",
		object: "generation.task",
		model,
		client_business_id: `siluet-${id}`,
		status: "completed",
		progress: 100,
		billing: { status: "settled", credits: "5.5" },
		usage: { total_tokens: 123 },
		expires_at: now / 1000 + 300,
		result: { type: "video", data: [item] },
	};
	const holdQuery = queryHolds();
	const wakes: string[] = [];
	const timers = new Map<() => Promise<void>, number>();
	const tracker = seedancePairHandoffs(
		f.db,
		() => controls.enabled,
		clock,
		(run, delay) => {
			timers.set(run, controls.time + delay);
			return () => timers.delete(run);
		},
		(jobId) => wakes.push(jobId),
	);
	const slots = () =>
		f.db.use((db) =>
			db.all<PairSlot>(
				sql`SELECT m.position,m.generation,m.cause,m.due,m.tries,s.position AS rank
			FROM gallery_pair_member m JOIN gallery_staging s
			ON s.job_id=m.job_id AND s.media_position=m.position
			WHERE m.job_id=${id} ORDER BY s.position`,
			),
		);
	const read =
		(reader: typeof lookupOfflineSeedancePair) =>
		(reply: () => Response | Promise<Response> = () => Response.json(task), readTime = clock) =>
			reader(f.db, id, {
				enabled: () => controls.enabled,
				now: readTime,
				random: () => 0,
				committed: tracker.committed,
				holdQuery,
				respond(target) {
					controls.reads.push(target);
					return reply();
				},
			});
	const ranks = () =>
		f.db.use((db) => db.all(sql`SELECT media_position FROM gallery_staging ORDER BY position`));
	return {
		id,
		task,
		job,
		record,
		claim,
		wakes,
		timers,
		tracker,
		slots,
		lookup: read(lookupOfflineSeedancePair),
		poll: read(pollOfflineSeedancePair),
		controls,
		ranks,
	};
}
