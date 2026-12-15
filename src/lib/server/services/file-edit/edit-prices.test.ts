// A local-file edit under G7c's published rates (the fixture equals the bundled feed): the
// edit's quote at the offline, Review and claim estimates, the upload disclosure that follows the
// quote's state, and consent limited to unknown Poyo.ai edit prices. Every provider response is an
// offline fixture; no live call is made.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import g7cFixture from "../../../../../tests/fixtures/poyo-g7c.json";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { derivedOfflineQuote } from "../../../components/image-studio/offline-quote";
import { reviewGuidance } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, type DerivedDraft } from "../../../shared/image-studio/derived";
import { buildDerivedFor } from "../../../shared/image-studio/derived-request";
import {
	fileUploadRoutes,
	type StageDescriptor,
	slotPlaceholder,
} from "../../../shared/image-studio/file-edit";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow, QueueKey } from "../../../shared/media-catalog/queue-row";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { decodePoyoPricingFeed, type PoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { imageJobStore } from "../../db/image-job-store";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { createPoyoImage } from "../../providers/poyo/image";
import { imageContract } from "../../providers/poyo/image-contracts";
import manualPins from "../../providers/poyo/review-manuals.json";
import { createJobTracking } from "../jobs/tracking";
import { cleanupRules } from "../media-cleanup/rules";
import { derivedRows } from "../queue/derived";
import { reviewSigner } from "../queue/review-signature";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const feed = decodePoyoPricingFeed(g7cFixture) as PoyoPricingFeed;
const edit = (model: string): QueueKey => ({
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation: "reference-image-edit",
});
const rowOf = (model: string) => queueRowFor(edit(model)) as ImageQueueRow;
/** The published feed and a basis that binds each row's own digest, as the bundle does. */
const feeds: PricingFeeds = {
	poyo: feed,
	poyoBasis: {
		revision: feed.revision,
		feedSha256: "0".repeat(64),
		digests: Object.fromEntries(
			["minimax-h3-image", "flux-dev", "ideogram-v4.6-edit"].map((model) => [
				rowOf(model).rateKey as string,
				rowOf(model).basis,
			]),
		),
	},
};
const linkOf = (position: number) => `https://media.example.com/sheet-${position}.png`;
const scope = { owner: "creator", session: "edit-prices-session", draft: crypto.randomUUID() };

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let files: Awaited<ReturnType<typeof createFileQueue>> | undefined;
let stages: Awaited<ReturnType<typeof openTestStages>>;
let uploads: number;
let posts: unknown[];
let submitted: ReturnType<typeof Promise.withResolvers<void>>;

const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	if (init.method === "POST") {
		posts.push(JSON.parse(String(init.body)));
		submitted.resolve();
		return Response.json({ code: 200, data: { task_id: "edit-prices-task" } });
	}
	return Response.json({ code: 200, data: { task_id: "edit-prices-task", status: "running" } });
};

beforeEach(async () => {
	now = Date.parse(feed.confirmedAt) + pricingMaxAgeMs - 60_000;
	uploads = 0;
	posts = [];
	submitted = Promise.withResolvers<void>();
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	await providerStore(installation).save("poyo", "fixture-edit-prices-key", now, false, 0);
	const store = providerStore(installation);
	stages = await openTestStages(installation);
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: () => {},
	});
	files = await createFileQueue(
		installation,
		"runtime",
		stages,
		store.credential,
		fileDispatcher(installation, "runtime", jobs.schedule, {
			now: () => now,
			pin: async () => fetch,
			balance: async () => "10",
			async upload() {
				uploads++;
				return { kind: "ready", url: `https://files.poyo.ai/edit-prices-${uploads}.png` };
			},
			edit: (_provider, saved, request) => createPoyoImage(fetch).submit(saved, request),
		}),
		{ loadFeeds: async () => feeds, now: () => now, rows: derivedRows },
	);
});
afterEach(async () => {
	await files?.close();
	files = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

/** Stages a PNG for each file position, as the composer stages them. */
async function staged(positions: readonly number[]) {
	const out = new Map<number, StageDescriptor>();
	for (const position of positions) {
		const bytes = new Uint8Array([...referencePng.subarray(0, 64), position]);
		out.set(
			position,
			await stages.put(
				{ ...scope, draft: crypto.randomUUID() },
				{
					bytes,
					digest: createHash("sha256").update(bytes).digest("hex"),
					size: bytes.length,
					mime: "image/png",
					transform: "none",
					revision: 0,
					rotated: false,
					width: 1,
					height: 1,
				},
			),
		);
	}
	return out;
}

const parse = (value: unknown, action: "review" | "submit") => {
	const live = parseFileRequest(value, action);
	if (!live || "error" in live || !("derived" in live))
		throw new Error("Expected a derived file request.");
	return live;
};

/** The derived file Review of a draft whose references are URLs and staged files. */
async function review(model: string, total: number, filePositions: readonly number[]) {
	const row = rowOf(model);
	const stageAt = await staged(filePositions);
	const slot = (index: number, stage = stageAt.get(index + 1)) =>
		stage ? { kind: "file" as const, stage } : { kind: "url" as const, url: linkOf(index + 1) };
	const body = (stageOf = (index: number) => stageAt.get(index + 1), extra = {}) => ({
		draft: {
			...createDerivedDraft(row, "Put the lamp on the desk"),
			references: Array.from({ length: total }, (_, index) => slot(index, stageOf(index))),
		},
		operationKey: row.key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});
	const reviewed = await files?.review(scope, parse(body(), "review"));
	if (!reviewed || !("token" in reviewed))
		throw new Error(`No Review: ${JSON.stringify(reviewed)}`);
	// The composer's draft before the uploads: a file slot holds no URL yet.
	const offline: DerivedDraft = {
		...createDerivedDraft(row, "Put the lamp on the desk"),
		references: Array.from({ length: total }, (_, index) =>
			stageAt.has(index + 1) ? { kind: "file" } : { kind: "url", url: linkOf(index + 1) },
		),
	};
	// The click Queue sends: each file slot names the stage Review returned for its position.
	const click = (extra: Record<string, unknown>) =>
		body((index) => reviewed.files.find(({ position }) => position === index + 1)?.stage, {
			token: reviewed.token,
			...extra,
		});
	return { row, reviewed, offline, click };
}

test("a MiniMax edit with 10 files and 6 URLs at 4K quotes 19.2 offline, at Review and at the claim, without upload consent", async () => {
	const local = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
	const { row, reviewed, offline, click } = await review("minimax-h3-image", 16, local);
	const request = buildDerivedFor(row, offline);
	// 4K, its largest tier (G16), at 11.2 credits plus 16 references at 0.5 each.
	expect(
		derivedOfflineQuote(feeds, row, request, now, reviewGuidance(row).imageCount),
	).toMatchObject({
		status: "known",
		perRequest: "19.2",
	});
	expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "19.2" });
	expect(reviewed.editDisclosure.at(-1)).toBe(
		"To start over, prepare the files and review a new request. The new edit can incur a charge.",
	);
	expect(reviewed.requiresConsent).toBe(false);
	const claimed = await files?.submit(scope, parse(click({ acknowledgeD4: true }), "submit"));
	if (!claimed || !("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	const job = await imageJobStore(installation).get(claimed.jobId);
	expect(job).toMatchObject({ accepted_unknown: 0 });
	expect(JSON.parse(job?.quote ?? "")).toMatchObject({ status: "known", perRequest: "19.2" });
});

test.each([false, true])(
	"a maximum-price Ideogram edit records no unknown-price acceptance when the client sends %s",
	async (acceptUnknown) => {
		// The row preselects size auto and quality medium: at most the 4K medium cell.
		const { reviewed, click } = await review("ideogram-v4.6-edit", 1, [1]);
		expect(reviewed.quote).toMatchObject({ status: "maximum", perRequest: "40" });
		expect(reviewed.editDisclosure.at(-1)).toBe(
			"To start over, prepare the file and review a new request. The new edit can incur a charge.",
		);
		expect(reviewed.requiresConsent).toBe(false);
		const claimed = await files?.submit(
			scope,
			parse(click({ acknowledgeD4: true, acceptUnknown }), "submit"),
		);
		if (!claimed || !("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
		const job = await imageJobStore(installation).get(claimed.jobId);
		expect(job).toMatchObject({ accepted_unknown: 0 });
		expect(JSON.parse(job?.quote ?? "")).toMatchObject({ status: "maximum", perRequest: "40" });
	},
);

test("a local-file flux-dev edit, whose price stays unknown, requires consent to the unknown edit price", async () => {
	const { row, reviewed, click } = await review("flux-dev", 1, [1]);
	if (!("wording" in reviewed)) throw new Error("Missing edit terms");
	const sign = await reviewSigner(installation);
	const input = {
		prompt: "Put the lamp on the desk",
		output_format: "png",
		image_urls: [slotPlaceholder(1)],
		n: 1,
		enable_safety_checker: false,
	};
	expect(reviewed.token.split(".")[2]).toBe(
		sign(
			"derived-file-terms-v1",
			{ model: "flux-dev", input },
			[{ position: 1, kind: "staged image", mime: "image/png" }],
			imageContract(row.key),
			reviewed.wording,
			[[1, cleanupRules.cleaned, "reference.png"]],
			{ enabled: true, revision: 0 },
			1,
			reviewed.editDisclosure,
			reviewed.quote,
			feed,
			feeds.poyoBasis,
			manualPins["flux-dev"],
			10_000_000,
			["POST", fileUploadRoutes.poyo, "Bearer", "multipart/form-data", "file", "default"],
			true,
		),
	);
	expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
	expect(reviewed.editDisclosure.join(" ")).not.toMatch(/upload price|retention/i);
	expect(reviewed.requiresConsent).toBe(true);
	const acknowledgement =
		"requiresAcknowledgement" in reviewed && reviewed.requiresAcknowledgement
			? { acknowledgeD4: true }
			: {};
	expect(await files?.submit(scope, parse(click(acknowledgement), "submit"))).toEqual({
		error: "invalid",
	});
	expect(await imageJobStore(installation).list()).toEqual([]);
	expect(uploads).toBe(0);
	expect(posts).toEqual([]);
	const accepted = click({ acceptUnknown: true });
	const changed = {
		...accepted,
		draft: { ...accepted.draft, options: { ...accepted.draft.options, size: "1:1 HD" } },
	};
	expect(await files?.review(scope, parse(changed, "review"))).toEqual({ error: "invalid" });
	expect(await files?.submit(scope, parse(changed, "submit"))).toEqual({ error: "invalid" });
	expect(uploads).toBe(0);
	expect(posts).toEqual([]);
	const request = parse(accepted, "submit");
	const claim = await files?.submit(scope, request);
	expect(claim).toHaveProperty("jobId");
	expect(await files?.submit(scope, request)).toEqual(claim);
	await submitted.promise;
	expect(uploads).toBe(1);
	expect(posts).toEqual([
		{
			model: "flux-dev",
			input: { ...input, image_urls: ["https://files.poyo.ai/edit-prices-1.png"] },
		},
	]);
});

test.each([
	["minimax-h3-image", "known"],
	["ideogram-v4.6-edit", "maximum"],
] as const)(
	"an expired %s file quote needs fresh Review before any transfer",
	async (model, status) => {
		const { reviewed, click } = await review(model, 1, [1]);
		expect(reviewed.quote.status).toBe(status);
		if (reviewed.quote.status === "unknown") throw new Error("Missing priced Review.");
		now = Date.parse(reviewed.quote.expiresAt);
		expect(await files?.submit(scope, parse(click({ acknowledgeD4: true }), "submit"))).toEqual({
			error: "stale",
		});
		expect(await imageJobStore(installation).list()).toEqual([]);
		expect(uploads).toBe(0);
		expect(posts).toEqual([]);
	},
);
