// Local frames on derived Poyo.ai frame rows (G8c): the file Review and claim of a frame request
// with staged JPEG or PNG frames, through the file queue. Every provider answer is a fixture; no
// live call is made. Until H3 Max registers `local frames`, these tests inject the class on the
// rows they read, as G8's tests injected `frames`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import poyoFeed from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { decodePoyoBasis } from "../../../shared/pricing/poyo-basis";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { Submission } from "../../providers/image-job";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import currentManualPins from "../../providers/poyo/review-manuals.json";
import { createPoyoVideo } from "../../providers/poyo/video";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { poyoFeedSha256 } from "../pricing/local-feed";
import type { PromptClaims } from "../prompts/claims";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { derivedVideoRows } from "../queue/derived-video";
import { signedSlots } from "./accepted-binding";
import { fileDispatcher } from "./dispatch";
import { createDraftBatches } from "./draft-batches";
import { inClaim } from "./in-claim.fixture";
import { createFileQueue, type FileQueueOptions } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const credential = "fixture-wan-key";
const prompt = "The lantern drifts from the first frame to the last";
const link = "https://media.example.com/end.png?sig=frame-sentinel";
const ff = "first-frame-to-video" as const;
const flf = "first-and-last-frame-to-video" as const;
const keyOf = (model: string, operation: typeof ff | typeof flf = flf) =>
	({ provider: "poyo", model, route: "POST /api/generate/submit", operation }) as const;
const serverRow = (model: string, operation: typeof ff | typeof flf = flf) => {
	const found = videoQueueRowFor(keyOf(model, operation));
	if (!found) throw new Error(`${model} ${operation} does not queue.`);
	return found;
};

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let uploads: number;
let posts: number;
/** What the dispatcher sent: each upload's digest and each video body, in order. */
let sent: { uploads: string[]; videos: PoyoVideoBody[] };
let beforeUpload: () => Promise<void>;
let submitVideo: (body: PoyoVideoBody) => Promise<Submission>;
const scope = { owner: "creator", session: "frames-session" };

/** The rows a test reads: the projection's, with `local frames` injected unless told otherwise. */
let override: (row: VideoQueueRow) => VideoQueueRow | undefined;
const rows = {
	row: (key: Parameters<typeof derivedVideoRows.row>[0]) => {
		const found = derivedVideoRows.row(key);
		return found && override(found);
	},
	schemas: queueSchemas,
};
const withClass = (row: VideoQueueRow): VideoQueueRow => ({ ...row, localFrames: true });

beforeEach(async () => {
	now = Date.now();
	uploads = 0;
	posts = 0;
	sent = { uploads: [], videos: [] };
	beforeUpload = async () => {};
	submitVideo = async () => ({ kind: "accepted", taskId: "h3-task-1" });
	override = withClass;
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	await providerStore(installation).save("poyo", credential, now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open({
	cacheKey = false,
	feeds = {},
	afterPricing,
	afterWrite,
	drafts = false,
	manualPins,
	prompts,
}: {
	cacheKey?: boolean;
	feeds?: PricingFeeds;
	afterPricing?: () => void;
	afterWrite?: () => void;
	drafts?: boolean;
	manualPins?: FileQueueOptions["manualPins"];
	prompts?: PromptClaims;
} = {}) {
	const store = providerStore(installation);
	const stages = await openTestStages(installation);
	// A cached read keeps the saved key readable after a test edits its row's metadata in place.
	let cached: Awaited<ReturnType<typeof store.credential>> | undefined;
	const credential: typeof store.credential = async (...args) => {
		if (!cacheKey) return store.credential(...args);
		cached ??= await store.credential(...args);
		return cached;
	};
	const batches = drafts ? createDraftBatches(8, () => now) : undefined;
	const options: NonNullable<Parameters<typeof fileDispatcher>[3]> = {
		now: () => now,
		balance: async () => "10",
		async upload(_provider, _key, stage) {
			await beforeUpload();
			uploads++;
			sent.uploads.push((stage as StageDescriptor).digest);
			return {
				kind: "ready",
				url: `https://files.poyo.ai/frame-${uploads}.jpg`,
				...(drafts && { expiresAt: now + 60_000 }),
			};
		},
		async edit() {
			posts++;
			return { kind: "accepted", taskId: "h3-task-1" };
		},
		async video(_key, request) {
			posts++;
			sent.videos.push(request.body);
			return submitVideo(request.body);
		},
	};
	const files = await createFileQueue(
		afterWrite ? inClaim("run", afterWrite)(installation) : installation,
		"runtime",
		stages,
		credential,
		batches
			? { batches, schedule: () => {}, options }
			: fileDispatcher(installation, "runtime", () => {}, options),
		{
			loadFeeds: async () => {
				afterPricing?.();
				return feeds;
			},
			now: () => now,
			videoRows: rows,
			manualPins,
			prompts,
		},
	);
	return {
		stages,
		files,
		batches,
		async close() {
			await files.close();
			batches?.shutdown();
		},
	};
}

/** Stage one image of `width × height` in its own draft, as preparation would. */
async function staged(
	width: number,
	height: number,
	fill = 1,
	extra: Partial<{
		revision: number;
		size: number;
		transform: "none" | "original";
		mime: "image/png" | "image/jpeg";
	}> = {},
) {
	if (!runtime) throw new Error("No runtime.");
	const bytes = new Uint8Array(extra.size ?? 64).fill(fill);
	return runtime.stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			bytes,
			digest: createHash("sha256").update(bytes).digest("hex"),
			size: bytes.length,
			mime: extra.mime ?? "image/jpeg",
			transform: extra.transform ?? "none",
			revision: extra.revision ?? 0,
			rotated: false,
			width,
			height,
		},
		runtime.batches ? { generation: 1 } : {},
	) as Promise<StageDescriptor>;
}

type Frame = StageDescriptor | string;
const frameOf = (frame: Frame) =>
	typeof frame === "string" ? frame : { kind: "file", stage: frame };
function body(
	model: string,
	frames: readonly Frame[],
	options: Record<string, string | number | boolean> = { duration: 5, resolution: "768p" },
	extra: Record<string, unknown> = {},
	operation: typeof ff | typeof flf = frames.length === 1 ? ff : flf,
) {
	return {
		draft: { model, operation, prompt, options, frames: frames.map(frameOf) },
		operationKey: keyOf(model, operation),
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	};
}
function parsed(value: unknown, action: "review" | "submit" = "review") {
	const live = parseFileRequest(value, action);
	if (!live || !("derivedVideoFile" in live) || live.referenceFiles)
		throw new Error(`Not a frame file request: ${JSON.stringify(live)}`);
	return live;
}
async function review(value: unknown) {
	if (!runtime) throw new Error("No runtime.");
	return runtime.files.frames.review(scope, parsed(value)) as Promise<Record<string, unknown>>;
}
const scratchFiles = async () => (runtime ? readdir(runtime.stages.directory) : []);
const tokenTerms = (answer: Record<string, unknown>) => String(answer.token).split(".")[2];

const standard = "kling-3.0/standard";
const o3 = "kling-o3/standard";
const standardOptions = { duration: 3, sound: true };
const kling45 = "kling-4.5-preview";
const draft45 = { resolution: "480p", duration: 10 };
const muse = "muse-video-2";
const hailuo = "hailuo-2.3";
const hailuoStart = { duration: 6, resolution: "768p", prompt_optimizer: false };

describe("Review", () => {
	test("H3 Max FLF binds typed frame slots and returns the files, a redacted preview, the upload disclosure and blockers", async () => {
		runtime = await open();
		const start = await staged(3000, 2000, 1);
		const answer = await review(body("h3-max", [start, start]));
		expect(answer).toMatchObject({
			files: [
				{ position: 1, stage: { handle: start.handle, digest: start.digest } },
				{ position: 2, stage: { handle: start.handle, digest: start.digest } },
			],
			uploads: 1,
			blockers: [],
			requiresConsent: true,
			acceptUnknown: false,
			requiresAcknowledgement: false,
			preview: {
				model: "h3-max",
				input: {
					prompt,
					duration: 5,
					resolution: "768p",
					image_urls: ["[Starting frame upload]", "[Ending frame upload]"],
					enable_safety_checker: false,
				},
			},
			frames: ["Starting frame · local file", "Ending frame · same file as the starting frame"],
		});
		expect(String(answer.token)).toMatch(
			/^derived-video-file1\.[0-9a-f-]{36}\.[0-9a-f]{64}\.[0-9a-f]{64}$/,
		);
		expect(answer.uploadDisclosure).toContain(
			"The starting and ending frames are the same file; Siluet uploads it once.",
		);
		// Only the signed retry statement names how long a repeated upload's copy may remain.
		const repeat =
			"If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times. A repeated upload can leave an extra copy on Poyo.ai, kept for up to 72 hours. The video request is sent once.";
		expect(answer.uploadDisclosure).toContain(repeat);
		const disclosures = (answer.uploadDisclosure as string[])
			.filter((line) => line !== repeat)
			.join(" ");
		expect(disclosures).toMatch(/upload.*then submits one potentially billable video/i);
		expect(disclosures).toContain("Cleaning removed recognized EXIF");
		expect(disclosures).not.toMatch(
			/retention|72 hours|anyone with|upload prices?|upload settlement|potentially billable requests/i,
		);
		expect((answer.wording as { framing: string }).framing).toContain(
			"Siluet checked this starting frame: 3000 × 2000.",
		);
		expect(JSON.stringify(answer)).not.toContain("upload-placeholder");
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("each blocker appears and changes the digest", async () => {
		runtime = await open();
		const start = await staged(2000, 2000);
		const plain = await review(body("h3-max", [start, link]));
		const { save: _save, ...unbounded } = serverRow("h3-max");
		override = () => withClass(unbounded as VideoQueueRow);
		const saveLimit = await review(body("h3-max", [start, link]));
		override = (row) =>
			withClass({
				...row,
				d4: { d4: "closed-absent", closedBy: "both" },
				fixed: { enable_safety_checker: false },
			} as VideoQueueRow);
		const closed = await review({ ...body("h3-max", [start, link]) });
		override = withClass;
		await installation.use((db) =>
			db.run(
				sql`UPDATE provider_credential SET ciphertext=NULL, verified_at=NULL, seedream=NULL WHERE provider='poyo'`,
			),
		);
		const missing = await review(body("h3-max", [start, link]));
		expect((plain.blockers as string[]).length).toBe(0);
		for (const [answer, blocker] of [
			[saveLimit, "Gallery"],
			[closed, "still sends the filtering flag"],
			[missing, "Connect a balance-verified Poyo.ai key in Settings."],
		] as const) {
			expect((answer.blockers as string[]).join(" ")).toContain(blocker);
			expect(tokenTerms(answer)).not.toBe(tokenTerms(plain));
		}
		expect(closed.requiresAcknowledgement).toBe(true);
	});

	test("a starting frame outside the tier's shape answers frame-shape with zero uploads", async () => {
		runtime = await open();
		const wide = await staged(3000, 1000);
		expect(await review(body("h3-max", [wide, link]))).toEqual({
			error: "frame-shape",
			position: 1,
			width: 3000,
			height: 1000,
			tier: "768p",
			message: expect.stringContaining("3000 × 1000 (3:1)"),
		});
		// At 480p the same frame fits (4:1).
		expect(
			await review(body("h3-max", [wide, link], { duration: 5, resolution: "480p" })),
		).toHaveProperty("token");
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("a shape-checked row whose body and fixed values name no tier answers invalid", async () => {
		runtime = await open();
		const start = await staged(2000, 2000);
		override = (row) =>
			withClass({
				...row,
				fields: row.fields.filter(({ wire }) => wire !== "resolution"),
				cells: undefined,
				price: undefined,
			} as VideoQueueRow);
		expect(await review(body("h3-max", [start, link], { duration: 5 }))).toEqual({
			error: "invalid",
		});
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test.each(["happywan", "happywan-prime"])(
		"%s cannot stage a local start, pair or mixed pair",
		async (model) => {
			runtime = await open();
			override = (row) => row;
			const start = await staged(640, 640);
			const end = await staged(720, 720);
			for (const frames of [[start], [start, link], [link, end], [start, end]])
				expect(
					await review(
						body(model, frames, {
							duration: 5,
							resolution: "1080p",
							aspect_ratio: "16:9",
							generate_audio: true,
						}),
					),
				).toMatchObject({ error: "invalid" });
			expect([uploads, posts]).toEqual([0, 0]);
		},
	);

	test("without the local frames class the answer names it, with zero uploads", async () => {
		runtime = await open();
		override = ({ localFrames: _qualified, ...row }) => row;
		const start = await staged(2000, 2000);
		expect(await review(body("h3-max", [start, link]))).toEqual({
			error: "invalid",
			reason: "class not yet qualified: local frames",
		});
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("mixed pairs: only a local starting frame is checked and its size stated", async () => {
		runtime = await open();
		const end = await staged(3000, 1000, 2);
		// A link starting frame keeps G8's statement, even with a local ending frame outside the shape.
		const linked = await review(body("h3-max", [link, end]));
		expect((linked.wording as { framing: string }).framing).toContain(
			"Siluet sends linked frames without opening them.",
		);
		const start = await staged(2000, 3000, 3);
		const local = await review(body("h3-max", [start, link]));
		expect((local.wording as { framing: string }).framing).toContain(
			"Siluet checked this starting frame: 2000 × 3000.",
		);
		expect((local.wording as { framing: string }).framing).toContain(
			"Siluet sends the ending frame link without opening it.",
		);
		// Explicit-ratio rows report the checked dimensions without imposing a shape gate.
		const tall = await staged(1000, 4000, 4);
		const seedance = await review(
			body("seedance-2", [tall, link], {
				aspect_ratio: "16:9",
				duration: 4,
				generate_audio: false,
				resolution: "480p",
			}),
		);
		expect(seedance).toHaveProperty("token");
		expect(seedance.wording).toMatchObject({
			selection: "Selected output · 480p · 16:9",
			framing: expect.stringContaining("1000 × 4000"),
		});
	});

	test.each(["h3-max", "veo3.1-fast-official", "veo3.1-quality-official", kling45])(
		"%s answers 413 with the oversized slot before anything is read",
		async (model) => {
			runtime = await open();
			const big = await staged(2000, 2000, 5, { size: 10_000_001 });
			expect(
				await review(
					body(
						model,
						[link, big],
						model === kling45
							? draft45
							: model === "h3-max"
								? undefined
								: { resolution: "1080p", aspect_ratio: "16:9", duration: 4, sound: true },
					),
				),
			).toEqual({
				error: "limit",
				provider: "poyo",
				limit: 10_000_000,
				size: 10_000_001,
				position: 2,
			});
		},
	);

	test("a changed setting, an expired stage and a changed tier stale the Review", async () => {
		runtime = await open();
		const shared = await staged(2000, 2000, 6, { revision: 0 });
		const first = await review(body("h3-max", [shared, shared]));
		const lower = await review(
			body("h3-max", [shared, shared], { duration: 5, resolution: "480p" }),
		);
		expect(tokenTerms(lower)).not.toBe(tokenTerms(first));
		// The setting moved on: every slot of that handle is named.
		await mediaCleaning(installation).set(false, 0);
		expect(await review(body("h3-max", [shared, shared]))).toEqual({
			error: "stale",
			positions: [1, 2],
		});
		await mediaCleaning(installation).set(true, 1);
		await runtime.stages.discardDraft({ ...scope, draft: shared.draft });
		expect(await review(body("h3-max", [shared, link]))).toEqual({
			error: "stale",
			positions: [1],
		});
	});
});

describe("claim and dispatch", () => {
	async function reviewClick(
		model: string,
		frames: readonly Frame[],
		options?: Record<string, string | number | boolean>,
	) {
		const reviewed = await review(body(model, frames, options));
		if (!("token" in reviewed)) throw new Error(`No Review: ${JSON.stringify(reviewed)}`);
		const stages = new Map(
			(reviewed.files as { position: number; stage: StageDescriptor }[]).map(
				({ position, stage }) => [position, stage],
			),
		);
		return body(
			model,
			frames.map((frame, index) =>
				typeof frame === "string" ? frame : (stages.get(index + 1) ?? frame),
			),
			options,
			{ token: reviewed.token, acceptUnknown: reviewed.requiresConsent === true },
		);
	}

	/** Review, accept the terms and Queue; returns the claim's answer and the click. */
	async function queueFrames(
		model: string,
		frames: readonly Frame[],
		options?: Record<string, string | number | boolean>,
		between: () => unknown = () => {},
	) {
		if (!runtime) throw new Error("No runtime.");
		const click = { ...(await reviewClick(model, frames, options)), acceptTerms: true };
		await between();
		const answer = (await runtime.files.frames.submit(scope, parsed(click, "submit"))) as Record<
			string,
			unknown
		>;
		if ("jobId" in answer) await dispatched(String(answer.jobId));
		return { answer, click };
	}
	const job = (id: string) =>
		installation.use((db) =>
			db.get<{
				file_phase: string | null;
				video_terms: string | null;
				save_seconds: number | null;
				contract: string | null;
				file_references: number | null;
				file_stop: string | null;
				file_stop_slot: number | null;
				rejection: string | null;
				state: string;
				poll_deadline: number;
				created_at: number;
			}>(sql`SELECT * FROM image_job WHERE id=${id}`),
		);
	const slots = (id: string) =>
		installation.use((db) =>
			db.all<{ position: number; outcome: string }>(
				sql`SELECT position,outcome FROM file_slot WHERE job_id=${id} ORDER BY position`,
			),
		);
	/** Wait until the dispatcher has settled the job's upload and video boundary. */
	async function dispatched(id: string) {
		for (let wait = 0; wait < 400; wait++) {
			const phase = (await job(id))?.file_phase;
			if (phase && !["waiting", "claimed", "uploading", "uploaded", "editing"].includes(phase))
				return;
			await Bun.sleep(5);
		}
	}

	const pricedAt = (instant: number) => {
		const observed = new Date(instant).toISOString().replace(/\.\d{3}Z$/, "Z");
		const poyo = decodePoyoPricingFeed({
			...poyoFeed,
			sourceDate: observed,
			confirmedAt: observed,
		});
		if (!poyo) throw new Error("Missing test pricing feed");
		return { poyo, poyoBasis: { ...poyoBasis, feedSha256: poyoFeedSha256(poyo) } };
	};

	const pixverse = "pixverse-v7";
	const pixverseOptions = { resolution: "720p", duration: 5, generate_audio: false };

	test.each([
		["480p", 1200],
		["720p", 800],
	] as const)(
		"PixVerse V7 checks both oriented %s limits at Review and rechecks at claim",
		async (tier, edge) => {
			runtime = await open();
			const options = { ...pixverseOptions, resolution: tier };
			override = (row) => row;
			for (const [width, height] of [
				[edge, 300],
				[300, edge],
			]) {
				const frame = await staged(width, height);
				expect(await review(body(pixverse, [frame], options))).toMatchObject({
					token: expect.any(String),
					wording: { framing: expect.stringContaining(`${width} × ${height}`) },
				});
			}
			for (const [width, height] of [
				[edge + 1, 300],
				[300, edge + 1],
			]) {
				const frame = await staged(width, height);
				const refusal = {
					error: "frame-shape",
					position: 1,
					width,
					height,
					tier,
					message: expect.stringContaining(
						tier === "720p" ? "choose 480p (1:4 to 4:1)" : "Crop it to an allowed shape.",
					),
				};
				expect(await review(body(pixverse, [frame], options))).toMatchObject(refusal);
				// A Review issued before the shape restriction cannot bypass the claim check.
				override = (row) => ({ ...row, following: undefined });
				const click = await reviewClick(pixverse, [frame], options);
				override = (row) => row;
				const accepted = parsed({ ...click, acknowledgeD4: true, acceptTerms: true }, "submit");
				expect(await runtime.files.frames.submit(scope, accepted)).toMatchObject(refusal);
			}
			expect([uploads, posts]).toEqual([0, 0]);
		},
	);

	test.each([
		[standard, "ready"],
		[standard, "pending"],
		[o3, "pending"],
		[kling45, "ready"],
		[kling45, "pending"],
		[muse, "ready"],
		[muse, "pending"],
		[hailuo, "pending"],
	])("%s signs a %s frame Review only while its approval is current", async (model, state) => {
		let change: typeof override = (row) => row;
		runtime = await open({
			afterPricing: () => {
				override = change;
			},
		});
		const frame = await staged(300, 750);
		const request =
			model === standard || model === o3
				? body(model, [frame, link], standardOptions)
				: model === kling45
					? body(model, [link, frame], draft45)
					: body(model, [frame], model === hailuo ? hailuoStart : { duration: 5 });
		const ask = () =>
			runtime?.files.frames.review(
				state === "pending"
					? {
							...scope,
							pending: { handles: new Set([frame.handle]), unresolved: [], ratioChosen: false },
						}
					: scope,
				parsed(request),
			);
		const reviewed = await ask();
		expect(reviewed).toHaveProperty("token");
		expect(reviewed).not.toHaveProperty("preview.input.aspect_ratio");
		if (model === hailuo) {
			expect(reviewed).toMatchObject({
				wording: {
					framing: expect.stringMatching(/Leonardo.*2:5.*5:2.*1,920.*preparation finishes.*charg/i),
				},
			});
			expect(JSON.stringify(reviewed)).not.toContain("query and fragment");
		}
		if (model === standard || model === o3) {
			const text = JSON.stringify(reviewed);
			if (model === o3) {
				expect(text).toContain("Runway");
				expect(text).toContain("Poyo.ai may deliver");
				expect(text).toContain("1,920 px per edge and 2,073,600 px");
				expect(text).not.toContain("1,280 px per edge");
			}
			expect(text).toContain("3:8 and 8:3");
			expect(text).toContain("still charged");
			expect(text).toContain(state === "pending" ? "when preparation finishes" : "300 × 750");
			if (state === "pending") expect(text).not.toContain("Siluet checked this starting frame");
		}
		if (model === muse)
			expect(reviewed).toMatchObject({
				wording: { framing: expect.stringMatching(/closest.*16 MiB.*10 MB/i) },
			});
		for (const withdrawal of [
			() => undefined,
			(row: VideoQueueRow) => ({ ...row, contract: "a".repeat(64) }),
			({ localFrames: _approved, ...row }: VideoQueueRow) => row,
		]) {
			override = withClass;
			change = withdrawal;
			expect(await ask()).toMatchObject({ error: "stale" });
		}
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("Kling, Hailuo and Muse refuse local WebP frames before Review", async () => {
		runtime = await open();
		const frame = await staged(750, 300);
		const webp = { ...frame, mime: "image/webp", transform: "none" } as const;
		for (const [model, options] of [
			[kling45, draft45],
			[muse, { duration: 5 }],
			[hailuo, hailuoStart],
		] as const)
			expect(parseFileRequest(body(model, [webp], options), "review")).toBeNull();
	});

	test.each([
		[6, true, "35", 750, 300, "image/png"],
		[10, false, "70", 300, 750, "image/jpeg"],
	] as const)(
		"Hailuo 2.3 checks a local start and sends the receipt at %i seconds",
		async (duration, prompt_optimizer, price, width, height, mime) => {
			const model = hailuo;
			const options = { resolution: "768p", duration, prompt_optimizer };
			const manualPins = { ...currentManualPins };
			const pin = duration === 6 ? "hailuo-2.3:first-frame-to-video" : model;
			let withdraw = true;
			runtime = await open({
				manualPins,
				feeds: pricedAt(now),
				afterWrite: () => {
					if (withdraw) manualPins[pin] = "stale";
				},
			});
			const invalid = await staged(width === 750 ? 751 : width, height === 750 ? 751 : height, 2);
			const refusal = await review(body(model, [invalid], options));
			expect(refusal).toMatchObject({ error: "frame-shape", tier: "768p" });
			expect(refusal.message).toMatch(/2:5.*5:2/);
			expect(refusal.message).not.toMatch(/model requires|link/i);
			const frame = await staged(width, height, 1, { mime });
			const oversized = { ...frame, size: 10_000_001 };
			expect(await review(body(model, [oversized], options))).toMatchObject({
				error: "limit",
				limit: 10_000_000,
				position: 1,
			});
			const reviewed = await review(body(model, [frame], options));
			expect(reviewed).toMatchObject({
				quote: { status: "known", perRequest: price },
				wording: { framing: expect.stringContaining([width, height].join(" × ")) },
				preview: { input: { start_image_url: "[Starting frame upload]" } },
			});
			expect(JSON.stringify(reviewed.wording)).not.toContain("query and fragment");
			expect((await queueFrames(model, [frame], options)).answer).toMatchObject({ error: "stale" });
			expect([uploads, posts]).toEqual([0, 0]);
			withdraw = false;
			Object.assign(manualPins, currentManualPins);
			const { answer, click } = await queueFrames(model, [frame], options);
			expect(answer).toHaveProperty("jobId");
			expect(await job(String(answer.jobId))).toMatchObject({
				save_seconds: 10,
				binding: expect.stringMatching(/^poyo2\./),
			});
			manualPins[model] = "stale";
			expect<unknown>(await runtime.files.frames.submit(scope, parsed(click, "submit"))).toEqual(
				answer,
			);
			expect(sent.uploads).toEqual([frame.digest]);
			expect(sent.videos.map((body) => JSON.stringify(body))).toEqual([
				JSON.stringify({
					model,
					input: {
						prompt,
						duration,
						prompt_optimizer,
						resolution: "768p",
						start_image_url: "https://files.poyo.ai/frame-1.jpg",
						enable_safety_checker: false,
					},
				}),
			]);
		},
	);

	test("Kling 2.1 checks G8 before putting a single uploaded URL in the scalar start", async () => {
		const model = "kling-2.1/standard";
		runtime = await open({ feeds: pricedAt(now) });
		const options = { duration: 10 };
		const frame = await staged(800, 300);
		expect(await review(body(model, [await staged(801, 300, 2)], options))).toMatchObject({
			error: "frame-shape",
			tier: "720p",
		});
		const reviewed = await review(body(model, [frame], options));
		expect(reviewed).toMatchObject({
			quote: { status: "known", perRequest: "60" },
			wording: { framing: expect.stringContaining("800 × 300") },
		});
		expect(JSON.stringify(reviewed.wording)).not.toContain("query and fragment");
		expect([uploads, posts]).toEqual([0, 0]);
		expect((await queueFrames(model, [frame], options)).answer).toHaveProperty("jobId");
		expect(sent.uploads).toEqual([frame.digest]);
		expect(sent.videos.map((body) => JSON.stringify(body))).toEqual([
			JSON.stringify({
				model,
				input: {
					prompt,
					duration: 10,
					start_image_url: "https://files.poyo.ai/frame-1.jpg",
					enable_safety_checker: false,
				},
			}),
		]);
	});

	test("Turbo Standard applies Siluet’s 720p range before upload and checks the manual again at claim", async () => {
		const model = "kling-3.0-turbo/standard";
		const manualPins: Record<string, string> = { [model]: currentManualPins[model] };
		runtime = await open({
			manualPins,
			feeds: pricedAt(now),
			afterWrite: () => {
				delete manualPins[model];
			},
		});
		const options = { duration: 5 };
		const wide = await staged(750, 300);
		for (const frame of [wide, await staged(300, 750, 2)]) {
			expect(await review(body(model, [frame], options))).toMatchObject({
				quote: { status: "known", perRequest: "85" },
			});
		}
		for (const [width, height] of [
			[751, 300],
			[300, 751],
		]) {
			const refusal = await review(body(model, [await staged(width, height, 3)], options));
			expect(refusal).toMatchObject({ error: "frame-shape", width, height, tier: "720p" });
			expect(refusal.message).toContain("2:5");
			expect(refusal.message).not.toMatch(/model requires|link/i);
		}
		expect((await queueFrames(model, [wide], options)).answer).toMatchObject({ error: "stale" });
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("Kling O3 Standard applies G8 with or without an end and uploads a lone start once", async () => {
		runtime = await open();
		const wide = await staged(800, 300);
		const over = await staged(801, 300, 2);
		for (const end of [[], [over]]) {
			expect(await review(body(o3, [wide, ...end], standardOptions))).toMatchObject({
				wording: { framing: expect.stringContaining("800 × 300") },
			});
			expect(await review(body(o3, [over, ...end], standardOptions))).toMatchObject({
				error: "frame-shape",
				position: 1,
				tier: "720p",
			});
		}
		expect([uploads, posts]).toEqual([0, 0]);
		expect((await queueFrames(o3, [wide], standardOptions)).answer).toHaveProperty("jobId");
		expect(sent.uploads).toEqual([wide.digest]);
		expect(sent.videos).toEqual([
			{
				model: o3,
				input: {
					prompt,
					duration: 3,
					sound: true,
					multi_shots: false,
					enable_safety_checker: false,
					image_urls: ["https://files.poyo.ai/frame-1.jpg"],
				},
			},
		]);
	});

	test("Kling 3 Standard checks only the local start and binds its implicit tier through upload", async () => {
		const manualPins: Record<string, string> = { [standard]: currentManualPins[standard] };
		let withdraw = true;
		runtime = await open({
			manualPins,
			feeds: pricedAt(now),
			afterWrite: () => {
				if (withdraw) delete manualPins[standard];
			},
		});
		const start = await staged(800, 300);
		const tall = await staged(300, 800, 2);
		for (const frame of [start, tall])
			expect(await review(body(standard, [frame, link], standardOptions))).toMatchObject({
				quote: { status: "known", perRequest: "117" },
			});
		for (const [width, height] of [
			[801, 300],
			[300, 801],
		]) {
			const bad = await staged(width, height, 3);
			const refusal = await review(body(standard, [bad, link], standardOptions));
			expect(refusal).toMatchObject({
				error: "frame-shape",
				position: 1,
				width,
				height,
				tier: "720p",
			});
			expect(refusal.message).toContain(`${width} × ${height}`);
			expect(refusal.message).toContain("3:8 and 8:3");
			expect(refusal.message).not.toMatch(/link|choose/i);
			expect(await review(body(standard, [link, bad], standardOptions))).toHaveProperty("token");
		}
		const request = async () => queueFrames(standard, [start, start], standardOptions);
		expect((await request()).answer).toMatchObject({ error: "stale" });
		expect([uploads, posts]).toEqual([0, 0]);
		withdraw = false;
		manualPins[standard] = currentManualPins[standard];
		const { answer } = await request();
		expect(answer).toHaveProperty("jobId");
		expect(sent.uploads).toEqual([start.digest]);
		expect(sent.videos).toEqual([
			{
				model: standard,
				input: {
					prompt,
					duration: 3,
					sound: true,
					multi_shots: false,
					enable_safety_checker: false,
					image_urls: ["https://files.poyo.ai/frame-1.jpg", "https://files.poyo.ai/frame-1.jpg"],
				},
			},
		]);
	});

	const seedanceAuto = {
		aspect_ratio: "auto",
		duration: 4,
		generate_audio: false,
		resolution: "720p",
	};
	const autoKeys = [
		["seedance-2", ff],
		["seedance-2", flf],
		["seedance-2-fast", ff],
		["seedance-2-fast", flf],
		["seedance-2-mini", ff],
		["seedance-2-mini", flf],
	] as const;
	test.each(autoKeys)(
		"%s %s sends Auto once from local frames at both exact shape limits",
		async (model, operation) => {
			override = (row) => row;
			runtime = await open();
			for (const [resolution, width, height] of [
				["720p", 1600, 600],
				["720p", 600, 1600],
				["480p", 2400, 600],
				["480p", 600, 2400],
			] as const) {
				const options = { ...seedanceAuto, resolution };
				const frames = [await staged(width, height)];
				if (operation === flf) frames.push(await staged(height, width, 2));
				const answer = await review(body(model, frames, options));
				const { framing } = answer.wording as { framing: string };
				expect(framing).toStartWith(
					"Poyo.ai does not explain Auto. BytePlus and Runway also offer this model.",
				);
				expect(framing).toContain(
					operation === flf
						? `Starting frame ${width} × ${height} px. Ending frame ${height} × ${width} px. Gallery saves`
						: `Starting frame ${width} × ${height} px. Gallery saves`,
				);
				expect(framing).not.toContain("Ending frame dimensions");
				const before = sent.videos.length;
				const { answer: claimed } = await queueFrames(model, frames, options);
				expect(claimed).toHaveProperty("jobId");
				expect(sent.videos).toHaveLength(before + 1);
				const { input } = sent.videos[before] as unknown as { input: Record<string, unknown> };
				expect(input).toEqual({
					prompt,
					...options,
					image_urls: frames.map(() => expect.stringContaining("https://files.poyo.ai/frame-")),
					enable_safety_checker: false,
				});
				now += 60_000;
			}
		},
	);

	test.each(["seedance-2-mini", "seedance-2"])("%s Auto names both frames", async (model) => {
		override = (row) => row;
		runtime = await open();
		const local = await staged(1600, 900);
		const framingOf = async (frames: readonly Frame[], aspect_ratio = "auto") => {
			const answer = await review(body(model, frames, { ...seedanceAuto, aspect_ratio }, {}, flf));
			return (answer.wording as { framing: string }).framing;
		};
		for (const [frames, lines] of [
			[[local, link], "Starting frame 1600 × 900 px. Ending frame is a link Siluet does not open."],
			[[link, local], "Starting frame is a link Siluet does not open. Ending frame 1600 × 900 px."],
			[[local, local], "Starting frame 1600 × 900 px. Ending frame 1600 × 900 px."],
		] as const) {
			const framing = await framingOf(frames);
			expect(framing).toContain(`wider or taller frames. ${lines} Gallery saves`);
			expect(framing).toContain("without saying which frame");
			expect(framing).toContain("Siluet accepts local frames between 3:8 and 8:3.");
			// A fixed ratio keeps its own framing warning.
			expect(await framingOf(frames, "16:9")).toContain(
				model === "seedance-2"
					? "Poyo.ai’s example sends a ratio with both frames. It does not say whether the ratio or the starting frame sets the clip’s shape."
					: "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape.",
			);
		}
	});

	test.each(autoKeys)(
		"%s %s refuses a frame past the limit on Auto at Review and at the claim",
		async (model, operation) => {
			override = (row) => row;
			runtime = await open();
			const { stages, files } = runtime;
			const inspect = stages.reviewAll;
			const good = await staged(900, 900, 3);
			for (const [resolution, width, height] of [
				["720p", 1601, 600],
				["720p", 600, 1601],
				["480p", 2401, 600],
				["480p", 600, 2401],
			] as const) {
				const options = { ...seedanceAuto, resolution };
				const bad = await staged(width, height, 4);
				const cases =
					operation === ff
						? [[bad]]
						: [
								[bad, good],
								[good, bad],
								[bad, link],
								[link, bad],
							];
				for (const frames of cases) {
					const position = frames.indexOf(bad) + 1;
					const refusal = {
						error: "frame-shape" as const,
						position,
						width,
						height,
						tier: resolution,
						message: expect.stringContaining(
							position === 1 ? "accepts a starting frame" : "accepts an ending frame",
						),
					};
					expect(await review(body(model, frames, options))).toEqual(refusal);
					// An earlier Review saw a valid size. The claim reads the stage again.
					stages.reviewAll = async (...args) => {
						const result = await inspect(...args);
						if ("reviewed" in result)
							for (const mode of result.reviewed)
								if (mode.descriptor.handle === bad.handle)
									Object.assign(mode, { width: 900, height: 900 });
						return result;
					};
					const click = await reviewClick(model, frames, options);
					stages.reviewAll = inspect;
					expect(
						await files.frames.submit(scope, parsed({ ...click, acceptTerms: true }, "submit")),
					).toEqual(refusal);
					// A fixed ratio still checks the starting frame alone.
					if (position === 2)
						expect(
							await review(body(model, frames, { ...options, aspect_ratio: "16:9" })),
						).toHaveProperty("token");
				}
			}
			expect([uploads, posts]).toEqual([0, 0]);
		},
	);

	test("Kling 4.5 checks each oriented size at Review and again under the claim", async () => {
		override = (row) => row;
		runtime = await open();
		const start = await staged(750, 300);
		const end = await staged(300, 750, 2);
		const answer = await review(body(kling45, [start, end], draft45));
		expect(answer).toHaveProperty("token");
		for (const text of [
			"Starting frame 750 × 300 px",
			"Ending frame 300 × 750 px",
			"16 MiB",
			"10 MB",
			"30 MB",
		])
			expect(JSON.stringify(answer)).toContain(text);

		const { stages, files } = runtime;
		const inspect = stages.reviewAll;
		for (const [width, height] of [
			[299, 300],
			[300, 299],
			[751, 300],
			[300, 751],
		]) {
			// A second handle can share the first digest. It must still be checked.
			const bad = await staged(width, height);
			for (const slots of [[bad], [bad, link], [link, bad], [start, bad]]) {
				const position = slots.indexOf(bad) + 1;
				const role = position === 1 ? "Starting" : "Ending";
				const refusal = {
					error: "frame-shape",
					position,
					width,
					height,
					tier: "480p",
					message: expect.stringContaining(`${role} frame`),
				};
				const result = await review(body(kling45, slots, draft45));
				for (const text of [`${width} × ${height}`, "300 px", "2:5", "5:2"])
					expect(result.message).toContain(text);
				expect(result).toMatchObject(refusal);
				// Simulate an earlier Review that reported a valid size. Claim reads the stage afresh.
				stages.reviewAll = async (...args) => {
					const result = await inspect(...args);
					if ("reviewed" in result)
						for (const mode of result.reviewed)
							if (mode.descriptor.handle === bad.handle)
								Object.assign(mode, { width: 300, height: 300 });
					return result;
				};
				const reviewed = await reviewClick(kling45, slots, draft45);
				stages.reviewAll = inspect;
				const click = parsed({ ...reviewed, acknowledgeD4: true, acceptTerms: true }, "submit");
				expect(await files.frames.submit(scope, click)).toMatchObject(refusal);
			}
		}
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("Kling 4.5 needs current frame approval through the final write and sends the pair in order", async () => {
		override = (row) => row;
		let withdraw: "frames" | "manual" | undefined;
		const manualPins: Record<string, string> = { [kling45]: currentManualPins[kling45] };
		runtime = await open({
			manualPins,
			afterWrite: () => {
				if (withdraw === "frames") override = ({ localFrames: _qualified, ...row }) => row;
				if (withdraw === "manual") manualPins[kling45] = "f".repeat(64);
			},
		});
		const start = await staged(750, 300);
		const end = await staged(300, 750, 2, { mime: "image/png" });
		const request = body(kling45, [start, end], { resolution: "480p", duration: 45 });
		request.draft.prompt = "  ";
		const answer = await review(request);
		expect(answer).toMatchObject({ uploads: 2, requiresConsent: true, blockers: [] });
		request.draft.frames = (answer.files as { stage: StageDescriptor }[]).map(({ stage }) =>
			frameOf(stage),
		);
		const click = parsed(
			{
				...request,
				token: answer.token,
				acceptUnknown: true,
				acceptTerms: true,
				acknowledgeD4: true,
			},
			"submit",
		);
		const { frames } = runtime.files;
		for (const source of ["frames", "manual"] as const) {
			withdraw = source;
			expect(await frames.submit(scope, click)).toEqual({ error: "stale" });
			expect(await installation.use((db) => db.all(sql`SELECT id FROM image_job`))).toEqual([]);
			expect([uploads, posts]).toEqual([0, 0]);
			override = (row) => row;
			manualPins[kling45] = currentManualPins[kling45];
		}
		withdraw = undefined;
		const accepted = await frames.submit(scope, click);
		if (!("jobId" in accepted)) throw new Error(JSON.stringify(accepted));
		await dispatched(accepted.jobId);
		expect(sent.uploads).toEqual([start.digest, end.digest]);
		expect(sent.videos).toEqual([
			{
				model: kling45,
				input: {
					duration: 45,
					resolution: "480p",
					image_urls: ["https://files.poyo.ai/frame-1.jpg", "https://files.poyo.ai/frame-2.jpg"],
				},
			},
		]);
	});

	for (const [model, options, estimate, saveSeconds, binding] of [
		[pixverse, pixverseOptions, "56.8", 60, /^poyo1\./],
		[kling45, draft45, "88", 45, /^poyo2\./],
		[muse, { duration: 5, aspect_ratio: "3:4" }, "72", 30, /^poyo2\./],
	] as const) {
		test.each(["known", "unknown"] as const)(
			`${model} checks D4 and price consent before uploading (%s price)`,
			async (price) => {
				override = (row) => row;
				const unknown = price === "unknown";
				const fresh = pricedAt(now);
				const reviewedFeeds = { ...fresh, poyoBasis: unknown ? undefined : fresh.poyoBasis };
				const feeds: PricingFeeds = { ...reviewedFeeds };
				runtime = await open({ feeds });
				const start = await staged(300, 750, 1, { mime: unknown ? "image/jpeg" : "image/png" });
				const pair = model === kling45;
				const slots = pair ? [unknown ? link : start, start] : [start];
				const answer = await review(body(model, slots, options));
				expect(JSON.stringify(answer)).not.toContain("frame-sentinel");
				expect(answer).toMatchObject({
					quote: unknown ? { status: "unknown" } : { status: "known", perRequest: estimate },
					requiresConsent: unknown,
					requiresAcknowledgement: true,
					uploads: 1,
				});
				const reviewed = await reviewClick(model, slots, options);
				const click = { ...reviewed, acknowledgeD4: true, acceptTerms: true };
				const { frames } = runtime.files;
				const submit = (value: unknown) => frames.submit(scope, parsed(value, "submit"));
				for (const refused of [
					{ ...reviewed, acceptTerms: true },
					{ ...reviewed, acknowledgeD4: true },
					{ ...click, acceptUnknown: !unknown },
				])
					expect(await submit(refused)).toEqual({ error: "invalid" });
				feeds.poyoBasis = unknown ? fresh.poyoBasis : undefined;
				expect(await submit(click)).toEqual({ error: "stale" });
				if (!unknown) {
					Object.assign(feeds, pricedAt(now - pricingMaxAgeMs));
					expect(await submit(click)).toEqual({ error: "stale" });
				}
				Object.assign(feeds, reviewedFeeds);
				expect([uploads, posts]).toEqual([0, 0]);

				if (unknown) submitVideo = async () => ({ kind: "unknown" });
				const result = await submit(click);
				if (!("jobId" in result)) throw new Error(JSON.stringify(result));
				await dispatched(result.jobId);
				expect(await job(result.jobId)).toMatchObject({
					accepted_unknown: Number(unknown),
					save_seconds: saveSeconds,
					binding: expect.stringMatching(binding),
					file_phase: unknown ? "edit-unknown" : "edit-recorded",
				});
				await runtime.close();
				await installation.close();
				installation = await openRuntimeInstallation(directory);
				override = () => undefined;
				runtime = await open();
				expect(await runtime.files.frames.submit(scope, parsed(click, "submit"))).toEqual(result);
				expect(sent.uploads).toEqual([start.digest]);
				const hosted = "https://files.poyo.ai/frame-1.jpg";
				expect(sent.videos).toEqual([
					{
						model,
						input: pair
							? {
									prompt,
									duration: 10,
									resolution: "480p",
									image_urls: [unknown ? link : hosted, hosted],
								}
							: {
									prompt,
									duration: 5,
									resolution: "720p",
									...(model === muse ? { aspect_ratio: "3:4" } : { generate_audio: false }),
									image_urls: [hosted],
								},
					},
				]);
			},
		);

		test(`${model} refuses a replaced signing key before uploading the frame`, async () => {
			runtime = await open({ feeds: pricedAt(now) });
			const reviewed = await reviewClick(model, [await staged(750, 300)], options);
			const click = parsed({ ...reviewed, acknowledgeD4: true, acceptTerms: true }, "submit");
			await installation.use((db) =>
				db.run(sql`UPDATE image_review_key SET secret=${"c".repeat(64)}`),
			);
			expect(await runtime.files.frames.submit(scope, click)).toMatchObject({
				error: "signing-key",
			});
			expect([uploads, posts]).toEqual([0, 0]);
		});

		test(`${model} contract change during pricing takes precedence over missing consent`, async () => {
			override = (row) => row;
			let changed = false;
			runtime = await open({
				afterPricing: () => {
					if (changed) override = (row) => ({ ...row, contract: "0".repeat(64) });
				},
			});
			const reviewed = await reviewClick(model, [await staged(750, 300)], options);
			changed = true;
			expect(
				await runtime.files.frames.submit(
					scope,
					parsed({ ...reviewed, acknowledgeD4: true }, "submit"),
				),
			).toEqual({ error: "stale" });
			expect([uploads, posts]).toEqual([0, 0]);
		});

		test(`${model} rechecks the contract after writing a batch member that reuses a stored frame`, async () => {
			override = (row) => row;
			const manualPins: Record<string, string> = { [model]: currentManualPins[model] };
			let withdraw: "row" | "manual" | "frames" | undefined;
			runtime = await open({
				drafts: true,
				manualPins,
				afterWrite: () => {
					if (withdraw === "row") override = () => undefined;
					if (withdraw === "manual") delete manualPins[model];
					if (withdraw === "frames") override = ({ localFrames: _approved, ...row }) => row;
				},
			});
			const batch = {
				composer: crypto.randomUUID(),
				revision: 1,
				attachments: [crypto.randomUUID()],
			};
			const start = await staged(750, 300);
			const requestFor = (file: StageDescriptor) =>
				body(model, model === kling45 ? [link, file] : [file], options);
			const { frames } = runtime.files;
			const reviewBatch = async () => {
				const request = requestFor(start);
				const result = await frames.review({ ...scope, batch }, parsed(request));
				if (!("token" in result) || !result.batch) throw new Error(JSON.stringify(result));
				const accepted = {
					...scope,
					batch: { ...batch, terms: result.batch.terms, acceptUploadCost: false },
				};
				const click = parsed(
					{
						...requestFor(result.files[0].stage as StageDescriptor),
						token: result.token,
						acceptUnknown: true,
						acceptTerms: true,
						acknowledgeD4: true,
					},
					"submit",
				);
				return { batch: result.batch, submit: () => frames.submit(accepted, click) };
			};
			const first = await reviewBatch();
			expect(first.batch.terms.requiresUploadConsent).toBeFalse();
			const result = await first.submit();
			if (!("jobId" in result)) throw new Error(JSON.stringify(result));
			await dispatched(result.jobId);
			const reuse = await reviewBatch();
			expect(reuse.batch).toMatchObject({
				status: ["stored"],
				terms: { slots: [{ transfer: "share" }] },
			});
			for (const source of ["row", "manual", "frames"] as const) {
				withdraw = source;
				expect(await reuse.submit()).toEqual({ error: "stale" });
				expect(await installation.use((db) => db.all(sql`SELECT id FROM image_job`))).toEqual([
					{ id: result.jobId },
				]);
				expect([uploads, posts]).toEqual([1, 1]);
				override = (row) => row;
				manualPins[model] = currentManualPins[model];
			}
			withdraw = undefined;
			const retried = await reuse.submit();
			if (!("jobId" in retried)) throw new Error(JSON.stringify(retried));
			expect(retried.jobId).not.toBe(result.jobId);
			await dispatched(retried.jobId);
			expect(sent.uploads).toEqual([start.digest]);
			const hosted = "https://files.poyo.ai/frame-1.jpg";
			const expected = model === kling45 ? [link, hosted] : [hosted];
			expect(sent.videos.map(({ input }) => input.image_urls)).toEqual([expected, expected]);
		});
	}

	const kling = "kling-4.0";
	const klingOptions = { resolution: "720p", duration: 5 };

	test("Kling 4.0 checks only the oriented starting shape, including both exact boundaries", async () => {
		runtime = await open();
		for (const [width, height] of [
			[751, 300],
			[300, 751],
			[750, 300],
			[300, 750],
			[299, 299],
		]) {
			const frame = await staged(width, height);
			const result = await review(body(kling, [frame], klingOptions));
			if (width === 751 || height === 751)
				expect(result).toMatchObject({
					error: "frame-shape",
					position: 1,
					width,
					height,
					tier: "720p",
				});
			else expect(result).toHaveProperty("token");
		}
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("Kling 4.0 rechecks the staged contract after the price read", async () => {
		let withdraw = false;
		runtime = await open({
			afterPricing: () => {
				if (withdraw) override = () => undefined;
			},
		});
		const start = await staged(299, 299);
		const click = await reviewClick(kling, [start], klingOptions);
		withdraw = true;
		expect(
			await runtime.files.frames.submit(
				scope,
				parsed({ ...click, acceptTerms: true, acknowledgeD4: true }, "submit"),
			),
		).toMatchObject({ error: "stale" });
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test.each(["missing", "changed"] as const)(
		"Kling 4.0 blocks fresh and pending file Reviews with a %s manual",
		async (kind) => {
			override = (row) => row;
			const manualPins: Record<string, string> = { [kling]: currentManualPins[kling] };
			runtime = await open({ manualPins });
			const frame = await staged(300, 750);
			const slots = kind === "missing" ? [frame] : [link, frame];
			const { frames } = runtime.files;
			const click = async () =>
				parsed(
					{
						...(await reviewClick(kling, slots, klingOptions)),
						acceptTerms: true,
						acknowledgeD4: true,
					},
					"submit",
				);
			const pending = await click();
			if (kind === "missing") delete manualPins[kling];
			else manualPins[kling] = "0".repeat(64);
			const blocked = await review(body(kling, slots, klingOptions));
			expect(await frames.submit(scope, await click())).toMatchObject({ error: "stale" });
			expect(blocked.blockers).toEqual([expect.stringContaining("Kling 4.0")]);
			expect(await frames.submit(scope, pending)).toMatchObject({ error: "stale" });
			expect([uploads, posts]).toEqual([0, 0]);
		},
	);

	test.each(["mixed", "shared"] as const)(
		"Kling 4.0 checks and signs %s slots with one upload",
		async (kind) => {
			override = (row) => row;
			const manualPins: Record<string, string> = { [kling]: currentManualPins[kling] };
			runtime = await open({ manualPins });
			const end = kind === "mixed" ? await staged(299, 751) : await staged(299, 299);
			const slots = [kind === "mixed" ? link : end, end];
			const answer = await review(body(kling, slots, klingOptions));
			const wording = answer.wording as { framing: string };
			expect(wording.framing).toContain("Ending frame");
			expect(wording.framing).toContain(kind === "mixed" ? "299 × 751" : "299 × 299");
			expect(JSON.stringify(answer)).toContain("300 px");
			if (kind === "shared") expect(wording.framing).toContain("Starting frame");
			else expect(JSON.stringify(answer)).toContain("linked files");
			expect(JSON.stringify(answer)).not.toContain("frame-sentinel");
			const click = {
				...(await reviewClick(kling, slots, klingOptions)),
				acceptTerms: true,
				acknowledgeD4: true,
			};
			const { frames } = runtime.files;
			const submit = (value: unknown) => frames.submit(scope, parsed(value, "submit"));
			expect(click.acceptUnknown).toBe(true);
			const { acknowledgeD4: _ack, ...withoutD4 } = click;
			for (const bad of [{ ...click, acceptUnknown: false }, withoutD4]) {
				expect(await submit(bad)).toMatchObject({ error: "invalid" });
			}
			expect([uploads, posts]).toEqual([0, 0]);
			const result = await submit(click);
			if (!("jobId" in result)) throw new Error(JSON.stringify(result));
			await dispatched(result.jobId);
			expect(sent.uploads).toEqual([end.digest]);
			const remote = "https://files.poyo.ai/frame-1.jpg";
			expect(sent.videos).toEqual([
				{
					model: kling,
					input: {
						prompt,
						...klingOptions,
						dynamic_range: "sdr",
						image_urls: [kind === "mixed" ? link : remote, remote],
					},
				},
			]);
			expect(await job(result.jobId)).toMatchObject({ save_seconds: 30 });
			delete manualPins[kling];
			expect(await submit(click)).toEqual(result);
			expect([uploads, posts]).toEqual([1, 1]);
		},
	);

	test("Grok counts one local start and rejects an expired estimate before any transfer", async () => {
		override = (row) => row;
		const model = "grok-imagine-video-1.5";
		now = Date.parse(poyoFeed.confirmedAt) + pricingMaxAgeMs - 1000;
		const poyo = decodePoyoPricingFeed(poyoFeed);
		const feeds: PricingFeeds = { poyo, poyoBasis };
		runtime = await open({ feeds });
		const start = await staged(1280, 720);
		for (const [resolution, duration, perRequest] of [
			["480p", 1, "16.5"],
			["480p", 15, "219.5"],
			["720p", 1, "27"],
			["720p", 15, "377"],
		] as const) {
			const reviewed = await review(body(model, [start], { resolution, duration }));
			expect(reviewed).toMatchObject({
				quote: { status: "known", perRequest },
				requiresConsent: false,
				requiresAcknowledgement: false,
				uploads: 1,
				wording: {
					price: expect.stringMatching(
						/final output.*no guaranteed maximum.*xAI.*without a refund/,
					),
				},
			});
		}
		const click = await reviewClick(model, [start], { resolution: "720p", duration: 15 });
		expect(click.acceptUnknown).toBe(false);
		const { frames } = runtime.files;
		const submit = (value: unknown) => frames.submit(scope, parsed(value, "submit"));
		expect(await submit(click)).toMatchObject({ error: "invalid" });
		feeds.poyoBasis = undefined;
		expect(await submit({ ...click, acceptTerms: true })).toMatchObject({ error: "stale" });
		const unpriced = await reviewClick(model, [start], { resolution: "720p", duration: 15 });
		expect(unpriced.acceptUnknown).toBe(true);
		expect(await submit({ ...unpriced, acceptTerms: true, acceptUnknown: false })).toMatchObject({
			error: "invalid",
		});
		feeds.poyoBasis = poyoBasis;
		expect(await submit({ ...unpriced, acceptTerms: true })).toMatchObject({ error: "stale" });
		now += 1000;
		expect(await submit({ ...click, acceptTerms: true })).toMatchObject({ error: "stale" });
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test.each([
		["veo3.1-fast-official", "60"],
		["veo3.1-quality-official", "192"],
	] as const)(
		"%s signs the pair and price before sharing a repeated frame upload",
		async (model, perRequest) => {
			override = (row) => row;
			const fresh = pricedAt(now - pricingMaxAgeMs + 60000);
			const feeds: PricingFeeds = { ...fresh };
			const manualPins: Record<string, string> = { [model]: currentManualPins[model] };
			let changeDuringPricing = false;
			runtime = await open({
				manualPins,
				feeds,
				afterPricing: () => {
					if (changeDuringPricing) override = (row) => ({ ...row, contract: "0".repeat(64) });
				},
			});
			const start = await staged(1280, 720);
			const options = { resolution: "1080p", aspect_ratio: "16:9", duration: 4, sound: true };
			const pair = [start, start];
			expect(await review(body(model, pair, options))).toMatchObject({
				quote: { status: "known", perRequest },
				wording: { routing: "4 seconds · Sound on." },
				requiresConsent: false,
				requiresAcknowledgement: false,
				uploads: 1,
			});
			const click = { ...(await reviewClick(model, pair, options)), acceptTerms: true };
			const { frames } = runtime.files;
			const submit = () => frames.submit(scope, parsed(click, "submit"));
			expect(await review(body(model, [link, start], options))).toMatchObject({
				wording: {
					framing: expect.stringContaining(
						"each public frame link to Poyo.ai in full without opening it",
					),
				},
			});
			const mixed = await reviewClick(model, [start, link], options);
			expect(
				await frames.submit(
					scope,
					parsed(
						{
							...mixed,
							acceptTerms: true,
							draft: { ...mixed.draft, frames: [...mixed.draft.frames].reverse() },
						},
						"submit",
					),
				),
			).not.toHaveProperty("jobId");
			delete manualPins[model];
			expect(await submit()).toMatchObject({ error: "stale" });
			expect(await review(body(model, pair, options))).toMatchObject({
				blockers: [expect.stringContaining("Veo")],
			});
			manualPins[model] = currentManualPins[model];
			changeDuringPricing = true;
			expect(await submit()).toMatchObject({ error: "stale" });
			changeDuringPricing = false;
			override = (row) => row;
			feeds.poyoBasis = undefined;
			expect(await submit()).toMatchObject({ error: "stale" });
			expect(await review(body(model, pair, options))).toMatchObject({ requiresConsent: true });
			Object.assign(feeds, pricedAt(now - pricingMaxAgeMs));
			expect(await submit()).toMatchObject({ error: "stale" });
			expect(await review(body(model, pair, options))).toMatchObject({ requiresConsent: true });
			feeds.poyo = undefined;
			expect(await submit()).toMatchObject({ error: "stale" });
			Object.assign(feeds, fresh);
			expect([uploads, posts]).toEqual([0, 0]);
			const result = await submit();
			if (!("jobId" in result)) throw new Error(JSON.stringify(result));
			await dispatched(result.jobId);
			now += 60001;
			expect(await submit()).toEqual(result);
			expect(sent.uploads).toEqual([start.digest]);
			expect(sent.videos).toEqual([
				{
					model,
					input: {
						prompt,
						...options,
						image_urls: ["https://files.poyo.ai/frame-1.jpg", "https://files.poyo.ai/frame-1.jpg"],
						generation_type: "frame",
						enable_safety_checker: false,
					},
				},
			]);
		},
	);

	test("Flux 3.1 uploads one starting frame only after D4 acknowledgement", async () => {
		override = (row) => row;
		runtime = await open();
		const model = "flux-3.1/image-to-video";
		const options = { duration: 5, resolution: "720p", aspect_ratio: "16:9" };
		const frame = await staged(1000, 4000);
		const click = { ...(await reviewClick(model, [frame], options)), acceptTerms: true };
		const { frames } = runtime.files;
		const submit = (value: unknown) => frames.submit(scope, parsed(value, "submit"));
		expect(await submit(click)).toEqual({ error: "invalid" });
		expect([uploads, posts]).toEqual([0, 0]);
		const result = await submit({ ...click, acknowledgeD4: true });
		if (!("jobId" in result)) throw new Error(JSON.stringify(result));
		await dispatched(result.jobId);
		expect(sent.uploads).toEqual([frame.digest]);
		expect(sent.videos).toEqual([
			{ model, input: { prompt, ...options, image_urls: ["https://files.poyo.ai/frame-1.jpg"] } },
		]);
	});

	test("a file-backed video claim saves its prompt only in prompts/, and a turn-off deletes it", async () => {
		const sentinel = sentinelPrompts(installation);
		try {
			runtime = await open({ prompts: sentinel.claims });
			const start = await staged(1280, 720);
			const { answer } = await queueFrames("h3-max", [start, link]);
			if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
			expect(sent.videos.map((video) => video.input.prompt)).toEqual([prompt]);
			const saved = await sentinel.store.read(String(answer.jobId));
			expect(saved).toMatchObject({ studio: "video", prompt });
			expect(saved?.draft).not.toContain("frame-sentinel");
			expect(saved?.draft).not.toContain("files.poyo.ai");
			await sentinel.expectOnlyInPrompts([prompt], [runtime.stages.directory]);
			sentinel.expectQuiet([prompt]);
			await sentinel.turnOffAndExpectNone([prompt], [runtime.stages.directory]);
		} finally {
			await sentinel.close();
		}
	});

	test("a file-backed video claim saves the reviewed options: an optional seed left empty is not saved", async () => {
		const sentinel = sentinelPrompts(installation);
		try {
			runtime = await open({ prompts: sentinel.claims });
			const model = "wan2.7-image-to-video";
			const options = { ...createDerivedVideoDraft(serverRow(model, ff)).options, seed: "" };
			const { answer } = await queueFrames(model, [await staged(1280, 720)], options);
			if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
			const saved = JSON.parse((await sentinel.store.read(String(answer.jobId)))?.draft ?? "");
			expect(saved.options).not.toHaveProperty("seed");
		} finally {
			await sentinel.close();
		}
	});

	test.each([false, true])(
		"a priced H3 Max file Review requires Gallery Save acceptance and only the claim replays after expiry (unknown-price flag %s)",
		async (acceptUnknown) => {
			const observed = new Date(now - pricingMaxAgeMs + 60_000)
				.toISOString()
				.replace(/\.\d{3}Z$/, "Z");
			const poyo = decodePoyoPricingFeed({
				...poyoFeed,
				sourceDate: observed,
				confirmedAt: observed,
			});
			const basis = decodePoyoBasis(poyoBasis);
			if (!poyo || !basis) throw new Error("Missing bundled Poyo.ai prices.");
			runtime = await open({ feeds: { poyo, poyoBasis: basis } });
			const start = await staged(3000, 2000);
			const reviewed = await reviewClick("h3-max", [start, link]);
			expect(reviewed.acceptUnknown).toBe(false);
			for (const click of [reviewed, { ...reviewed, acceptUnknown: true }]) {
				expect(await runtime.files.frames.submit(scope, parsed(click, "submit"))).toEqual({
					error: "invalid",
				});
			}
			expect([uploads, posts]).toEqual([0, 0]);
			const click = { ...reviewed, acceptTerms: true, acceptUnknown };
			const answer = await runtime.files.frames.submit(scope, parsed(click, "submit"));
			if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
			await dispatched(answer.jobId);
			expect([uploads, posts]).toEqual([1, 1]);
			const stored = await installation.use((db) =>
				db.get<{ accepted_unknown: number; quote: string }>(
					sql`SELECT accepted_unknown,quote FROM image_job WHERE id=${answer.jobId}`,
				),
			);
			expect(stored?.accepted_unknown).toBe(0);
			const expiry = Date.parse(observed) + pricingMaxAgeMs;
			expect(JSON.parse(stored?.quote ?? "")).toMatchObject({
				status: "known",
				perRequest: "80",
				expiresAt: new Date(expiry).toISOString(),
			});
			const unused = await queueFrames(
				"h3-max",
				[await staged(3000, 2000, 2), link],
				undefined,
				() => {
					now = expiry;
				},
			);
			expect(unused.answer).toEqual({ error: "stale" });
			expect(await runtime.files.frames.submit(scope, parsed(click, "submit"))).toEqual({
				jobId: answer.jobId,
			});
			expect(
				await runtime.files.frames.submit(scope, parsed({ ...reviewed, acceptUnknown }, "submit")),
			).toEqual({ error: "invalid" });
			expect([uploads, posts]).toEqual([1, 1]);
		},
	);

	test("an unknown video price requires price consent as well as Gallery Save acceptance", async () => {
		runtime = await open();
		const start = await staged(2000, 2000);
		const click = await reviewClick("h3-max", [start, link]);
		expect(click.acceptUnknown).toBe(true);
		for (const payload of [click, { ...click, acceptUnknown: false, acceptTerms: true }]) {
			expect(await runtime.files.frames.submit(scope, parsed(payload, "submit"))).toEqual({
				error: "invalid",
			});
		}
		expect([uploads, posts]).toEqual([0, 0]);
		const claimed = await runtime.files.frames.submit(
			scope,
			parsed({ ...click, acceptTerms: true }, "submit"),
		);
		if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
		expect(await job(claimed.jobId)).toMatchObject({ accepted_unknown: 1 });
		await dispatched(claimed.jobId);
		expect([uploads, posts]).toEqual([1, 1]);
	});

	test("an untouched pre-amendment local video Queue request replays after restart", async () => {
		runtime = await open();
		const start = await staged(2000, 2000);
		const reviewed = await reviewClick("h3-max", [start, link]);
		const live = parsed(reviewed, "submit");
		const saved = await installation.use((db) =>
			db.get<{ secret: string }>(sql`SELECT secret FROM image_review_key WHERE singleton=1`),
		);
		if (!saved) throw new Error("Missing file Review signing key.");
		const mac = (...parts: unknown[]) =>
			createHmac("sha256", Buffer.from(saved.secret, "hex"))
				.update(JSON.stringify(parts))
				.digest("hex");
		// Previous terms are opaque. The token and binding use the pre-amendment inputs.
		const terms = "c".repeat(64);
		const oldClick = (id: string) => {
			const signature = mac(
				"derived-video-file-review-v1",
				id,
				terms,
				scope.owner,
				scope.session,
				signedSlots(live.slots),
				live.key,
				live.draft,
				1,
				0,
			);
			return { ...reviewed, token: `derived-video-file1.${id}.${terms}.${signature}` };
		};
		const id = crypto.randomUUID();
		const click = oldClick(id);
		const binding = mac(
			"derived-file-accepted-v1",
			scope.owner,
			click.token,
			signedSlots(live.slots),
			live.key,
			live.draft,
			1,
			0,
			true,
		);
		await installation.use((db) =>
			db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,model,operation,created_at,poll_deadline,file_owner,file_phase,file_references,task_id,submission_recorded_at)
				VALUES(${id},${binding},'poyo',1,'{}',1,'waiting','h3-max',${flf},${now},${now + 300_000},'previous','edit-recorded',2,'task',${now})`),
		);
		expect(
			await runtime.files.frames.submit(scope, parsed(oldClick(crypto.randomUUID()), "submit")),
		).toEqual({ error: "stale" });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		await providerStore(installation).remove("poyo");
		override = () => undefined;
		runtime = await open();
		expect(await runtime.files.frames.submit(scope, parsed(click, "submit"))).toEqual({
			jobId: id,
		});
		for (const changed of [
			{ ...click, acceptTerms: true },
			{ ...click, acceptUnknown: false },
		]) {
			expect(await runtime.files.frames.submit(scope, parsed(changed, "submit"))).toEqual({
				error: "invalid",
			});
		}
		expect([uploads, posts]).toEqual([0, 0]);
	});

	test("the claim stores a video job: terms, Save limit, contract with frames and shares, and a slot per upload", async () => {
		runtime = await open();
		const shared = await staged(2000, 2000, 7);
		const { answer } = await queueFrames("h3-max", [shared, shared]);
		const id = String(answer.jobId);
		const stored = await job(id);
		expect(stored).toMatchObject({
			save_seconds: 15,
			file_references: 2,
			file_phase: "edit-recorded",
			// The acknowledgement writes Poyo.ai's image window; a video reads its own (G13e).
			poll_deadline: stored?.created_at === undefined ? 0 : stored.created_at + 300_000,
		});
		expect(JSON.parse(String(stored?.video_terms))).toContain(
			"Gallery saves complete H.264/AAC MP4 files up to 15 seconds, the provider's documented maximum for this mode, plus 1 second for container rounding, within its size and dimension limits. A completed billable clip outside them stays with the provider.",
		);
		expect(JSON.parse(String(stored?.video_terms)).join(" ")).toContain(
			"Siluet checked this starting frame: 2000 × 2000.",
		);
		expect(JSON.parse(String(stored?.contract))).toMatchObject({
			v: 1,
			adapter: "poyo-video-v1",
			operationKey: keyOf("h3-max"),
			rowDigest: serverRow("h3-max").contract,
			frames: ["start", "end"],
			shared: { "2": 1 },
		});
		expect(await slots(id)).toEqual([{ position: 1, outcome: "stored" }]);
	});

	test("two local frames upload in role order, then one video POST with both hosted URLs", async () => {
		runtime = await open();
		const start = await staged(2000, 2000, 1);
		const end = await staged(2000, 2000, 2);
		const { answer } = await queueFrames("h3-max", [start, end]);
		expect(answer).toHaveProperty("jobId");
		expect(sent.uploads).toEqual([start.digest, end.digest]);
		expect(sent.videos).toEqual([
			{
				model: "h3-max",
				input: {
					prompt,
					duration: 5,
					resolution: "768p",
					image_urls: ["https://files.poyo.ai/frame-1.jpg", "https://files.poyo.ai/frame-2.jpg"],
					enable_safety_checker: false,
				},
			},
		]);
		expect(sent.videos[0].input).not.toHaveProperty("aspect_ratio");
	});

	test.each([
		["one handle in both slots", true],
		["two handles with one digest", false],
	] as const)(
		"%s: one upload, the hosted URL twice, every copy released, one window slot, and replay after a restart",
		async (_name, sameHandle) => {
			runtime = await open();
			const start = await staged(2000, 2000, 9);
			const end = sameHandle ? start : await staged(2000, 2000, 9);
			const { answer, click } = await queueFrames("h3-max", [start, end]);
			expect(sent.uploads).toEqual([start.digest]);
			expect(sent.videos.map(({ input }) => input.image_urls)).toEqual([
				["https://files.poyo.ai/frame-1.jpg", "https://files.poyo.ai/frame-1.jpg"],
			]);
			expect(await scratchFiles()).toEqual([]);
			const window = await installation.use((db) =>
				db.get<{ count: number }>(sql`SELECT COUNT(*) AS count FROM poyo_upload_start`),
			);
			expect(window?.count).toBe(1);
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
			expect(
				(await runtime.files.frames.submit(scope, parsed(click, "submit"))) as unknown,
			).toEqual(answer);
			expect([sent.uploads.length, sent.videos.length]).toEqual([1, 1]);
		},
	);

	test("a staged frame Review follows its own manual re-pin and a claimed Review still replays", async () => {
		const manualPins: Record<string, string> = {};
		runtime = await open({ manualPins });
		const stagedFirst = await staged(1000, 1000, 1);
		const claimed = await queueFrames("h3-max", [stagedFirst]);
		const { jobId } = claimed.answer;
		if (typeof jobId !== "string") throw new Error("Expected a frame claim.");
		const stagedSecond = await staged(1000, 1000, 2);
		const pending = { ...(await reviewClick("h3-max", [stagedSecond])), acceptTerms: true };
		manualPins["h3-max"] = currentManualPins["h3-max"];
		expect(await runtime.files.frames.submit(scope, parsed(pending, "submit"))).toEqual({
			error: "stale",
		});
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.files.frames.submit(scope, parsed(claimed.click, "submit"))).toEqual({
			jobId,
		});
		expect([uploads, posts]).toEqual([1, 1]);
	});

	describe("claim refusals send nothing", () => {
		test("an access record at another revision is stale; a fresh verification time is not", async () => {
			// The record's check time is not bound: only its revision and blockers are.
			runtime = await open({ cacheKey: true });
			const start = await staged(2000, 2000, 3);
			const fresh = await queueFrames("h3-max", [start, link], undefined, () =>
				installation.use((db) =>
					db.run(
						sql`UPDATE provider_credential SET verified_at=verified_at+1 WHERE provider='poyo'`,
					),
				),
			);
			expect(fresh.answer).toHaveProperty("jobId");
			const other = await staged(2000, 2000, 4);
			const rotated = await queueFrames("h3-max", [other, link], undefined, () =>
				providerStore(installation).save("poyo", "fixture-wan-key-2", now, false, 1),
			);
			expect(rotated.answer).toEqual({ error: "stale" });
			expect([sent.uploads.length, sent.videos.length]).toEqual([1, 1]);
		});

		test("a blocker that appears after Review refuses inside the claim, before any upload", async () => {
			runtime = await open();
			const start = await staged(2000, 2000, 3);
			// Reviewed with a Save limit, claimed once the row has none: the claim's terms differ.
			const { save: _save, ...unbounded } = serverRow("h3-max");
			const { answer } = await queueFrames("h3-max", [start, link], undefined, () => {
				override = () => withClass(unbounded as VideoQueueRow);
			});
			expect(answer).toEqual({ error: "stale" });
			expect([sent.uploads.length, sent.videos.length]).toEqual([0, 0]);
		});

		test("a token reviewed while blocked is refused inside the claim, before any upload", async () => {
			runtime = await open();
			const start = await staged(2000, 2000, 3);
			// The same blocker at Review and at the claim: the terms match, so only the blocker check refuses.
			const { save: _save, ...unbounded } = serverRow("h3-max");
			override = () => withClass(unbounded as VideoQueueRow);
			const { answer } = await queueFrames("h3-max", [start, link]);
			expect(answer).toEqual({ error: "stale" });
			expect([sent.uploads.length, sent.videos.length]).toEqual([0, 0]);
		});

		test("the upload window counts the shared frame once when nine starts already exist", async () => {
			runtime = await open();
			const nineStarts = () =>
				installation.use(async (db) => {
					await db.run(sql`DELETE FROM poyo_upload_start`);
					for (let started = 0; started < 9; started++)
						await db.run(
							sql`INSERT INTO poyo_upload_start(started) VALUES(${now - 1000 + started})`,
						);
				});
			const shared = await staged(2000, 2000, 14);
			const one = await queueFrames("h3-max", [shared, shared], undefined, nineStarts);
			expect(one.answer).toHaveProperty("jobId");
			expect(sent.uploads).toEqual([shared.digest]);
		});

		test("a key removed after Review answers unavailable before any upload", async () => {
			runtime = await open();
			const start = await staged(2000, 2000, 3);
			const { answer } = await queueFrames("h3-max", [start, link], undefined, () =>
				installation.use((db) =>
					db.run(
						sql`UPDATE provider_credential SET ciphertext=NULL, verified_at=NULL, seedream=NULL WHERE provider='poyo'`,
					),
				),
			);
			expect(answer).toEqual({ error: "unavailable" });
			expect([sent.uploads.length, sent.videos.length]).toEqual([0, 0]);
		});

		test("a row that follows its frame from Queue but names no tier answers invalid, before any upload", async () => {
			runtime = await open();
			const start = await staged(2000, 2000, 3);
			const tierless = (row: VideoQueueRow) =>
				({
					...row,
					fields: row.fields.filter(({ wire }) => wire !== "resolution"),
					cells: undefined,
					price: undefined,
				}) as VideoQueueRow;
			// Reviewed while the row did not follow its frame, so Review checked no shape.
			override = (row) => withClass({ ...tierless(row), following: undefined } as VideoQueueRow);
			const { answer } = await queueFrames("h3-max", [start, link], { duration: 5 }, () => {
				override = (row) => withClass(tierless(row));
			});
			expect(answer).toEqual({ error: "invalid" });
			expect([sent.uploads.length, sent.videos.length]).toEqual([0, 0]);
		});

		test("the claim re-checks the shape before the terms, and the setting before the shape", async () => {
			runtime = await open();
			const wide = await staged(3000, 1000, 5);
			// Reviewed while the row did not follow its frame, claimed once it does.
			override = (row) => withClass({ ...row, following: undefined } as VideoQueueRow);
			const shaped = await queueFrames("h3-max", [wide, link], undefined, () => {
				override = withClass;
			});
			expect(shaped.answer).toEqual({
				error: "frame-shape",
				position: 1,
				width: 3000,
				height: 1000,
				tier: "768p",
				message: expect.stringContaining("3000 × 1000 (3:1)"),
			});
			override = (row) => withClass({ ...row, following: undefined } as VideoQueueRow);
			const both = await queueFrames("h3-max", [wide, link], undefined, async () => {
				override = withClass;
				await mediaCleaning(installation).set(false, 0);
			});
			expect(both.answer).toEqual({ error: "stale", positions: [1] });
			expect([sent.uploads.length, sent.videos.length]).toEqual([0, 0]);
		});

		test("a start frame changed or a shared stage expired before the claim is stale, with zero uploads", async () => {
			runtime = await open();
			const start = await staged(2000, 2000, 6);
			const changed = await queueFrames("h3-max", [start, link], undefined, async () => {
				const [name] = await scratchFiles();
				await writeFile(join(runtime?.stages.directory ?? "", name), new Uint8Array(64).fill(0));
			});
			expect(changed.answer).toEqual({ error: "stale", positions: [1] });
			const shared = await staged(2000, 2000, 8);
			const expired = await queueFrames("h3-max", [shared, shared], undefined, () =>
				runtime?.stages.discardDraft({ ...scope, draft: shared.draft }),
			);
			expect(expired.answer).toEqual({ error: "stale", positions: [1, 2] });
			expect([sent.uploads.length, sent.videos.length]).toEqual([0, 0]);
		});

		test("an end frame changed after the claim stops at stage-changed with zero POSTs", async () => {
			runtime = await open();
			const start = await staged(2000, 2000, 10);
			const end = await staged(2000, 2000, 11);
			beforeUpload = async () => {
				for (const name of await scratchFiles())
					await writeFile(join(runtime?.stages.directory ?? "", name), new Uint8Array(64).fill(0));
			};
			const { answer } = await queueFrames("h3-max", [start, end]);
			expect(await job(String(answer.jobId))).toMatchObject({
				file_stop: "stage-changed",
				file_stop_slot: 2,
			});
			expect([sent.uploads.length, sent.videos.length]).toEqual([1, 0]);
		});
	});

	test("a submit 400 file_format_error records a media rejection on the fully migrated schema", async () => {
		submitVideo = (body) =>
			createPoyoVideo(async () =>
				Response.json(
					{ code: 400, error: { type: "file_format_error", message: "unreadable" } },
					{ status: 400 },
				),
			).submit(credential, body);
		runtime = await open();
		const start = await staged(2000, 2000, 12);
		const { answer, click } = await queueFrames("h3-max", [start, link]);
		expect(await job(String(answer.jobId))).toMatchObject({
			state: "rejected",
			rejection: "media-input",
			file_phase: "edit-recorded",
		});
		expect((await runtime.files.frames.submit(scope, parsed(click, "submit"))) as unknown).toEqual(
			answer,
		);
		expect([sent.uploads.length, sent.videos.length]).toEqual([1, 1]);
	});
});
