import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { nanoParentIn } from "../../db/nano-continuation";
import { providerStore } from "../../db/provider-store";
import { createJobTracking } from "../jobs/tracking";
import { completedNano } from "./nano-continuation.fixture";

test("ordinary Nano completion and Refresh keep the earliest continuation cutoff", async () => {
	const { h, live, parent } = await completedNano();
	const early = h.clock() + 60_000;
	let reads = 0;
	const jobs = createJobTracking(h.db, providerStore(h.db), {
		now: h.clock,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async () =>
			Response.json({
				object: "generation.task",
				model: live.key.model,
				id: "tsk_img_kite_1",
				status: "completed",
				expires_at: early / 1000 + 60 * reads++,
				result: { type: "image", data: [{ url: "https://cdn.example.net/kite-0.png" }] },
			}),
	});
	// The separate Jobs link deadline can mask a missed write to continuation history.
	const history = () =>
		h.db.use((db) => db.get(sql`SELECT cutoff FROM nano_continuation WHERE job_id=${parent}`));
	try {
		expect(await history()).toEqual({ cutoff: h.clock() + 86_400_000 });
		for (let i = 0; i < 2; i++) {
			h.advance(10_000);
			await jobs.refresh(parent, "status");
		}
		expect(reads).toBe(2);
		expect(await history()).toEqual({ cutoff: early });
		expect((await h.db.use((db) => nanoParentIn(db, parent, h.clock())))?.cutoff).toBe(early);
	} finally {
		jobs.close();
		await h.close();
	}
});
