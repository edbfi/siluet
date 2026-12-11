import { expect, test } from "bun:test";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import bundledPrice from "../../../../../pricing/v1/poyo.json";
import bundledBasis from "../../../../../pricing/v1/poyo-basis.json";
import { gifForReview, gifMarker } from "../../../../../tests/fixtures/bria-gif";
import { localWebp } from "../../../../../tests/fixtures/local-webp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { pinnedAddress } from "../../../../../tests/fixtures/pinned-post";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { briaWebpKey, qwenWebpKey } from "../../../shared/image-studio/local-webp";
import { maxLocalGifBytes } from "../../../shared/media-staging/limits";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { imageJobStore } from "../../db/image-job-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { pinUploadPost } from "../../providers/upload-post";
import { readLog } from "../diagnostics/log";
import { createDiagnostics } from "../diagnostics/recorder";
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

test("Bria admits a staged GIF at the byte ceiling in its sole reference slot", () => {
	const stage: StageDescriptor = {
		draft: crypto.randomUUID(),
		handle: crypto.randomUUID(),
		deadline: Date.now() + 60_000,
		mime: "image/gif",
		size: maxLocalGifBytes,
		digest: "a".repeat(64),
		transform: "none",
	};
	const request = requestFor(stage);
	const link = { kind: "url", url: "https://files.example.org/other.png" };
	const refused = [
		requestFor({ ...stage, size: maxLocalGifBytes + 1 }),
		{ ...request, draft: { ...request.draft, references: [...request.draft.references, link] } },
		{ ...request, draft: { ...request.draft, guides: [link] } },
		...[
			{ ...briaWebpKey, model: "seedream-5.0-pro-edit", operation: "reference-image-edit" },
			{ ...briaWebpKey, operation: "reference-image-edit" },
			{ ...briaWebpKey, route: "POST /v1/images/generations" },
			qwenWebpKey,
		].map((key) => ({
			...request,
			operationKey: key,
			draft: { ...request.draft, model: key.model, operation: key.operation },
		})),
	];
	for (const action of ["review", "submit"] as const) {
		for (const candidate of refused) expect(parseFileRequest(candidate, action)).toBeNull();
		expect(parseFileRequest(request, action)).toMatchObject({
			key: briaWebpKey,
			files: [{ position: 1, stage }],
		});
	}
});

// Official Bria GIF route sources fetched 2026-12-11. The M6 input, upload and status contract still matches.
// https://docs.poyo.ai/api-manual/image-series/bria-rmbg-3-0.md
// a179cea61c53210d42b3f9d798c983b973b75b3cfcc7b1df04b94c7ce1625aea
// https://docs.poyo.ai/api-manual/file-series/upload-stream.md
// 3211049805b24832606b766a66fcc59a7feac5599106e5bcfd3116155bb20499
// https://docs.poyo.ai/api-manual/task-management/status.md
// 540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb
// GIF qualification for image_urls[0] (single-frame-gif-v1), tested without provider calls:
// https://github.com/edbfi/siluet/actions/runs/48774670072
// Head 111b1405a735819efd9b051e3aa1a53674585b48, tree c88ca76f3d41d70848b883b9ca82a53293769de6.
// Both full Gallery jobs passed (Chromium 13m28, Firefox 11m16) and all 24 resource cases
// passed (Linux x64 1,650 MiB, Linux arm64 1,741 MiB, macOS arm64 1,547 MiB; maximum 1,030 ms).
const formats = ["webp", "gif"] as const;
type Format = (typeof formats)[number];
const input = async (format: Format, lossless: boolean) => {
	if (format === "webp") return localWebp(lossless);
	const { original, cleaned } = gifForReview();
	return { buffer: original, cleaned };
};
test.each(formats.flatMap((format) => [true, false].map((known) => [format, known] as const)))(
	"Bria %s known-price=%s binds D4 and requires unknown-price consent separately",
	async (format, known) => {
		const directory = await createOwnerDirectory();
		const installation = await openRuntimeInstallation(directory);
		const now = Date.parse(bundledPrice.confirmedAt);
		try {
			const owner = {
				owner: "creator",
				session: "bria-owner-session",
				draft: crypto.randomUUID(),
			};
			await claimOwner(installation, owner.owner, owner.session, now);
			const credentials = providerStore(installation);
			await credentials.save("poyo", "fixture-bria-key", now, false, 0);
			const stages = await openTestStages(installation);
			const signal = new AbortController().signal;
			const prepare = createMediaPreparation(installation);
			const file = await input(format, true);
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
							live.build([`https://files.example.org/bria-fixture.${format}`]),
						);
					} finally {
						await held.release();
					}
				},
				{
					now: () => now,
					loadFeeds: async () =>
						priceAvailable
							? {
									poyo: decodePoyoPricingFeed(bundledPrice) ?? undefined,
									poyoBasis: bundledBasis,
								}
							: {},
				},
			);
			try {
				const review = await queue.review(owner, parse("review", requestFor(stage)));
				if (!("token" in review && "wording" in review)) throw new Error(JSON.stringify(review));
				expect(review).toMatchObject({
					quote: { status: known ? "known" : "unknown" },
					requiresConsent: !known,
					requiresAcknowledgement: true,
				});
				expect(review.wording.samePath).toMatch(
					format === "gif"
						? /^bria-rmbg-3\.0 is verified on Poyo\.ai for local GIF using recording-provider fixtures\./
						: /^bria-rmbg-3\.0 is verified on Poyo\.ai for local WebP\. Options/,
				);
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
						input: { image_urls: [`https://files.example.org/bria-fixture.${format}`] },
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

const outcomes = [
	["rejected upload", 400, "", null, "rejected", null, 0],
	["throttled upload", 429, "", null, "unknown", null, 0],
	["expired receipt", 200, "2000-01-01T04:05:06.731057", null, "rejected", "expired-link", 0],
	["mismatched MIME", 200, "", null, "rejected", "unusable", 0],
	["mismatched size", 200, "", null, "rejected", "unusable", 0],
	["rejected generation", 200, "", 400, "rejected", null, 1],
	["uncertain generation", 200, "", 502, "unknown", null, 1],
	["accepted task", 200, "", 200, "waiting", null, 1],
] as const;

const receiptCases = formats.flatMap((format) =>
	outcomes.flatMap(([label, status, ...outcome]) => {
		const modes = format === "gif" && status !== 200 ? ["original", "cleaned"] : ["cleaned"];
		return modes.map((mode) => [format, label, mode, status, ...outcome] as const);
	}),
);

test.each(receiptCases)(
	"Bria %s %s (%s) preserves the job across restart",
	async (format, label, mode, uploadStatus, expiry, submitStatus, state, stop, posts) => {
		const clean = mode === "cleaned";
		const directory = await createOwnerDirectory();
		let installation = await openRuntimeInstallation(directory);
		const now = Date.parse(bundledPrice.confirmedAt);
		let clock = now;
		let diagnostics = await createDiagnostics(directory, {
			clock: { now: () => clock },
			interval: null,
		});
		const owner = {
			owner: "creator",
			session: "bria-receipt-session",
			draft: crypto.randomUUID(),
		};
		const file = await input(format, false);
		const mime = `image/${format}`;
		const echoesMetadata = format === "gif" && uploadStatus !== 200;
		const marker = clean ? "slttestgif12" : gifMarker;
		// Global palette starts at byte 13. These bytes survive validated lossless cleaning.
		if (echoesMetadata && clean) {
			file.buffer.write(marker, 13);
			file.cleaned.write(marker, 13);
		}
		const expectedBytes = clean ? file.cleaned : file.buffer;
		const url = `https://files.example.org/bria-receipt.${format}?sig=fixture-bria-only`;
		const uploads: File[] = [];
		const requests: unknown[] = [];
		const fetch: CheckFetch = async (target, init) => {
			if (target === "https://api.poyo.ai/api/common/upload/stream") {
				expect(init.method).toBe("POST");
				const form = await new Response(init.body, { headers: init.headers }).formData();
				expect([...form.keys()]).toEqual(["file"]);
				const part = form.get("file");
				if (!(part instanceof File)) throw new Error("Expected an uploaded file.");
				uploads.push(part);
				if (echoesMetadata) {
					expect(Buffer.from(await part.arrayBuffer()).includes(marker)).toBe(true);
					const headers = { "x-request-id": marker };
					if (uploadStatus === 429 && uploads.length === 1)
						return new Response(marker, {
							status: uploadStatus,
							headers: { ...headers, "content-type": `text/${marker}` },
						});
					return Response.json(
						{
							success: false,
							code: uploadStatus,
							error: { message: marker, type: marker, reason: marker },
							request_id: marker,
						},
						{ status: uploadStatus, headers },
					);
				}
				if (uploadStatus !== 200)
					return Response.json({ success: false, code: uploadStatus }, { status: uploadStatus });
				return Response.json({
					success: true,
					code: 200,
					data: {
						file_id: "fixture-bria-file",
						file_url: url,
						mime_type: label === "mismatched MIME" ? "image/png" : mime,
						file_size: part.size + Number(label === "mismatched size"),
						...(expiry ? { expires_at: expiry } : {}),
					},
				});
			}
			if (target === "https://api.poyo.ai/api/generate/submit") {
				expect(init.method).toBe("POST");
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
					record: diagnostics.record,
					pin: async (endpoint, bound) =>
						typeof bound === "number"
							? fetch
							: pinUploadPost(endpoint, bound.bounds, {
									facts: bound.facts,
									now: bound.now,
									signal: bound.signal,
									resolve: async () => pinnedAddress,
									send: (_target, init) => fetch(endpoint, init),
								}),
				}),
				{ now: () => now, loadFeeds: async () => ({}) },
			);
			return { stages, queue };
		};
		try {
			await claimOwner(installation, owner.owner, owner.session, now);
			if (!clean) await mediaCleaning(installation).set(false, 0);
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
			if (!("jobId" in accepted)) throw new Error(JSON.stringify(accepted));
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
			for (const upload of uploads) {
				expect(upload).toMatchObject({ name: `reference.${format}`, type: mime });
				expect(Buffer.from(await upload.arrayBuffer())).toEqual(expectedBytes);
			}
			expect(requests).toEqual(
				posts ? [{ model: "bria-rmbg-3.0", input: { image_urls: [url] } }] : [],
			);
			if (echoesMetadata) {
				await diagnostics.flush();
				const folder = join(directory, "diagnostics");
				const names = await readdir(folder);
				expect(names).toContain("diagnostics.db");
				for (const name of names.filter((file) => file.startsWith("diagnostics.db"))) {
					expect((await readFile(join(folder, name))).includes(marker)).toBe(false);
				}
				const generation = diagnostics.generation;
				await diagnostics.close();
				diagnostics = await createDiagnostics(directory, {
					clock: { now: () => clock },
					interval: null,
				});
				expect(diagnostics.generation).toBe(generation);
				const page = await readLog(
					diagnostics,
					new URLSearchParams({ job: accepted.jobId, report: "latest" }),
				);
				expect(JSON.stringify(page.events)).not.toContain(marker);
				const failures = page.events
					.filter(({ type }) => type === "upload.attempt.failed" || type === "upload.failed")
					.toReversed();
				expect(failures).toHaveLength(sentUploads);
				const reason = uploadStatus === 429 ? "throttled" : "validation";
				for (const [index, event] of failures.entries())
					expect(event).toMatchObject({
						type: index + 1 === sentUploads ? "upload.failed" : "upload.attempt.failed",
						attempt: { n: index + 1, of: 6 },
						http: { status: uploadStatus },
						detail: {
							mime,
							bytes: expectedBytes.length,
							bytesRead: expectedBytes.length,
							reason,
							providerTextWithheld: true,
						},
						ids: { providerRequest: null },
						providerCode: null,
						excerpt: null,
					});
				const reports = [
					{ selector: "latest", attempt: sentUploads },
					...failures.map((event, index) => {
						const id = page.reportIds[event.id];
						expect(id).toBe(`${generation}.${event.id}`);
						return { selector: id, attempt: index + 1 };
					}),
				];
				for (const { selector, attempt } of reports) {
					const { report } = await readLog(
						diagnostics,
						new URLSearchParams({ job: accepted.jobId, report: selector }),
					);
					if (!report || typeof report === "string") throw new Error("Missing support report.");
					expect(report.text).not.toContain(marker);
					expect(report.text).toContain("Provider text withheld.");
					expect(report.text).toContain(`Last HTTP status: ${uploadStatus}`);
					expect(report.text).toContain(`Attempts: ${attempt} of 6`);
					expect(report.text).toContain(`Siluet reason: ${reason}`);
					expect(report.text).toContain(
						`File: ${mime} · ${expectedBytes.length} bytes · ${expectedBytes.length} read by the transfer`,
					);
				}
			}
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
			await diagnostics.close();
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
