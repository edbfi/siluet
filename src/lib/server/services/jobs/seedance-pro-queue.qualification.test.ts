import { expect, test } from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { seedancePreloadReady } from "../../../../../tests/fixtures/seedance-preload";
import { withSeedanceRequest } from "../../../../../tests/fixtures/seedance-request";
import { fileDispatchLimit } from "../../../shared/activity/activity";
import { claimDraftMember, DraftContractChanged } from "../../db/draft-batch";
import { fileAttemptStore } from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { createDraftBatches } from "../file-edit/draft-batches";
import type { ResolvedDraft } from "../file-edit/draft-identity";
import type { DraftTerms } from "../file-edit/numbered-copies";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { activeSeedanceStamp } from "../queue/contracts/shared-video-binding";
import { sharedDispatchProof } from "../queue/contracts/shared-video-claim";
import type { VideoTarget } from "../queue/video";
import {
	balance,
	balancePath,
	claimTrial,
	created,
	due,
	key,
	model,
	openDelivery,
	proTarget,
	sentAt,
	stampedSuite,
	submitPath,
	task,
	trackJobs,
	trialQueue,
	trialRequest,
	wire,
	withJobs,
} from "./seedance-pro.fixture";
import { otherStamp } from "./seedance-pro-save.fixture";
import { type SendCommand, type SendPoint, sendMarker } from "./seedance-pro-send-crash.fixture";
import { createJobTracking } from "./tracking";

type Dispatch = (id: string, key: string, target: VideoTarget, proof?: string) => Promise<unknown>;

/** Queue and Jobs together, as the archive runs them. */
async function openQueue(
	f: DeliveryFixture,
	{ before, ...options }: { before?: (send: Dispatch) => Dispatch; stamp?: string } = {},
) {
	const creds = providerStore(f.db);
	if ((await creds.revision("poyo")) < 2) await creds.save("poyo", key, created, true, 1);
	const requests: string[] = [];
	const bodies: unknown[] = [];
	wire.send = async (url, init) => {
		const { pathname } = new URL(url);
		requests.push(pathname);
		if (pathname === balancePath) return balance();
		bodies.push(JSON.parse(String(init.body)));
		const task_id = bodies.length === 1 ? task : `${task}-${bodies.length}`;
		return Response.json({ code: 200, data: { task_id } });
	};
	const control = { time: sentAt };
	const armed: number[] = [];
	const jobs = createJobTracking(f.db, creds, {
		now: () => control.time,
		random: () => 0,
		scheduleRead: (_run, delay) => {
			armed.push(control.time + delay);
			return () => {};
		},
		fetch: async () => {
			requests.push("ordinary");
			throw Error("ordinary");
		},
		offlinePro: { enabled: seedancePreloadReady, request: withSeedanceRequest },
	});
	const drafts = { batches: createDraftBatches(10, () => control.time), runtime: "archive" };
	const send: Dispatch = (...args) => jobs.dispatchVideo(...args);
	const dispatch = before ? before(send) : send;
	const queue = await trialQueue(f.db, async (...args) => void (await dispatch(...args)), {
		now: () => control.time,
		drafts,
		...options,
	});
	return {
		control,
		creds,
		jobs,
		drafts,
		queue,
		requests,
		bodies,
		armed,
		async [Symbol.asyncDispose]() {
			await jobs.close();
			drafts.batches.shutdown();
		},
	};
}
type Opened = Awaited<ReturnType<typeof openQueue>>;
type Sign = Awaited<ReturnType<typeof claimTrial>>["sign"];

function proStamp() {
	if (!activeSeedanceStamp) throw Error("Missing the trial stamp");
	return activeSeedanceStamp;
}
function withPrompt(prompt: string): VideoTarget {
	const { provider, body } = proTarget();
	return { provider, body: { model, input: { ...body.input, prompt } } };
}

const live = trialRequest();
const composer = (revision = 0) => ({
	session: "session",
	composer: "composer",
	revision,
	attachments: [],
});
/** One Review, with or without a composer tab, and the Queue click that would accept it. */
async function reviewed({ queue }: Opened, editor?: ReturnType<typeof composer>, request = live) {
	const review = await queue.review("owner", request, editor);
	if (!("token" in review)) throw Error("Missing trial Review");
	const terms = "batch" in review ? (review.batch as { terms: DraftTerms }).terms : undefined;
	const accepted = editor && terms && { ...editor, terms, acceptUploadCost: false };
	if (editor && !accepted) throw Error("Missing composer terms");
	const id = review.token.split(".")[0];
	return {
		id,
		terms,
		request: { ...request, token: review.token },
		click: (changed = accepted) =>
			queue.submit("owner", { ...request, token: review.token }, changed),
	};
}
const members = (f: DeliveryFixture) =>
	f.db.use((db) => db.all(sql`SELECT job_id FROM draft_member`));
const row = (f: DeliveryFixture, id: string) =>
	f.db.use((db) => db.get<Record<string, unknown>>(sql`SELECT * FROM image_job WHERE id=${id}`));
const interrupted = {
	state: "rejected",
	skipped: "interrupted",
	dispatch_started_at: null,
	task_id: null,
	wallet_open: 0,
};
const uncertain = { state: "unknown", skipped: null, task_id: null };
/** An ordinary Poyo.ai video whose dispatch was claimed at the same moment. */
const addOrdinary = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline,operation)
			VALUES('ordinary','binding','poyo',2,'{}','submitting',${created},'other',${created + 300_000},'text-to-video')`),
	);
/** Start again on the same files, in the order of owner/runtime.ts. */
async function restart(f: DeliveryFixture) {
	await f.reopenInstallation();
	await fileAttemptStore(f.db, "restarted").recover(due);
	const again = await openQueue(f);
	again.control.time = due;
	await again.jobs.resume();
	return again;
}

stampedSuite("Seedance Pro Queue", () => {
	test.each([true, false])(
		"Queue sends a reviewed trial once, with a composer tab=%s",
		async (tab) => {
			await using f = await openDelivery();
			const editor = tab ? composer() : undefined;
			let first: Awaited<ReturnType<typeof reviewed>>;
			{
				await using s = await openQueue(f);
				first = await reviewed(s, editor);
				expect(await first.click()).toEqual({ jobId: first.id });
				expect(s.requests).toEqual([balancePath, submitPath]);
				expect(s.bodies).toEqual([proTarget().body]);
				expect(s.armed).toEqual([due]);
				expect(await row(f, first.id)).toMatchObject({ state: "waiting", task_id: task });
				// The same click again only returns the job, and a new Review is a new request.
				expect(await first.click()).toEqual({ jobId: first.id });
				expect(s.bodies).toHaveLength(1);
				const second = await reviewed(s, editor);
				expect(second.id).not.toBe(first.id);
				expect(await second.click()).toEqual({ jobId: second.id });
				expect(s.bodies).toHaveLength(2);
				expect(await first.click()).toEqual({ jobId: first.id });
				expect(s.bodies).toHaveLength(2);
			}
			expect(await members(f)).toEqual([]);
			await using again = await restart(f);
			const accepted = editor &&
				first.terms && { ...editor, terms: first.terms, acceptUploadCost: false };
			expect(await again.queue.submit("owner", first.request, accepted)).toEqual({
				jobId: first.id,
			});
			expect(again.requests).toEqual([]);
			expect(await members(f)).toEqual([]);
		},
	);

	type Review = Awaited<ReturnType<typeof reviewed>>;
	const old: [string, (s: Opened, review: Review) => unknown][] = [
		["the composer moved on", (s) => reviewed(s, composer(1))],
		[
			"another edit was only observed",
			(s) => s.queue.review("owner", trialRequest(10), composer(1)),
		],
		["its tab closed", ({ drafts }) => drafts.batches.close({ ...composer(), owner: "owner" })],
		[
			"the composer moved on and its tab closed",
			async (s) => {
				await reviewed(s, composer(1));
				s.drafts.batches.close({ ...composer(), owner: "owner" });
			},
		],
		[
			"the same revision now holds another request",
			(s) => reviewed(s, composer(), trialRequest(10)),
		],
		["its session ended", ({ drafts }) => drafts.batches.retireSessions(new Set(["session"]))],
	];
	test.each(old)("a Review from before %s sends nothing", async (_name, move) => {
		await using f = await openDelivery();
		await using s = await openQueue(f);
		const review = await reviewed(s, composer());
		await move(s, review);
		expect(await review.click()).toMatchObject({ error: "stale" });
		expect(s.requests).toEqual([]);
		expect(await imageJobStore(f.db).list()).toEqual([]);
	});

	test("a trial never joins a draft", async () => {
		await using f = await openDelivery();
		const { id } = await claimTrial(f);
		const join = () =>
			f.db.use((db) =>
				db.transaction((tx) => claimDraftMember(tx, "archive", id, "batch", [], () => created), {
					behavior: "immediate",
				}),
			);
		await expect(join()).rejects.toThrow(DraftContractChanged);
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET binding='original-shared-single-v6:broken' WHERE id=${id}`),
		);
		await expect(join()).rejects.toThrow(DraftContractChanged);
		expect(await members(f)).toEqual([]);
	});

	test("a trial takes no place, but composers that hold every place refuse one from a tab", async () => {
		await using f = await openDelivery();
		await using s = await openQueue(f);
		const { batches } = s.drafts;
		const other = { ...composer(), owner: "owner", composer: "other" };
		const draft: ResolvedDraft = {
			provider: "toapis",
			credentialRevision: 1,
			model: "model",
			route: "POST /submit",
			operation: "text",
			contract: "contract",
			prompt: "prompt",
			options: {},
			cleaning: { enabled: true, revision: 1 },
			slots: [],
		};
		for (let n = 1; n <= fileDispatchLimit; n++) {
			const review = batches.review(other, draft);
			if (typeof review === "string") throw Error(review);
			const plan = batches.prepare(other, draft, review.terms, `other-${n}`);
			if (typeof plan === "string") throw Error(plan);
			plan.commit();
		}
		const tab = await reviewed(s, composer());
		expect(await tab.click()).toEqual({ error: "dispatch-full" });
		expect(await row(f, tab.id)).toBeUndefined();
		expect(s.requests).toEqual([]);
		const single = await reviewed(s);
		expect(await single.click()).toEqual({ jobId: single.id });
		batches.release("other-1");
		expect(await tab.click()).toEqual({ jobId: tab.id });
		expect(s.bodies).toHaveLength(2);
		// The trial gave its place back at once, so another request can still take the last one.
		const last = batches.review(other, draft);
		if (typeof last === "string") throw Error(last);
		expect(typeof batches.prepare(other, draft, last.terms, "other-21")).toBe("object");
	});

	test("another build's trial option gets no proof and sends nothing", async () => {
		await using f = await openDelivery();
		const calls: unknown[] = [];
		await using s = await openQueue(f, {
			stamp: otherStamp(proStamp()),
			before:
				(send) =>
				(...args) => {
					calls.push(args);
					return send(...args);
				},
		});
		const review = await reviewed(s, composer());
		expect(await review.click()).toEqual({ jobId: review.id });
		expect(calls).toEqual([]);
		expect(s.requests).toEqual([]);
		expect(await row(f, review.id)).toMatchObject(interrupted);
	});

	type Call = { id: string; key: string; target: VideoTarget; proof?: string };
	const altered: [string, (call: Call, seal: string, sign: Sign) => Partial<Call>][] = [
		["no proof", () => ({ proof: undefined })],
		["another key", () => ({ key: "another-key" })],
		["another request", () => ({ target: withPrompt("changed") })],
		[
			"a proof for another job",
			({ key, target }, seal, sign) => ({
				proof: sharedDispatchProof(sign, crypto.randomUUID(), seal, key, target),
			}),
		],
		[
			"a proof for another seal",
			({ id, key, target }, _seal, sign) => ({
				proof: sharedDispatchProof(sign, id, "0".repeat(64), key, target),
			}),
		],
		[
			"a proof for another key",
			({ id, target }, seal, sign) => ({
				proof: sharedDispatchProof(sign, id, seal, "another-key", target),
			}),
		],
		[
			"a request and proof that were never reviewed",
			({ id, key }, seal, sign) => {
				const target = withPrompt("changed");
				return { target, proof: sharedDispatchProof(sign, id, seal, key, target) };
			},
		],
	];
	test.each(altered)("a send with %s stops before any request", async (_name, alter) => {
		await using f = await openDelivery();
		const { sign, id, current } = await claimTrial(f);
		const seal = JSON.parse((await current()).contract ?? "").seal;
		await using s = await openQueue(f);
		const target = proTarget();
		const call: Call = { id, key, target, proof: sharedDispatchProof(sign, id, seal, key, target) };
		const { proof, ...changed } = { ...call, ...alter(call, seal, sign) };
		await s.jobs.dispatchVideo(changed.id, changed.key, changed.target, proof);
		expect(s.requests).toEqual([]);
		expect(await current()).toMatchObject({ state: "rejected", skipped: "interrupted" });
	});

	const failures: [string, (f: DeliveryFixture, s: () => Opened) => unknown][] = [
		["shutdown", (_f, s) => s().jobs.close()],
		["a lost dispatch call", () => Promise.reject(Error("lost"))],
		[
			"a clock before the claim",
			(_f, s) => {
				s().control.time = sentAt - 1;
			},
		],
		[
			"a failed start",
			(f) =>
				f.db.use((db) =>
					db.run(
						sql`CREATE TRIGGER no_start BEFORE UPDATE OF dispatch_started_at ON image_job BEGIN SELECT RAISE(ABORT,'disk'); END`,
					),
				),
		],
	];
	test.each(failures)(
		"%s between claim and dispatch leaves the trial unsent",
		async (name, fail) => {
			await using f = await openDelivery();
			let id = "";
			{
				const s: Opened = await openQueue(f, {
					before:
						(send) =>
						async (...args) => {
							await addOrdinary(f);
							await fail(f, () => s);
							return send(...args);
						},
				});
				await using _s = s;
				const review = await reviewed(s, composer());
				id = review.id;
				const click = review.click();
				if (/lost|failed/.test(name)) await expect(click).rejects.toThrow();
				else expect(await click).toEqual({ jobId: id });
				expect(s.requests).toEqual([]);
				// The page can say so at once. An ordinary job keeps its own rule.
				// Even a clock that moved back never dates the end before the claim.
				expect(await row(f, id)).toMatchObject({ ...interrupted, submission_recorded_at: sentAt });
				expect(await row(f, "ordinary")).toMatchObject({ state: "submitting" });
				await f.db.use((db) => db.run(sql`DROP TRIGGER IF EXISTS no_start`));
			}
			const before = await row(f, id);
			await using again = await restart(f);
			expect(await row(f, id)).toEqual(before);
			expect(await row(f, "ordinary")).toMatchObject(uncertain);
			expect(again.requests).toEqual([]);
		},
	);

	test("a trial that ends unsent leaves another claimed trial to its own send", async () => {
		await using f = await openDelivery();
		const claimed = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let calls = 0;
		await using s = await openQueue(f, {
			before:
				(send) =>
				async (...args) => {
					if (calls++) throw Error("lost");
					claimed.resolve();
					await release.promise;
					return send(...args);
				},
		});
		const first = await reviewed(s, composer());
		const sending = first.click();
		await claimed.promise;
		const second = await reviewed(s, composer());
		await expect(second.click()).rejects.toThrow("lost");
		expect(await row(f, second.id)).toMatchObject(interrupted);
		release.resolve();
		expect(await sending).toEqual({ jobId: first.id });
		expect(await row(f, first.id)).toMatchObject({ state: "waiting", task_id: task });
		expect(s.bodies).toHaveLength(1);
	});

	test("storage that fails until shutdown still ends as unsent after a restart", async () => {
		await using f = await openDelivery();
		let id = "";
		{
			await using s = await openQueue(f);
			await f.db.use((db) =>
				db.run(
					sql`CREATE TRIGGER no_write BEFORE UPDATE ON image_job BEGIN SELECT RAISE(ABORT,'disk'); END`,
				),
			);
			const review = await reviewed(s, composer());
			id = review.id;
			await expect(review.click()).rejects.toThrow();
			expect(await row(f, id)).toMatchObject({ state: "submitting", dispatch_started_at: null });
			await f.db.use((db) => db.run(sql`DROP TRIGGER no_write`));
			await addOrdinary(f);
		}
		await using again = await restart(f);
		expect(await row(f, id)).toMatchObject(interrupted);
		expect(await row(f, "ordinary")).toMatchObject(uncertain);
		expect(again.requests).toEqual([]);
	});

	test("a claim this build cannot verify is never called unsent", async () => {
		await using f = await openDelivery();
		const { stamp, change, current } = await claimTrial(f);
		const { contract } = await current();
		await change(sql`contract=${contract?.replace(stamp, otherStamp(stamp)) ?? ""}`);
		await using _again = await restart(f);
		expect(await current()).toMatchObject(uncertain);
	});

	const crashes: [SendPoint, string[], object][] = [
		["claim committed", [], interrupted],
		// From its start on, only a recorded answer can show what happened.
		["start committed", [], uncertain],
		["balance requested", [balancePath], uncertain],
		["request sent", [balancePath, submitPath], uncertain],
		["receipt committed", [balancePath, submitPath], { state: "waiting", task_id: task }],
	];
	test.each(crashes)("a server killed with %s never sends twice", async (crash, sent, want) => {
		await using f = await openDelivery();
		let review: Review;
		{
			await using s = await openQueue(f);
			// Without a tab, because the composer lives only in the server's memory.
			review = await reviewed(s);
			await addOrdinary(f);
		}
		await Bun.write(join(f.db.directory, sendMarker), "");
		await f.db.close();
		const { directory } = f.db;
		const command: SendCommand = { directory, now: created, crash, request: review.request };
		const child = Bun.spawn(
			[
				process.execPath,
				join(import.meta.dir, "seedance-pro-send-crash.fixture.ts"),
				JSON.stringify(command),
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, TMPDIR: directory },
				timeout: 30_000,
			},
		);
		const [out, error] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		await child.exited;
		expect(child.signalCode, error).toBe("SIGKILL");
		expect(out.trim().split("\n")).toEqual([
			...sent.map((path) => `request ${path}`),
			`crash ${crash}`,
		]);
		await using again = await restart(f);
		expect(await row(f, review.id)).toMatchObject(want);
		expect(await row(f, "ordinary")).toMatchObject(uncertain);
		expect(again.armed).toEqual("task_id" in want && want.task_id ? [due] : []);
		expect(await again.queue.submit("owner", review.request)).toEqual({ jobId: review.id });
		expect(again.requests).toEqual([]);
	});

	test("Jobs without the trial transport interrupts a queued trial", async () => {
		await using f = await openDelivery();
		await withJobs(
			trackJobs(f, () => sentAt),
			async (jobs) => {
				await using s = await openQueue(f, {
					before: () => (id, secret, target, proof) =>
						jobs.dispatchVideo(id, secret, target, proof),
				});
				const review = await reviewed(s, composer());
				expect(await review.click()).toEqual({ jobId: review.id });
				expect(await row(f, review.id)).toMatchObject({
					state: "rejected",
					skipped: "interrupted",
				});
				expect(s.requests).toEqual([]);
				expect(f.calls).toEqual([]);
			},
		);
	});
});
