import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { decodeToapisPricingFeed } from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { nanoParentIn } from "../../db/nano-continuation";
import { providerStore } from "../../db/provider-store";
import { createToapisImage } from "../../providers/toapis/image";
import { nanoEvidence } from "../../providers/toapis/nano-evidence";
import { queryHolds } from "../jobs/query-holds";
import { createJobTracking } from "../jobs/tracking";
import { parseDerivedRequest } from "./derived";
import { claimNanoIn, reviewNanoIn } from "./nano-continuation";
import { completedNano } from "./nano-continuation.fixture";
import { dispatchNano } from "./nano-dispatch";
import { withProviderSendLock } from "./submit-gate";
import { throttleAfterCommit } from "./submit-hold.fixture";

async function setup() {
	const { h, live, parent } = await completedNano();
	const get = "https://api.toapis.com/v1/images/generations/tsk_img_kite_1";
	const calls: string[] = [];
	const posts: unknown[] = [];
	const query = {
		object: "generation.task",
		model: live.key.model,
		id: "tsk_img_kite_1",
		status: "completed",
		result: {
			continuation_available: true,
			type: "image",
			text: "earlier private prompt",
			data: [{ url: "https://cdn.example.net/secret.png" }],
		},
	};
	const ack = { object: "generation.task", model: live.key.model, id: "tsk_child" };
	let pins: Record<keyof typeof nanoEvidence, string> | null = { ...nanoEvidence };
	const controls = {
		loseReadToken(stage: "reserve" | "release") {
			const when =
				stage === "reserve"
					? sql`NEW.read_token IS NOT NULL`
					: sql`OLD.read_token IS NOT NULL AND NEW.read_token IS NULL`;
			return h.db.use((db) =>
				db.run(
					sql`CREATE TRIGGER lost BEFORE UPDATE OF read_token ON image_job WHEN ${when} BEGIN SELECT RAISE(IGNORE); END`,
				),
			);
		},
		now: h.clock,
		terms: () => {},
		status: async () => Response.json(query),
		post: async () => Response.json(ack),
	};
	const api = createToapisImage(async (url, init) => {
		calls.push(String(url));
		if (init.method === "GET") return controls.status();
		posts.push(JSON.parse(String(init.body)));
		return controls.post();
	});
	const stop = new AbortController();
	const context = () => ({
		installation: h.db,
		owner: h.scope.owner,
		now: () => controls.now(),
		credential: providerStore(h.db).credential,
		get feeds() {
			controls.terms();
			return h.feeds;
		},
		pins: () => pins,
	});
	const runtime = {
		api,
		holdQuery: queryHolds(),
		random: () => 0,
		signal: stop.signal,
		wait: async (ms: number) => {
			h.advance(ms);
		},
	};
	const review = () =>
		h.db.use((db) => db.transaction((tx) => reviewNanoIn(tx, context(), live, parent)));
	const claim = (token: string, acceptUnknown = true) =>
		h.db.use((db) =>
			db.transaction(
				(tx) => claimNanoIn(tx, context(), { ...live, token, acceptUnknown }, parent),
				{ behavior: "immediate" },
			),
		);
	const queue = async () => {
		const offer = await review();
		if (!offer) throw new Error("Missing offer");
		const accepted = await claim(offer.token);
		if (!accepted?.dispatch) throw new Error("Missing claim");
		const { dispatch, id } = accepted;
		return { id, token: offer.token, run: () => dispatchNano(h.db, context(), dispatch, runtime) };
	};
	const job = (id: string) => imageJobStore(h.db).get(id);
	const history = () => h.db.use((db) => nanoParentIn(db, parent, h.clock()));
	return {
		h,
		live,
		parent,
		review,
		claim,
		queue,
		controls,
		query,
		ack,
		calls,
		posts,
		get,
		stop,
		job,
		history,
		withdraw: (field?: keyof typeof nanoEvidence) => {
			pins = field ? { ...nanoEvidence, [field]: "f".repeat(64) } : null;
		},
	};
}

test("Nano Continue withdraws a reserved start when another edit reports a cooldown", async () => {
	const { h, queue, calls, get, job } = await setup();
	try {
		h.advance(5001);
		const item = await queue();
		const now = h.clock();
		const until = now + 90_000;
		const marker = sql`SELECT 1 FROM provider_start WHERE provider='toapis' AND kind='submit' AND started=${now}`;
		using _hold = await throttleAfterCommit(h.db, "toapis", marker, until);
		await item.run();
		expect(calls).toEqual([get]);
		expect(await job(item.id)).toMatchObject({
			skipped: "cooldown",
			retry_at: until,
			task_id: null,
		});
		expect(await h.db.use((db) => db.get(marker))).toBeUndefined();
	} finally {
		await h.close();
	}
});

test("only the winning claim can read and send, with replay after restart and loss of authority", async () => {
	const { h, review, claim, calls, posts, queue, job, parent, get, withdraw } = await setup();
	try {
		const before = await job(parent);
		if (!before) throw new Error("Missing parent");
		const offer = await review();
		if (!offer) throw new Error("Missing Review");
		expect(JSON.stringify(offer)).not.toContain("tsk_img_kite_1");
		expect(offer.notice).toContain(parent);
		expect(await claim(offer.token, false)).toBeUndefined();
		const item = await queue();
		expect(await claim(item.token)).toEqual({ id: item.id });
		expect(calls).toEqual([]);
		await Promise.all([item.run(), item.run()]);
		expect(calls).toEqual([get, "https://api.toapis.com/v1/images/generations"]);
		expect(posts).toEqual([
			{
				model: "gemini-nano-banana-2.1-official",
				prompt: "A turquoise kite",
				size: "1:1",
				n: 1,
				disable_nsfw: false,
				previous_task_id: "tsk_img_kite_1",
				metadata: {
					resolution: "4K",
					grounding: "none",
					imageOutputOptions: { mimeType: "image/png" },
				},
			},
		]);
		expect(Object.keys(posts[0] as object).slice(-2)).toEqual(["previous_task_id", "metadata"]);
		const child = await job(item.id);
		expect(child).toMatchObject({ state: "waiting", task_id: "tsk_child" });
		expect(JSON.stringify(child)).not.toContain("tsk_img_kite_1");
		expect(JSON.stringify(child)).not.toContain("earlier private prompt");
		expect(await job(parent)).toEqual({ ...before, next_read_at: h.clock() + 5_000 });
		withdraw();
		await h.db.use((db) =>
			db.run(
				sql`UPDATE provider_credential SET ciphertext=NULL,verified_at=NULL,seedream=NULL WHERE provider='toapis'`,
			),
		);
		await h.restart();
		h.advance(31 * 86_400_000);
		expect(await claim(item.token)).toEqual({ id: item.id });
		expect(await claim(item.token, false)).toBeUndefined();
		expect(await review()).toBeUndefined();
		expect(calls).toHaveLength(2);
	} finally {
		await h.close();
	}
});

test("a fresh image rate cannot price earlier turns or remove the need for consent", async () => {
	const { h, live, review, claim } = await setup();
	try {
		const { model } = live.key;
		h.feeds.toapis = decodeToapisPricingFeed(
			toapisFeed({
				...toapisSnapshot,
				models: {
					...toapisSnapshot.models,
					[model]: { ...toapisSnapshot.models["doubao-seedream-5-5"], source: "nano-official" },
				},
				rates: [...toapisSnapshot.rates, { model, tier: { resolution: "4K" }, usd: "0.04" }],
			}),
		);
		expect(await (await h.queue()).review(h.scope.owner, live)).toMatchObject({
			quote: { status: "known" },
		});
		const offer = await review();
		if (!offer) throw new Error("Missing offer");
		expect(offer).toMatchObject({ requiresConsent: true, quote: { status: "unknown" } });
		expect(await claim(offer.token, false)).toBeUndefined();
	} finally {
		await h.close();
	}
});

test("an overlapping child cannot outlive an earlier expiry on a refused read", async () => {
	const { h, queue, history, controls, query, job, posts, calls, parent } = await setup();
	try {
		const first = await queue();
		const second = await queue();
		const begun = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const early = h.clock() + 10_000;
		controls.status = async () => {
			begun.resolve();
			await release.promise;
			return Response.json({
				...query,
				expires_at: early / 1000,
				result: { ...query.result, continuation_available: false },
			});
		};
		const pending = first.run();
		await begun.promise;
		expect(
			await imageJobStore(h.db).reserveRead(parent, crypto.randomUUID(), h.clock, 15_000, false),
		).toBeUndefined();
		const competing = second.run();
		release.resolve();
		await Promise.all([pending, competing]);
		expect((await job(first.id))?.skipped).toBe("continuation-refused");
		expect((await job(second.id))?.skipped).toBe("continuation-unconfirmed");
		expect(posts).toEqual([]);
		expect(calls).toHaveLength(1);
		await h.restart();
		h.advance(Math.max(0, early - h.clock()));
		expect(await history()).toBeUndefined();
	} finally {
		await h.close();
	}
});

test("a second or later check never extends an earlier observed deadline", async () => {
	const { h, queue, history, controls, query } = await setup();
	try {
		const early = h.clock() + 60_000;
		for (const expires_at of [early / 1000, early / 1000 + 120, undefined]) {
			controls.status = async () =>
				Response.json({
					...query,
					expires_at,
					result: { ...query.result, continuation_available: false },
				});
			await (await queue()).run();
			await h.restart();
			expect((await history())?.cutoff).toBe(early);
		}
		h.advance(early - h.clock());
		expect(await history()).toBeUndefined();
	} finally {
		await h.close();
	}
});

test.each([
	"pins",
	"credential",
	"signer",
	"shutdown",
	"timeout",
	"write",
	"listing",
	"cutoff",
	"replacement",
] as const)("a %s boundary before handoff leaves the child unsent", async (loss) => {
	const { h, queue, controls, query, withdraw, stop, posts, job, history } = await setup();
	try {
		const item = await queue();
		controls.status = async () => {
			if (loss === "pins") withdraw();
			if (loss === "listing") await h.db.use((db) => db.run(sql`DELETE FROM provider_inventory`));
			if (loss === "replacement")
				await h.db.use((db) => db.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)}`));
			if (loss === "cutoff") return Response.json({ ...query, expires_at: h.clock() / 1000 });
			if (loss === "credential")
				await h.db.use((db) =>
					db.run(sql`UPDATE provider_credential SET revision=revision+1 WHERE provider='toapis'`),
				);
			if (loss === "signer") await h.db.use((db) => db.run(sql`DELETE FROM image_review_key`));
			if (loss === "shutdown") stop.abort();
			if (loss === "timeout") h.advance(5_001);
			if (loss === "write")
				await h.db.use((db) =>
					db.run(
						sql`CREATE TRIGGER lost_cutoff BEFORE UPDATE ON nano_continuation BEGIN SELECT RAISE(FAIL,'offline failure'); END`,
					),
				);
			return Response.json(query);
		};
		await item.run();
		expect(posts).toEqual([]);
		expect((await job(item.id))?.skipped).toBe("continuation-unconfirmed");
		if (loss === "write") expect((await history())?.reservation).toBeTruthy();
	} finally {
		await h.close();
	}
});

test.each([
	[true, { state: "waiting", task_id: "tsk_child" }],
	[false, { skipped: "continuation-refused" }],
	[undefined, { skipped: "continuation-unconfirmed" }],
] as const)(
	"the final query in a window keeps its answer (%s) and blocks the next check",
	async (continuation_available, expected) => {
		const { h, queue, controls, query, calls, posts, job } = await setup();
		try {
			const first = await queue();
			const next = await queue();
			const until = h.clock() + 60_000;
			controls.status = async () =>
				Response.json(
					{ ...query, result: { ...query.result, continuation_available } },
					{
						headers: {
							"X-RateLimit-Category": "async_query",
							"X-RateLimit-Remaining": "0",
							"X-RateLimit-Reset": String(until / 1000),
						},
					},
				);
			await first.run();
			await next.run();
			expect(await job(first.id)).toMatchObject(expected);
			expect(await job(next.id)).toMatchObject({ skipped: "cooldown", retry_at: until });
			expect(posts).toHaveLength(continuation_available ? 1 : 0);
			expect(calls).toHaveLength(1 + posts.length);
		} finally {
			await h.close();
		}
	},
);

test("losing a parent read across restart leaves the child uncertain and prevents a new check", async () => {
	const { h, queue, controls, query, claim, job, review, history, calls, get } = await setup();
	try {
		const item = await queue();
		controls.status = async () => {
			await h.restart();
			return Response.json(query);
		};
		// The old dispatch can no longer record its reply on the closed connection.
		await expect(item.run()).rejects.toThrow(/connection is not open|closed/i);
		expect(await job(item.id)).toMatchObject({ state: "unknown", task_id: null });
		expect((await h.summaries()).find((j) => j.id === item.id)?.message).toContain(
			"may still cost",
		);
		expect(await claim(item.token)).toEqual({ id: item.id });
		expect((await history())?.reservation).toBeTruthy();
		expect(await review()).toBeUndefined();
		expect(calls).toEqual([get]);
	} finally {
		await h.close();
	}
});

test("a discarded 429 blocks the next child and persists the whole Retry-After", async () => {
	const { h, queue, controls, calls, job } = await setup();
	try {
		const item = await queue();
		const second = await queue();
		controls.status = async () =>
			new Response("private prompt", { status: 429, headers: { "Retry-After": "90000" } });
		await item.run();
		const until = h.clock() + 90_000_000;
		await second.run();
		await h.restart();
		for (const id of [item.id, second.id])
			expect(await job(id)).toMatchObject({ skipped: "cooldown", retry_at: until });
		expect(calls).toHaveLength(1);
	} finally {
		await h.close();
	}
});

test.each(["parent", "sibling", "duplicate", "late"] as const)(
	"an acknowledgement after handoff handles %s identity",
	async (mode) => {
		const { h, queue, claim, controls, ack, query, job, posts } = await setup();
		try {
			if (mode === "sibling") await (await queue()).run();
			const item = await queue();
			controls.post = async () => {
				if (mode === "duplicate")
					return new Response(JSON.stringify(ack).replace('"id":', '"id":"private","id":'));
				if (mode === "late")
					await h.db.use((db) =>
						db.run(
							sql`UPDATE provider_credential SET ciphertext=NULL,verified_at=NULL,seedream=NULL WHERE provider='toapis'`,
						),
					);
				return Response.json(mode === "parent" ? query : ack);
			};
			await item.run();
			if (mode === "duplicate") {
				await h.restart();
				expect(await claim(item.token)).toEqual({ id: item.id });
			}
			await item.run();
			expect(posts).toHaveLength(mode === "sibling" ? 2 : 1);
			expect(await job(item.id)).toMatchObject(
				mode === "late"
					? { state: "waiting", task_id: "tsk_child" }
					: { state: "unknown", task_id: null },
			);
		} finally {
			await h.close();
		}
	},
);

test("only a local job ID on the Nano draft can select a continuation", async () => {
	const { h, live, parent } = await setup();
	try {
		const input = {
			operationKey: live.key,
			draft: live.draft,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		expect(parseDerivedRequest(input)).toBeTruthy();
		expect(
			parseDerivedRequest({ ...input, draft: { ...live.draft, continues: parent } })?.continues,
		).toBe(parent);
		expect(parseDerivedRequest({ ...input, continues: parent })).toBeNull();
		for (const field of [{ continues: "tsk_parent" }, { previous_task_id: "tsk_parent" }]) {
			expect(parseDerivedRequest({ ...input, ...field })).toBeNull();
			expect(parseDerivedRequest({ ...input, draft: { ...live.draft, ...field } })).toBeNull();
		}
		expect(
			parseDerivedRequest({
				...input,
				draft: {
					...live.draft,
					options: { ...live.draft.options, previous_task_id: "tsk_parent" },
				},
			}),
		).toBeNull();
	} finally {
		await h.close();
	}
});

test.each(["generation", "imageStatus", "catalog"] as const)(
	"withdrawing the %s pin holds a new claim and an unsent job",
	async (field) => {
		const { h, queue, claim, review, withdraw, job, calls } = await setup();
		try {
			const unused = await review();
			if (!unused) throw new Error("Missing unused Review");
			const claimed = await queue();
			withdraw(field);
			expect(await review()).toBeUndefined();
			expect(await claim(unused.token)).toBeUndefined();
			expect(await claim(claimed.token)).toEqual({ id: claimed.id });
			await claimed.run();
			expect((await job(claimed.id))?.skipped).toBe("continuation-unconfirmed");
			expect(calls).toEqual([]);
		} finally {
			await h.close();
		}
	},
);

test("after restart ambiguous child status pauses without accepting billing, links or private echoes", async () => {
	const { h, queue, query, ack, job, withdraw } = await setup();
	try {
		const item = await queue();
		await item.run();
		withdraw();
		await h.restart();
		h.advance(10_000);
		const calls: string[] = [];
		const tracking = createJobTracking(h.db, providerStore(h.db), {
			now: h.clock,
			random: () => 0,
			scheduleRead: () => () => {},
			fetch: async (url) => {
				calls.push(url);
				return Response.json({
					...query,
					...ack,
					billing: { status: "settled", credits: "15", cost_usd: "0.075" },
					metadata: { task_id: query.id },
					error: { message: "earlier private prompt" },
				});
			},
		});
		try {
			await tracking.refresh(item.id);
		} finally {
			tracking.close();
		}
		expect(calls).toEqual(["https://api.toapis.com/v1/images/generations/tsk_child"]);
		expect(await job(item.id)).toMatchObject({
			state: "waiting",
			pause_reason: "unknown-status",
			task_id: "tsk_child",
			billing: null,
		});
		expect(JSON.stringify(await h.summaries())).not.toContain("earlier private prompt");
		h.advance(10_000);
		await h.finish(item.id);
		expect(await job(item.id)).toMatchObject({ state: "completed", task_id: "tsk_child" });
	} finally {
		await h.close();
	}
});

test.each(["rates", "listing"] as const)(
	"refreshing %s invalidates only an unused Review",
	async (refresh) => {
		const { h, review, claim, queue, posts } = await setup();
		try {
			const unused = await review();
			if (!unused) throw Error("Missing offer");
			const child = await queue();
			h.advance(2);
			if (refresh === "rates") h.feeds.toapis = decodeToapisPricingFeed(toapisFeed(toapisSnapshot));
			else
				await h.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=checked_at+1`));
			expect(await claim(unused.token)).toBeUndefined();
			await child.run();
			expect(posts).toHaveLength(1);
		} finally {
			await h.close();
		}
	},
);

test("a readable task without a continuation flag resets the parent's transport backoff", async () => {
	const { h, parent, job, queue, controls, query, posts } = await setup();
	try {
		controls.status = async () => new Response(null, { status: 503 });
		await (await queue()).run();
		expect((await job(parent))?.read_failures).toBe(1);
		controls.status = async () =>
			Response.json({ ...query, result: { ...query.result, continuation_available: undefined } });
		const child = await queue();
		await child.run();
		expect((await job(child.id))?.skipped).toBe("continuation-unconfirmed");
		expect(posts).toHaveLength(0);
		expect((await job(parent))?.read_failures).toBe(0);
	} finally {
		await h.close();
	}
});

test("a lost parent read token rolls back the reservation before any GET", async () => {
	const { h, queue, calls, job, history, controls } = await setup();
	try {
		const item = await queue();
		await controls.loseReadToken("reserve");
		await item.run();
		expect(calls).toEqual([]);
		expect((await job(item.id))?.skipped).toBe("continuation-unconfirmed");
		expect((await history())?.reservation).toBeNull();
	} finally {
		await h.close();
	}
});

test.each(["claim", "reservation", "GET", "GET with lost release", "POST"] as const)(
	"an image listing expiring just before %s stops the follow-up",
	async (stage) => {
		const { h, review, claim, controls, queue, history, calls, get, parent, job } = await setup();
		try {
			h.advance(5000);
			await h.db.use((db) =>
				db.run(sql`UPDATE provider_inventory SET checked_at=${h.clock() + 1 - inventoryFreshMs}`),
			);
			// Pricing follows the inventory read. Let the listing expire before the next
			// clock check, or just after reservation so the pre-GET check must release it.
			if (stage === "claim") {
				const offer = await review();
				if (!offer) throw Error("Missing offer");
				controls.terms = () => h.advance(1);
				expect(await claim(offer.token)).toBeUndefined();
				return;
			}
			const item = await queue();
			const before = await job(parent);
			const lostRelease = stage === "GET with lost release";
			if (lostRelease) await controls.loseReadToken("release");
			let grants = 0;
			controls.terms = () => {
				// Dispatch checks the parent, the submit gate and finally the outgoing body.
				if (++grants !== (stage === "POST" ? 3 : 1)) return;
				if (stage === "GET" || lostRelease) {
					const fresh = h.clock();
					controls.now = () => {
						controls.now = h.clock;
						h.advance(1);
						return fresh;
					};
				} else h.advance(1);
			};
			await item.run();
			expect(calls).toEqual(stage === "POST" ? [get] : []);
			expect((await job(item.id))?.skipped).toBe("continuation-unconfirmed");
			if (lostRelease) {
				const reservation = (await history())?.reservation;
				expect(reservation).toBeTruthy();
				expect((await job(parent))?.read_token).toBe(reservation);
				return;
			}
			expect((await history())?.reservation).toBeNull();
			if (stage !== "POST") {
				expect(await job(parent)).toEqual(before);
				const starts = await h.db.use((db) =>
					db.all(
						sql`SELECT 1 FROM provider_start WHERE kind='query' AND started>=${h.clock() - 1}`,
					),
				);
				expect(starts).toHaveLength(stage === "GET" ? 1 : 0);
			}
		} finally {
			await h.close();
		}
	},
);

test.each([
	"unchanged",
	"refused",
	"limited",
	"expired",
	"deadline",
	"lost token",
	"submit hold",
] as const)("a text handoff waits for a sibling's parent read (%s)", async (outcome) => {
	const { h, queue, controls, query, ack, calls, get, posts, job, history, review } = await setup();
	const release = Promise.withResolvers<void>();
	try {
		const first = await queue();
		const second = await queue();
		const checked = Promise.withResolvers<void>();
		const reading = Promise.withResolvers<void>();
		controls.status = async () => {
			if (calls.length === 1) {
				checked.resolve();
				return Response.json(query);
			}
			reading.resolve();
			await release.promise;
			if (outcome === "limited")
				return new Response(null, { status: 429, headers: { "Retry-After": "10" } });
			if (outcome === "refused")
				return Response.json({
					...query,
					result: { ...query.result, continuation_available: false },
				});
			return Response.json({
				...query,
				expires_at: outcome === "expired" ? h.clock() / 1000 : undefined,
			});
		};
		controls.post = async () => Response.json({ ...ack, id: `tsk_child_${posts.length}` });
		// Start at 23 s so the second GET starts at 28 s, just before the 30 s limit.
		h.advance(23_000);
		const { pending } = await withProviderSendLock(h.db, "toapis", async () => {
			const one = first.run();
			await checked.promise;
			const two = second.run();
			await reading.promise;
			return { pending: Promise.all([one, two]) };
		});
		// Another sender can acquire the lock before the sibling's GET settles.
		const during = await withProviderSendLock(h.db, "toapis", () => job(first.id));
		const before = [...calls];
		expect(
			await h.db.use((db) =>
				db.all(
					sql`SELECT 1 FROM provider_start WHERE kind='submit' AND started>=${h.clock() - 5_000}`,
				),
			),
		).toBeEmpty();
		if (outcome === "lost token") await controls.loseReadToken("release");
		if (outcome === "submit hold")
			await h.db.use((db) =>
				db.run(
					sql`UPDATE provider_gate SET submit_after=${h.clock() + 60_000} WHERE provider='toapis'`,
				),
			);
		if (outcome === "deadline") h.advance(2_000);
		release.resolve();
		await pending;
		expect(before).toEqual([get, get]);
		expect(during?.skipped).toBeNull();
		expect(during?.state).toBe("submitting");
		const checkedSends = ["unchanged", "refused", "limited"].includes(outcome);
		const firstJob = await job(first.id);
		const secondJob = await job(second.id);
		if (checkedSends) expect(firstJob?.state).toBe("waiting");
		else
			expect(firstJob?.skipped).toBe(
				outcome === "submit hold" ? "cooldown" : "continuation-unconfirmed",
			);
		if (outcome === "unchanged") expect(secondJob?.state).toBe("waiting");
		else
			expect(secondJob?.skipped).toBe(
				outcome === "refused"
					? "continuation-refused"
					: outcome === "limited" || outcome === "submit hold"
						? "cooldown"
						: "continuation-unconfirmed",
			);
		if (outcome === "lost token") {
			expect((await history())?.reservation).toBeTruthy();
			expect(await review()).toBeUndefined();
		}
		expect(posts).toHaveLength(outcome === "unchanged" ? 2 : checkedSends ? 1 : 0);
		expect(calls).toHaveLength(2 + posts.length);
	} finally {
		release.resolve();
		await h.close();
	}
});

test("text Review and Queue accept a live parent read until its reservation expires", async () => {
	const { h, queue, controls, query, review, claim, calls, get } = await setup();
	const reader = await queue();
	const offered = await review();
	const unused = await review();
	if (!offered || !unused) throw Error("Missing Review");
	const begun = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	controls.status = async () => {
		begun.resolve();
		await release.promise;
		return Response.json(query);
	};
	const pending = reader.run();
	try {
		await begun.promise;
		const fresh = await review();
		const accepted = await claim(offered.token);
		h.advance(15_000);
		expect(await review()).toBeUndefined();
		expect(await claim(unused.token)).toBeUndefined();
		expect(calls).toEqual([get]);
		expect({ review: !!fresh, claim: !!accepted?.dispatch }).toEqual({ review: true, claim: true });
	} finally {
		release.resolve();
		await pending;
		await h.close();
	}
});
