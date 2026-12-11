import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundledPrice from "../../../../../pricing/v1/poyo.json";
import bundledBasis from "../../../../../pricing/v1/poyo-basis.json";
import { localWebp } from "../../../../../tests/fixtures/local-webp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { briaWebpKey } from "../../../shared/image-studio/local-webp";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { imageJobStore } from "../../db/image-job-store";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { createMediaPreparation } from "../media-cleanup/preparation";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const requestFor = (stage: StageDescriptor) => ({
	operationKey: briaWebpKey,
	draft: {
		model: briaWebpKey.model,
		operation: briaWebpKey.operation,
		prompt: "",
		options: {},
		references: [{ kind: "file", stage }],
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const parse = (action: "review" | "submit", value: unknown) => {
	const parsed = parseFileRequest(value, action);
	if (!parsed || !("derived" in parsed)) throw new Error("Missing Bria request.");
	return parsed;
};
const exactClick = (
	review: { token: string; files: { stage: StageDescriptor }[] },
	acceptUnknown = true,
) => ({
	...requestFor(review.files[0].stage),
	token: review.token,
	acceptUnknown,
	acknowledgeD4: true,
});

// Offline Bria route evidence (2026-12-07), from the three pinned official
// OpenAPI/upload/status sources in SPEC-catalog-engine.md. All payloads here are fixtures.
test.each([true, false])(
	"Bria known-price=%s binds D4 and requires unknown-price consent separately",
	async (known) => {
		const directory = await createOwnerDirectory();
		const installation = await openRuntimeInstallation(directory);
		const now = Date.parse(bundledPrice.confirmedAt);
		try {
			const owner = { owner: "creator", session: "bria-owner-session", draft: crypto.randomUUID() };
			await claimOwner(installation, owner.owner, owner.session, now);
			const credentials = providerStore(installation);
			await credentials.save("poyo", "fixture-bria-key", now, false, 0);
			const stages = await openTestStages(installation);
			const signal = new AbortController().signal;
			const prepare = createMediaPreparation(installation);
			const file = await localWebp(true);
			const stage = await prepare(file.buffer, signal, (media, stop) =>
				stages.put(owner, media, stop),
			);
			const calls: unknown[] = [];
			let priceAvailable = known;
			const queue = await createFileQueue(
				installation,
				"runtime",
				stages,
				credentials.credential,
				async (_id, _credential, live, held) => {
					try {
						calls.push(
							new Uint8Array(await held.next(0)),
							live.build(["https://files.example.org/bria-fixture.webp"]),
						);
					} finally {
						await held.release();
					}
				},
				{
					now: () => now,
					loadFeeds: async () =>
						priceAvailable
							? { poyo: decodePoyoPricingFeed(bundledPrice) ?? undefined, poyoBasis: bundledBasis }
							: {},
				},
			);
			try {
				const review = await queue.review(owner, parse("review", requestFor(stage)));
				if (!("token" in review)) throw new Error(JSON.stringify(review));
				expect(review).toMatchObject({
					quote: { status: known ? "known" : "unknown" },
					requiresConsent: !known,
					requiresAcknowledgement: true,
				});
				const valid = exactClick(review, !known);
				const noD4 = { ...valid };
				Reflect.deleteProperty(noD4, "acknowledgeD4");
				expect(await queue.submit(owner, parse("submit", noD4))).toEqual({ error: "invalid" });
				if (!known)
					expect(
						await queue.submit(owner, parse("submit", { ...valid, acceptUnknown: false })),
					).toEqual({ error: "invalid" });
				if (known) {
					priceAvailable = false;
					expect(await queue.submit(owner, parse("submit", valid))).toMatchObject({
						error: "stale",
					});
					priceAvailable = true;
				}
				expect(await imageJobStore(installation).list()).toEqual([]);
				expect(calls).toEqual([]);
				const click = parse("submit", { ...valid, acceptUnknown: true });
				const admitted = await queue.submit(owner, click);
				if (!("jobId" in admitted)) throw new Error(JSON.stringify(admitted));
				const recorded = await installation.use((db) =>
					db.get<{ accepted_unknown: number }>(
						sql`SELECT accepted_unknown FROM image_job WHERE id=${admitted.jobId}`,
					),
				);
				expect(recorded?.accepted_unknown).toBe(Number(!known));
				expect(await queue.submit(owner, click)).toEqual(admitted);
				await queue.close();
				expect(calls[0]).toEqual(new Uint8Array(file.cleaned));
				expect(calls[1]).toMatchObject({
					body: {
						model: "bria-rmbg-3.0",
						input: { image_urls: ["https://files.example.org/bria-fixture.webp"] },
					},
				});
				expect(calls).toHaveLength(2);
			} finally {
				await queue.close();
			}
		} finally {
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test.each([
	["rejected upload", 400, "", null, "rejected", null, 0],
	["throttled upload", 429, "", null, "unknown", null, 0],
	["expired receipt", 200, "2000-01-01T04:05:06.731057", null, "rejected", "expired-link", 0],
	["mismatched receipt", 200, "", null, "rejected", "unusable", 0],
	["rejected generation", 200, "", 400, "rejected", null, 1],
	["uncertain generation", 200, "", 502, "unknown", null, 1],
	["accepted task", 200, "", 200, "waiting", null, 1],
] as const)(
	"Bria %s keeps one attempt across restart",
	async (label, uploadStatus, expiry, submitStatus, state, stop, posts) => {
		const directory = await createOwnerDirectory();
		let installation = await openRuntimeInstallation(directory);
		const now = Date.parse(bundledPrice.confirmedAt);
		let clock = now;
		const owner = { owner: "creator", session: "bria-receipt-session", draft: crypto.randomUUID() };
		const file = await localWebp(false);
		const url = "https://files.example.org/bria-receipt.webp?sig=fixture-bria-only";
		const uploads: File[] = [];
		const requests: unknown[] = [];
		const fetch: CheckFetch = async (target, init) => {
			if (target.endsWith("/stream")) {
				const part = (await new Response(init.body, { headers: init.headers }).formData()).get(
					"file",
				);
				if (!(part instanceof File)) throw new Error("Expected an uploaded file.");
				uploads.push(part);
				if (uploadStatus !== 200)
					return Response.json({ success: false, code: uploadStatus }, { status: uploadStatus });
				return Response.json({
					success: true,
					code: 200,
					data: {
						file_id: "fixture-bria-file",
						file_url: url,
						mime_type: label === "mismatched receipt" ? "image/png" : "image/webp",
						file_size: part.size,
						...(expiry ? { expires_at: expiry } : {}),
					},
				});
			}
			if (target.endsWith("/submit")) {
				requests.push(JSON.parse(String(init.body)));
				return submitStatus === 200
					? Response.json({ code: 200, data: { task_id: "fixture-bria-task" } })
					: Response.json(
							{ code: submitStatus, error: { type: "file_format_error" } },
							{ status: submitStatus ?? 500 },
						);
			}
			throw new Error("Unexpected fixture request.");
		};
		const start = async () => {
			const credentials = providerStore(installation);
			const stages = await openTestStages(installation);
			const queue = await createFileQueue(
				installation,
				"runtime",
				stages,
				credentials.credential,
				fileDispatcher(installation, "runtime", () => {}, {
					now: () => clock,
					random: () => 0,
					// Each retry's wait passes at once on the dispatcher's clock.
					sleep: async (ms) => {
						clock += Math.max(0, ms);
					},
					balance: async () => "18",
					pin: async () => fetch,
				}),
				{ now: () => now, loadFeeds: async () => ({}) },
			);
			return { stages, queue };
		};
		try {
			await claimOwner(installation, owner.owner, owner.session, now);
			await providerStore(installation).save("poyo", "fixture-bria-key", now, false, 0);
			const { queue, stages } = await start();
			const prepared = await createMediaPreparation(installation)(
				file.buffer,
				new AbortController().signal,
				(media, stop) => stages.put(owner, media, stop),
			);
			const review = await queue.review(owner, parse("review", requestFor(prepared)));
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect([uploads.length, requests.length]).toEqual([0, 0]);
			const click = parse("submit", exactClick(review));
			const accepted = await queue.submit(owner, click);
			expect(accepted).toHaveProperty("jobId");
			// Wait for the admitted dispatch before simulating a clean server shutdown.
			for (let tries = 0; tries < 100; tries++) {
				const [job] = await imageJobStore(installation).list();
				if (job?.state === state && (!posts || requests.length === posts)) break;
				await Bun.sleep(5);
			}
			await queue.close();
			const [job] = await imageJobStore(installation).list();
			expect(job).toMatchObject({
				state,
				file_stop: stop,
				task_id: submitStatus === 200 ? "fixture-bria-task" : null,
			});
			expect(JSON.stringify(job)).not.toContain("fixture-bria-only");
			// A throttled upload is retried to the sixth sent attempt; nothing else repeats.
			const sentUploads = uploadStatus === 429 ? 6 : 1;
			expect(uploads).toHaveLength(sentUploads);
			expect(uploads[0]).toMatchObject({ name: "reference.webp", type: "image/webp" });
			expect(Buffer.from(await uploads[0].arrayBuffer())).toEqual(file.cleaned);
			expect(requests).toEqual(
				posts ? [{ model: "bria-rmbg-3.0", input: { image_urls: [url] } }] : [],
			);
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			await providerStore(installation).remove("poyo");
			const restarted = await start();
			try {
				expect(await restarted.queue.submit(owner, click)).toEqual(accepted);
				expect(await imageJobStore(installation).list()).toHaveLength(1);
			} finally {
				await restarted.queue.close();
			}
			expect([uploads.length, requests.length]).toEqual([sentUploads, posts]);
		} finally {
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
