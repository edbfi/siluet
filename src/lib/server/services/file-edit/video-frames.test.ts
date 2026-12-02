// Local frames on derived Poyo.ai frame rows (G8c): the file Review and claim of a frame request
// with staged JPEG or PNG frames, through the file queue. Every provider answer is a fixture; no
// live call is made. Until H3 Max registers `local frames`, these tests inject the class on the
// rows they read, as G8's tests injected `frames`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { derivedVideoRows } from "../queue/derived-video";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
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

async function open() {
	const store = providerStore(installation);
	const stages = await openTestStages(installation);
	const files = await createFileQueue(
		installation,
		"runtime",
		stages,
		store.credential,
		fileDispatcher(installation, "runtime", () => {}, {
			now: () => now,
			balance: async () => "10",
			async upload() {
				uploads++;
				return { kind: "ready", url: `https://files.poyo.ai/frame-${uploads}.jpg` };
			},
			async edit() {
				posts++;
				return { kind: "accepted", taskId: "h3-task-1" };
			},
		}),
		{ loadFeeds: async () => ({}), now: () => now, videoRows: rows },
	);
	return {
		stages,
		files,
		async close() {
			await files.close();
		},
	};
}

/** Stage one JPEG of `width × height` in its own draft, as preparation would. */
async function staged(
	width: number,
	height: number,
	fill = 1,
	extra: Partial<{ revision: number; size: number; transform: "none" | "original" }> = {},
) {
	if (!runtime) throw new Error("No runtime.");
	const bytes = new Uint8Array(extra.size ?? 64).fill(fill);
	return runtime.stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			bytes,
			digest: createHash("sha256").update(bytes).digest("hex"),
			size: bytes.length,
			mime: "image/jpeg",
			transform: extra.transform ?? "none",
			revision: extra.revision ?? 0,
			rotated: false,
			width,
			height,
		},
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
	if (!live || !("derivedVideoFile" in live))
		throw new Error(`Not a frame file request: ${JSON.stringify(live)}`);
	return live;
}
async function review(value: unknown) {
	if (!runtime) throw new Error("No runtime.");
	return runtime.files.frames.review(scope, parsed(value)) as Promise<Record<string, unknown>>;
}
const tokenTerms = (answer: Record<string, unknown>) => String(answer.token).split(".")[2];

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
		expect((answer.uploadDisclosure as string[])[0]).toContain(
			"up to 2 potentially billable requests",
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

	test("without the local frames class the answer names it, with zero uploads", async () => {
		runtime = await open();
		override = (row) => row;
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
			"Siluet does not open frame links, so it cannot check this one.",
		);
		const start = await staged(2000, 3000, 3);
		const local = await review(body("h3-max", [start, link]));
		expect((local.wording as { framing: string }).framing).toContain(
			"Siluet checked this starting frame: 2000 × 3000.",
		);
		expect((local.wording as { framing: string }).framing).not.toContain(
			"does not open frame links",
		);
		// An explicit-ratio row states no framing and checks no shape.
		const tall = await staged(1000, 4000, 4);
		const seedance = await review(
			body("seedance-1.5-pro", [tall], {
				aspect_ratio: "16:9",
				duration: 4,
				fixed_lens: false,
				generate_audio: false,
				resolution: "480p",
			}),
		);
		expect(seedance).toHaveProperty("token");
		expect((seedance.wording as { framing: unknown }).framing).toBeNull();
	});

	test("a frame over Siluet's upload limit answers 413 with its slot before anything is read", async () => {
		runtime = await open();
		const big = await staged(2000, 2000, 5, { size: 10_000_001 });
		expect(await review(body("h3-max", [link, big]))).toEqual({
			error: "limit",
			provider: "poyo",
			limit: 10_000_000,
			size: 10_000_001,
			position: 2,
		});
	});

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
