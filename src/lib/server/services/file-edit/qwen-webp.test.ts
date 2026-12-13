import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { localWebp } from "../../../../../tests/fixtures/local-webp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { qwenWebpKey, qwenWebpProfile } from "../../../shared/image-studio/local-webp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { createMediaPreparation } from "../media-cleanup/preparation";
import { createInventory } from "../providers/inventory";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

// Offline contract, 2026-12-10. The model points local references to the image uploader and puts
// its one result under result.data, with expires_at in Unix seconds. The reviewed upload re-pin
// still documents the optional purpose (default generation), one multipart file and id/url/
// mime_type/size. No credential or receipt below came from a live call.
// https://docs.toapis.com/docs/en/api-reference/images/qwen-image-3.0/generation.md
// f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619
// https://docs.toapis.com/docs/en/api-reference/uploads/images.md
// add2b17523bc964d0dc7503f90d2c37742064b76788de4dd08b24b17d8778199
// https://docs.toapis.com/docs/en/api-reference/tasks/image-status.md (re-read 2026-12-11)
// 6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f
// Lines 319–337 describe task identity and states, 359–381 describe the result URL and expiry,
// and 514–522 retain generated images for 30 days.
// Qualification of qwenWebpKey, image_urls[0], in both modes:
// https://github.com/edbfi/siluet/actions/runs/48719605589 (tree e9ab020574bf254c3ce8401111d71f9233e3237c).
const uploadPath = "https://api.toapis.com/v1/uploads/images";
const submitPath = "https://api.toapis.com/v1/images/generations";
const url = "https://receipt.example.org/reference.webp?sig=private-qwen-fixture";
const taskId = "qwen-fixture-task";
const prompt = "Put the lantern beside a book.";
const options = { size: "1:1", resolution: "1K", watermark: false, "metadata.prompt_extend": true };

const request = (stage: StageDescriptor, key: QueueKey = qwenWebpKey) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt,
		options,
		references: [{ kind: "file", stage }],
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const parsed = (action: "review" | "submit", value: unknown) => {
	const result = parseFileRequest(value, action);
	if (!result || !("derived" in result)) throw new Error("Missing derived file request.");
	return result;
};

test.each([
	["cleaning changed", true, 0, 0, null, null],
	["accepted", true, 1, 1, "waiting", null],
	["throttled then accepted", false, 6, 1, "waiting", null],
	["confirmed rejection", false, 1, 1, "rejected", null],
	["uncertain submission", true, 1, 1, "unknown", null],
	["wrong MIME", true, 1, 0, "rejected", "unusable"],
	["wrong size", false, 1, 0, "rejected", "unusable"],
	["expired receipt", true, 1, 0, "rejected", "expired-link"],
	["non-public receipt", true, 1, 0, "rejected", "unusable"],
] as const)(
	"Qwen local WebP %s binds a single reviewed upload and replays without POSTs",
	async (scenario, clean, attempts, generations, state, stop) => {
		const directory = await createOwnerDirectory();
		let db = await openRuntimeInstallation(directory);
		let now = Date.now();
		let sendTime = now;
		const owner = { owner: "creator", session: "qwen-fixture-session", draft: crypto.randomUUID() };
		const uploadBodies: { part: File; keys: string[]; target: string; method: string }[] = [];
		const generationBodies: unknown[] = [];
		const history: string[] = [];
		const image = await localWebp(clean, 384, 384);
		const expected = clean ? image.cleaned : image.buffer;
		const read: CheckFetch = async (target, init) => {
			history.push(target);
			if (target === uploadPath) {
				const parts = await new Response(init.body, { headers: init.headers }).formData();
				const part = parts.get("file");
				if (!(part instanceof File)) throw new Error("Missing multipart file.");
				uploadBodies.push({ part, keys: [...parts.keys()], target, method: init.method ?? "" });
				if (scenario === "throttled then accepted" && uploadBodies.length < attempts)
					return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 });
				return Response.json({
					success: true,
					data: {
						id: "qwen-fixture-upload",
						url: scenario === "non-public receipt" ? "https://localhost/ref.webp" : url,
						mime_type: scenario === "wrong MIME" ? "image/png" : "image/webp",
						size: part.size + Number(scenario === "wrong size"),
						...(scenario === "expired receipt" && { expires_at: "2000-01-01T00:00:00Z" }),
					},
				});
			}
			if (target !== submitPath || init.method !== "POST")
				throw new Error("Unexpected provider route.");
			generationBodies.push(JSON.parse(String(init.body)));
			switch (scenario) {
				case "confirmed rejection":
					return Response.json({ error: { code: "invalid_image" } }, { status: 400 });
				case "uncertain submission":
					return new Response(null, { status: 502 });
				default:
					return Response.json({
						id: taskId,
						object: "generation.task",
						model: qwenWebpKey.model,
						status: "queued",
					});
			}
		};
		let inventoryReads = 0;
		const start = async () => {
			const creds = providerStore(db);
			const inventory = createInventory(db, creds, {
				now: () => now,
				read: async () => {
					inventoryReads++;
					return Response.json({
						success: true,
						object: "list",
						data: [{ id: qwenWebpKey.model }],
					});
				},
			});
			const stages = await openTestStages(db, { now: () => now });
			const settled = Promise.withResolvers<void>();
			const dispatch = fileDispatcher(db, "runtime", () => {}, {
				now: () => sendTime,
				random: () => 0,
				sleep: async (ms) => {
					sendTime += Math.max(0, ms);
				},
				pin: async () => read,
			});
			const queue = await createFileQueue(
				db,
				"runtime",
				stages,
				creds.credential,
				async (...args) => {
					try {
						await dispatch(...args);
					} finally {
						settled.resolve();
					}
				},
				{ inventory, now: () => now, loadFeeds: async () => ({}) },
			);
			return { inventory, stages, queue, settled: settled.promise };
		};
		try {
			await claimOwner(db, owner.owner, owner.session, now);
			await providerStore(db).save("toapis", "fixture-qwen-key", now, false, 0, false, []);
			if (!clean) await mediaCleaning(db).set(false, 0);
			const { inventory, stages, queue, settled } = await start();
			if (scenario === "accepted") now -= inventoryFreshMs;
			await inventory.check("image");
			now = sendTime;
			const prepare = createMediaPreparation(db);
			const signal = new AbortController().signal;
			const stage = await prepare(
				image.buffer,
				signal,
				(media, stop) => stages.put(owner, media, stop),
				undefined,
				qwenWebpProfile,
			);
			const live = request(stage);
			// Other operations, GIF and mixed or multiple references cannot reach Review.
			for (const run of [
				{ ...live, operationKey: { ...qwenWebpKey, route: "POST /v1/videos/generations" } },
				request(stage, { ...qwenWebpKey, model: "qwen-image-3.0-pro" }),
				request(stage, { ...qwenWebpKey, operation: "text-to-image" }),
				{
					...live,
					draft: {
						...live.draft,
						references: [{ kind: "file", stage: { ...stage, mime: "image/gif" } }],
					},
				},
				{
					...live,
					draft: { ...live.draft, references: [...live.draft.references, { kind: "url", url }] },
				},
				{
					...live,
					draft: {
						...live.draft,
						references: [
							...live.draft.references,
							{
								kind: "file",
								stage: { ...stage, handle: crypto.randomUUID(), digest: "0".repeat(64) },
							},
						],
					},
				},
			]) {
				expect(parseFileRequest(run, "review")).toBeNull();
			}
			let review = await queue.review(owner, parsed("review", live));
			expect(history).toEqual([]);
			expect(inventoryReads).toBe(1);
			if (scenario === "accepted") {
				const oversized = await localWebp(true, 3073, 384);
				const unscoped = await prepare(oversized.buffer, signal, (media, stop) =>
					stages.put({ ...owner, draft: crypto.randomUUID() }, media, stop),
				);
				expect(await queue.review(owner, parsed("review", request(unscoped)))).toMatchObject({
					error: "invalid",
					position: 1,
				});
				expect(
					await queue.review(owner, parsed("review", request({ ...stage, size: 10_000_001 }))),
				).toMatchObject({ error: "limit", limit: 10_000_000, position: 1 });
				if (!("token" in review)) throw new Error(JSON.stringify(review));
				expect(review).toMatchObject({ access: { state: "stale" } });
				expect(
					await queue.submit(
						owner,
						parsed("submit", { ...live, token: review.token, acceptUnknown: true }),
					),
				).toEqual({ error: "stale" });
				expect(await imageJobStore(db).list()).toEqual([]);
				expect(history).toEqual([]);
				await inventory.check("image");
				review = await queue.review(owner, parsed("review", live));
				expect(inventoryReads).toBe(2);
			}
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			if (scenario === "accepted" || scenario === "throttled then accepted") {
				const generic = await prepare(image.buffer, signal, (media, stop) =>
					stages.put({ ...owner, draft: crypto.randomUUID() }, media, stop),
				);
				const genericReview = await queue.review(owner, parsed("review", request(generic)));
				if (!("token" in genericReview)) throw new Error(JSON.stringify(genericReview));
				// The signed terms describe the same verified bytes and Qwen bounds from either stage.
				expect(genericReview.token.split(".")[2]).toBe(review.token.split(".")[2]);
				expect(genericReview.files[0].stage).toMatchObject({
					digest: review.files[0].stage.digest,
					mime: review.files[0].stage.mime,
					size: review.files[0].stage.size,
					transform: review.files[0].stage.transform,
				});
				review = genericReview;
			}
			const reviewed = review.files[0].stage;
			expect(review).toMatchObject({
				access: { state: "listed" },
				requiresAcknowledgement: false,
				requiresConsent: true,
				quote: { status: "unknown" },
			});
			expect(reviewed).toMatchObject({
				mime: "image/webp",
				size: expected.length,
				digest: createHash("sha256").update(expected).digest("hex"),
				transform: clean ? "none" : "original",
			});
			const click = { ...request(reviewed), token: review.token, acceptUnknown: true };
			expect(
				await queue.submit(owner, parsed("submit", { ...click, acceptUnknown: false })),
			).toEqual({ error: "invalid" });
			expect(
				await queue.submit(owner, parsed("submit", { ...click, acknowledgeD4: true })),
			).toEqual({ error: "invalid" });
			expect(
				await queue.submit(
					owner,
					parsed("submit", {
						...request({ ...reviewed, digest: "0".repeat(64) }),
						token: review.token,
						acceptUnknown: true,
					}),
				),
			).toEqual({ error: "invalid" });
			expect(await imageJobStore(db).list()).toEqual([]);
			expect(history).toEqual([]);
			if (scenario === "cleaning changed") {
				await mediaCleaning(db).set(false, 0);
				expect(await queue.submit(owner, parsed("submit", click))).toEqual({
					error: "stale",
					positions: [1],
				});
				expect(await imageJobStore(db).list()).toEqual([]);
				expect(history).toEqual([]);
				await queue.close();
				await stages.close();
				return;
			}
			const queued = await queue.submit(owner, parsed("submit", click));
			expect(queued).toHaveProperty("jobId");
			await settled;
			await queue.close();
			await stages.close();
			const [job] = await imageJobStore(db).list();
			expect(job).toMatchObject({
				state,
				file_stop: stop,
				task_id: state === "waiting" ? taskId : null,
			});
			expect(JSON.stringify(job)).not.toContain("private-qwen-fixture");
			expect(history).toEqual([
				...Array(attempts).fill(uploadPath),
				...Array(generations).fill(submitPath),
			]);
			for (const { part, keys, target, method } of uploadBodies) {
				expect(keys).toEqual(["file"]);
				expect(target).toBe(uploadPath);
				expect(method).toBe("POST");
				expect(part).toMatchObject({
					name: "reference.webp",
					type: "image/webp",
					size: expected.length,
				});
				expect(Buffer.from(await part.arrayBuffer())).toEqual(expected);
			}
			expect(uploadBodies).toHaveLength(attempts);
			expect(generationBodies).toEqual(
				generations
					? [
							{
								model: "qwen-image-3.0",
								prompt,
								n: 1,
								disable_nsfw: false,
								size: "1:1",
								resolution: "1K",
								watermark: false,
								metadata: { prompt_extend: true },
								image_urls: [url],
							},
						]
					: [],
			);
			await db.close();
			db = await openRuntimeInstallation(directory);
			await providerStore(db).remove("toapis");
			const restarted = await start();
			expect(await restarted.queue.submit(owner, parsed("submit", click))).toEqual(queued);
			expect(await imageJobStore(db).list()).toHaveLength(1);
			await restarted.queue.close();
			await restarted.stages.close();
			expect(history).toHaveLength(attempts + generations);
		} finally {
			await db.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
