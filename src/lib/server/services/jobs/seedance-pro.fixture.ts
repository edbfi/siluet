import { afterEach, beforeEach, describe, expect, setDefaultTimeout } from "bun:test";
import { type SQL, sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { seedanceProTextEvidence } from "../../../../../scripts/media-catalog/providers/poyo/seedance-pro-text";
import { task } from "../../../../../tests/fixtures/poyo-video";
import { providerFixtureKeys } from "../../../../../tests/fixtures/provider-connections";
import {
	bindSeedancePreload,
	seedancePreloadReady,
} from "../../../../../tests/fixtures/seedance-preload";
import { withSeedanceRequest } from "../../../../../tests/fixtures/seedance-request";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { nextProviderStart } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import type { TaskObservation } from "../../providers/image-job";
import { type DeliveryFixture, openDelivery } from "../gallery/original-delivery.fixture";
import { createVideoAccess } from "../providers/video-access";
import { activeSeedanceStamp } from "../queue/contracts/shared-video-binding";
import { sharedDispatchProof } from "../queue/contracts/shared-video-claim";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "../queue/derived-video";
import { queryHolds } from "./query-holds";
import { readSeedanceTrial } from "./seedance-status";
import type { ProFixture } from "./seedance-submit";
import { createJobTracking } from "./tracking";

export { openDelivery, task };
export const key = providerFixtureKeys.poyo;
export const model = "seedance-1.0-pro";
export const created = Date.parse(poyo.confirmedAt);
/** When the fixture submission starts. Jobs may first check its status two seconds later. */
export const sentAt = created + 1;
export const due = sentAt + 2000;
export const day = 86_400_000;
export const balancePath = "/api/user/balance";
export const submitPath = "/api/generate/submit";
export const statusPath = `/api/generate/status/${task}`;
export const resultUrl = "https://media.example.org/clip.mov";
export const clip = { file_type: "video", file_url: resultUrl };

/** Skips unless scripts/ci/qualify-seedance-pro.ts has stamped this copy. */
export function stampedSuite(name: string, tests: () => void) {
	describe.skipIf(activeSeedanceStamp === null)(
		`${name} (run scripts/ci/qualify-seedance-pro.ts)`,
		() => {
			beforeEach(() => {
				unexpected.length = 0;
				wire.send = refuse;
			});
			afterEach(() => expect(unexpected).toEqual([]));
			tests();
		},
	);
}

type Send = (url: string, init: RequestInit) => Promise<Response>;
const unexpected: string[] = [];
const refuse: Send = async (url) => {
	unexpected.push(url);
	throw Error("Unexpected request");
};
/** The only transport. Each test sets its replies. No DNS lookup or download can happen. */
export const wire = { send: refuse };
// An unstamped run shares its process with other suites, so leave its globals alone.
if (activeSeedanceStamp !== null) {
	const { SILUET_SEEDANCE_PRO_COMMIT: commit, SILUET_SEEDANCE_PRO_TREE: tree } = process.env;
	if (activeSeedanceStamp !== `${commit} ${tree} seedance-pro-candidate`)
		throw Error("The active stamp does not match the commit under test.");
	setDefaultTimeout(60_000);
	process.env.SILUET_SERVER_HOST = "127.0.0.1";
	const fetch = (url: string, init: RequestInit) => wire.send(url, init);
	const record = Object.assign(Object.create(null), { stamp: activeSeedanceStamp, fetch });
	Object.defineProperty(globalThis, "fetch", { value: fetch, configurable: true });
	Object.defineProperty(globalThis, Symbol.for("siluet.fixture.fetch"), { value: fetch });
	Object.defineProperty(globalThis, Symbol.for("siluet.fixture.seedance"), {
		value: Object.freeze(record),
	});
	if (!bindSeedancePreload(activeSeedanceStamp)) throw Error("Cannot bind the Pro transport.");
}

export const acknowledged = () => Response.json({ code: 200, data: { task_id: task } });
export const balance = () => Response.json({ code: 200, data: { credits_amount: 5 } });
export const limited = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error", message: "fixture" } },
		{ status: 429, headers: { "retry-after": "90" } },
	);
export const status = (state: string, id = task) =>
	Response.json({ code: 200, data: { task_id: id, status: state, credits_amount: 43 } });
export const finished = (files: unknown = [clip]) =>
	Response.json({
		code: 200,
		data: { task_id: task, status: "finished", credits_amount: 43, files },
	});

export const proTarget = (duration = 5, resolution = "1080p") => ({
	provider: "poyo" as const,
	body: {
		model,
		input: { prompt: "harbour", duration, resolution, enable_safety_checker: false },
	},
});

export function trialRequest(duration = 5) {
	const operation = "text-to-video";
	const live = parseDerivedVideoRequest({
		operationKey: { provider: "poyo", model, route: "POST /api/generate/submit", operation },
		draft: { model, operation, prompt: "harbour", options: { duration, resolution: "1080p" } },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw Error("Invalid trial request");
	return live;
}

type QueueArguments = Parameters<typeof createDerivedVideoQueue>;
/** The archive's Queue. `stamp` is the build that offers the trial. */
export function trialQueue(
	db: Installation,
	dispatch: QueueArguments[2],
	{ stamp = activeSeedanceStamp, ...options }: QueueArguments[3] & { stamp?: string | null } = {},
) {
	const evidence = seedanceProTextEvidence();
	if (!stamp || !evidence) throw Error("Missing the trial stamp or evidence");
	return createDerivedVideoQueue(db, createVideoAccess(db, providerStore(db)), dispatch, {
		now: () => created,
		feeds: async () => ({ poyo: decodePoyoPricingFeed(poyo), poyoBasis }),
		seedanceTrial: () => ({ stamp, evidence }),
		...options,
	});
}

/** Queue a signed trial whose dispatch call is lost, so a test can make that call itself. */
export async function claimTrial(f: DeliveryFixture, duration = 5) {
	const stamp = activeSeedanceStamp;
	if (!stamp) throw Error("Missing the trial stamp");
	const creds = providerStore(f.db);
	await creds.save("poyo", key, created, true, 1);
	const live = trialRequest(duration);
	const proofs: (string | undefined)[] = [];
	const queue = await trialQueue(f.db, async (_id, _key, _target, proof) => {
		proofs.push(proof);
	});
	const review = await queue.review("owner", live);
	if (!("token" in review)) throw Error("Missing review token");
	const id = review.token.split(".")[0];
	expect(await queue.submit("owner", { ...live, token: review.token })).toEqual({ jobId: id });
	const current = async () => {
		const job = await imageJobStore(f.db).get(id);
		if (!job) throw Error("Missing Pro job");
		return job;
	};
	const change = (set: SQL) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET ${set} WHERE id=${id}`));
	const { contract } = await current();
	if (!contract) throw Error("Missing sealed trial");
	const sign = await f.db.use(reviewSignerIn);
	const prove = (target: ReturnType<typeof proTarget>) =>
		sharedDispatchProof(sign, id, JSON.parse(contract).seal, key, target);
	const target = proTarget(duration);
	const proof = prove(target);
	expect(proofs).toEqual([proof]);
	return { id, creds, sign, stamp, target, proof, prove, current, change };
}

export const addDraftMember = (f: DeliveryFixture, id: string) =>
	f.db.use((db) =>
		db.run(
			sql`INSERT INTO draft_member(job_id,batch_id,position,owner) VALUES(${id},'draft',1,'owner')`,
		),
	);

type Tracking = NonNullable<Parameters<typeof createJobTracking>[2]>;
type Credentials = Parameters<typeof createJobTracking>[1];

/** Jobs whose ordinary transport is closed. Any attempt to use it shows in the call log. */
export function trackJobs(
	f: DeliveryFixture,
	now: () => number,
	offlinePro?: Tracking["offlinePro"],
	creds: Credentials = providerStore(f.db),
) {
	return createJobTracking(f.db, creds, {
		now,
		random: () => 0,
		scheduleRead: () => {
			f.calls.push("schedule");
			return () => {};
		},
		fetch: async () => {
			f.calls.push("ordinary");
			throw Error("ordinary");
		},
		offlinePro,
	});
}

export async function withJobs<T>(
	jobs: ReturnType<typeof trackJobs>,
	work: (jobs: ReturnType<typeof trackJobs>) => Promise<T>,
) {
	try {
		return await work(jobs);
	} finally {
		await jobs.close();
	}
}

/** Every ordinary way to ask for a task's status, as Jobs and the Save worker use them. */
export async function tryOrdinaryReads(
	jobs: ReturnType<typeof trackJobs>,
	id: string,
	attempt: string,
) {
	await jobs.resume();
	await jobs.refresh(id);
	await jobs.refresh(id, "status");
	await jobs.lookup(id);
	expect(await jobs.refreshPausedSave(id)).toBe(false);
	expect(await jobs.readForSave(id, attempt)).not.toHaveProperty("delivery");
}

export type Reader = Awaited<ReturnType<typeof acceptedTrial>>;

/** Submit a trial through Jobs and return a controllable reader for its first status check. */
export async function acceptedTrial(f: DeliveryFixture, duration = 5) {
	const trial = await claimTrial(f, duration);
	const { id, creds, target, proof, current } = trial;
	wire.send = async (url) => {
		const { pathname } = new URL(url);
		f.calls.push(pathname);
		return pathname === balancePath ? balance() : acknowledged();
	};
	const offlinePro = { enabled: seedancePreloadReady, request: withSeedanceRequest };
	await withJobs(
		trackJobs(f, () => sentAt, offlinePro),
		(jobs) => jobs.dispatchVideo(id, key, target, proof),
	);
	expect(f.calls.splice(0)).toEqual([balancePath, submitPath, "schedule"]);
	const job = await current();
	expect(job).toMatchObject({
		state: "waiting",
		task_id: task,
		wallet_open: 1,
		save_seconds: 10,
		read_token: null,
		next_read_at: due,
	});

	const control = {
		time: due,
		enabled: true,
		closed: false,
		failClock: false,
		credentialDelay: 0,
		beforeVeto: () => {},
		reply: async () => finished(),
		installation: f.db as Installation,
	};
	wire.send = async (url) => {
		f.calls.push(new URL(url).pathname);
		return control.reply();
	};
	const fixture: ProFixture = {
		enabled: () => control.enabled && seedancePreloadReady(),
		request: (invoke, allow) =>
			withSeedanceRequest(invoke, () => {
				control.beforeVeto();
				return allow();
			}),
	};
	const gate = queryHolds();
	const observations: TaskObservation[] = [];
	const options: Omit<Parameters<typeof readSeedanceTrial>[0], "installation"> = {
		fixture,
		closed: () => control.closed,
		credential: async (snapshot, tx) => {
			if (!tx) throw Error("Expected the current connection");
			const value = await creds.credential("poyo", snapshot.revision, "poyo-balance", "job", tx);
			control.time += control.credentialDelay;
			return value;
		},
		now: () => {
			if (control.failClock) throw Error("clock");
			return control.time;
		},
		random: () => 0,
		holdQuery: (provider, observation, observed, interval) => {
			observations.push(observation);
			return gate(provider, observation, observed, interval);
		},
	};
	const read = (snapshot: ImageJob = job, overrides: Partial<typeof options> = {}) =>
		readSeedanceTrial({ ...options, installation: control.installation, ...overrides }, snapshot);
	const starts = () =>
		f.db.use((db) =>
			db.all<{ started: number }>(
				sql`SELECT started FROM provider_start WHERE provider='poyo' AND kind='query' ORDER BY started`,
			),
		);
	const next = (at = control.time) => f.db.use((db) => nextProviderStart(db, "poyo", "query", at));
	return { ...trial, job, control, read, starts, next, observations };
}

/** Only the ten-second reservation may have changed since `prior`. */
export function expectReserved(job: ImageJob, prior: ImageJob, mark = due) {
	expect(job.read_token).toBeTruthy();
	expect(job.read_token).not.toBe(prior.read_token);
	expect(job).toEqual({
		...prior,
		read_token: job.read_token,
		video_observation_id: job.read_token,
		next_read_at: mark + 10_000,
	});
}
