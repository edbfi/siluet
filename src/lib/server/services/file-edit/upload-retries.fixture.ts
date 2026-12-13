// Test-only: one claimed Seedream file job driven through the real upload transport, with a
// scripted provider in place of the network and a fixture clock that every wait advances.
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import type { ImageStageProfile } from "../../../shared/media-staging/descriptor";
import { claimFileSlots } from "../../db/file-attempt";
import { fileDispatchStore } from "../../db/file-dispatch";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import type { Send } from "../../providers/file-post";
import { pinUploadPost } from "../../providers/upload-post";
import type { RecordInput } from "../diagnostics/redaction";
import { fileDispatcher } from "./dispatch";
import { orderedBody, parsedRequest } from "./request.fixture";
import { heldBytes } from "./stages.fixture";
import { createUploadProgress } from "./upload-progress";

export const fixtureKey = "sk-fixture-upload-key-0123456789abcdef";
export const hostedUrl = (n: number) =>
	`https://files.example.org/hosted/upload-${n}-private-signature-abcdef012345?sig=hidden-${n}`;
// Far ahead of the real clock, so receipts the fixtures date relative to it never expire early.
/** Diagnostics keep only UUID job IDs, as the queue issues them. */
export const jobId = "0b6d6b9e-3f0a-4c8e-9d2a-5f1c2e3d4a5b";
export const start = Date.UTC(2099, 0, 1, 12, 0, 0);

/** A provider answer: a response once the body is read, or a failure before or after it. */
export type Reply =
	| {
			status: number;
			body?: unknown;
			text?: string;
			headers?: Record<string, string>;
			/** Answer before reading the request body. */
			early?: boolean;
			/** Fail while the response body is read, after 5 characters or the number given. */
			cut?: boolean | number;
	  }
	| { fail: string; read: boolean }
	| { hang: true };

export const receipt = (provider: "poyo" | "toapis", n = 1, extra: Record<string, unknown> = {}) =>
	({
		status: 200,
		body:
			provider === "poyo"
				? {
						success: true,
						code: 200,
						data: {
							file_id: `f${n}`,
							file_url: hostedUrl(n),
							file_size: 1,
							mime_type: "image/png",
							...extra,
						},
					}
				: {
						success: true,
						data: { id: `f${n}`, url: hostedUrl(n), size: 1, mime_type: "image/png", ...extra },
					},
	}) satisfies Reply;

type Options = {
	files?: number;
	/** Supply prepared bytes at dispatch, after the ordinary request parser. */
	prepared?: { profile: ImageStageProfile; bytes: Uint8Array<ArrayBuffer> };
	onRecord?: (event: RecordInput, clock: { now: number }) => void;
	setup?: (db: Installation) => Promise<void>;
	edit?: () => Promise<{ kind: "unknown" } | { kind: "rejected"; reason: "validation" }>;
	/** Resolves the host; it may advance the clock, as a slow lookup does. */
	dns?: (clock: { now: number }) => Promise<string | undefined>;
	shutdown?: AbortSignal;
	/** Called before each POST is answered, with the 1-based POST number and the clock. */
	onPost?: (n: number, clock: { now: number }, db: Installation) => Promise<void> | void;
	/** Runs during each wait. */
	onSleep?: (db: Installation) => Promise<void>;
	/** Runs inside the first database read after each wait, the gate read, before it reads. */
	onWake?: (clock: { now: number }, db: Installation) => Promise<void> | void;
};

export async function uploadRun(
	provider: "poyo" | "toapis",
	replies: Reply[],
	options: Options = {},
) {
	const directory = await createOwnerDirectory();
	const db = await openInstallation(directory);
	const clock = { now: start };
	const events: RecordInput[] = [];
	const posts: { at: number; host: string | null }[] = [];
	const slept: number[] = [];
	let edits = 0;
	let resolves = 0;
	let balances = 0;
	const files = options.files ?? 1;
	try {
		await providerStore(db).save(provider, fixtureKey, 0, true, 0);
		await db.use((c) =>
			c.transaction(async (tx) => {
				await tx.run(
					sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_dispatch_place)
					VALUES(${jobId},'binding',${provider},1,'{}','submitting',${provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5"},${start},${start + 120_000},'runtime','waiting',1)`,
				);
				await claimFileSlots(
					tx,
					jobId,
					Array.from({ length: files }, (_, i) => i + 1),
					files,
				);
			}),
		);
		await fileDispatchStore(db, "runtime").grant(
			jobId,
			provider,
			() => start,
			() => false,
		);
		await options.setup?.(db);
		const stage = (_: unknown, index: number) => ({
			draft: crypto.randomUUID(),
			handle: crypto.randomUUID(),
			size: 1,
			digest: String(index).repeat(64),
			mime: "image/png" as const,
			transform: "none" as const,
			deadline: start + 10_000_000,
		});
		const live = parsedRequest(
			orderedBody(
				{ ...createSeedreamDraft(provider, "edit"), prompt: "Draw the garden again" },
				Array.from({ length: files }, stage),
				{ acceptUnknown: true },
			),
		);
		const send: Send = async (_target, init) => {
			const reply = replies.shift() ?? { hang: true };
			if ("fail" in reply) {
				if (reply.read) await new Response(init.body).arrayBuffer();
				throw Object.assign(new Error(reply.fail), { code: reply.fail });
			}
			if ("hang" in reply)
				return new Promise<never>((_, reject) =>
					init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
				);
			if (!reply.early) await new Response(init.body).arrayBuffer();
			posts.push({ at: clock.now, host: new Headers(init.headers).get("host") });
			await options.onPost?.(posts.length, clock, db);
			const payload = reply.text ?? (reply.body === undefined ? "" : JSON.stringify(reply.body));
			if (reply.cut)
				return new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(
								new TextEncoder().encode(
									payload.slice(0, typeof reply.cut === "number" ? reply.cut : 5),
								),
							);
							controller.error(new Error("connection lost"));
						},
					}),
					{ status: reply.status, headers: reply.headers },
				);
			return new Response(payload, { status: reply.status, headers: reply.headers });
		};
		const progress = createUploadProgress();
		let woke = false;
		const gated: Installation = options.onWake
			? new Proxy(db, {
					get(target, name) {
						if (name !== "use") return Reflect.get(target, name, target);
						return async (work: Parameters<Installation["use"]>[0]) => {
							if (woke) {
								woke = false;
								await options.onWake?.(clock, target);
							}
							return target.use(work);
						};
					},
				})
			: db;
		const dispatch = fileDispatcher(gated, "runtime", () => {}, {
			now: () => clock.now,
			random: () => 0,
			balance: async () => {
				balances++;
				return balances === 1 ? "10" : "8";
			},
			progress,
			record(event) {
				events.push(event);
				options.onRecord?.(event, clock);
			},
			shutdown: options.shutdown,
			sleep: async (ms) => {
				await options.onSleep?.(db);
				slept.push(ms);
				clock.now += Math.max(0, ms);
				woke = true;
			},
			pin: async (endpoint, bound) => {
				if (typeof bound === "number")
					return async () => {
						throw new Error("The edit is mocked.");
					};
				return pinUploadPost(endpoint, bound.bounds, {
					facts: bound.facts,
					now: bound.now,
					signal: bound.signal,
					resolve: async () => {
						resolves++;
						return options.dns ? options.dns(clock) : "93.184.216.34";
					},
					send,
				});
			},
			async edit() {
				edits++;
				return options.edit ? options.edit() : { kind: "unknown" };
			},
		});
		const prepared = options.prepared;
		const claimed = prepared
			? {
					...live,
					files: live.files.map(({ position, stage }) => ({
						position,
						stage: { ...stage, ...prepared.profile, size: prepared.bytes.length },
					})),
				}
			: live;
		await dispatch(jobId, fixtureKey, claimed, heldBytes(prepared?.bytes ?? new Uint8Array([7])));
		const job = (await imageJobStore(db).get(jobId)) as ImageJob;
		const slots = await db.use((c) =>
			c.all<{ position: number; outcome: string; attempts: number; uncertain: number }>(
				sql`SELECT position,outcome,attempts,uncertain FROM file_slot WHERE job_id=${jobId} ORDER BY position`,
			),
		);
		const gate = await db.use((c) =>
			c.get<{ upload_after: number; submit_after: number }>(
				sql`SELECT upload_after,submit_after FROM provider_gate WHERE provider=${provider}`,
			),
		);
		const windowStarts = await db.use((c) =>
			c.all<{ started: number }>(sql`SELECT started FROM poyo_upload_start ORDER BY started`),
		);
		return {
			job,
			slots,
			gate,
			windowStarts,
			events,
			posts,
			slept,
			edits,
			resolves,
			balances,
			clock,
			progress,
		};
	} finally {
		await db.close();
		await rm(directory, { recursive: true, force: true });
	}
}
