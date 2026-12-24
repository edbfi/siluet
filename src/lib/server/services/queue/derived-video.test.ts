import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundledFeed from "../../../../../pricing/v1/poyo.json";
import bundledBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import derivedFixture from "../../../../../tests/fixtures/poyo-derived-rates.json";
import {
	heldSeedance2FixtureRow,
	qualifiedSeedance2FixtureRow,
} from "../../../../../tests/fixtures/video/seedance-2-queue";
import { standardFixedFixture } from "../../../../../tests/fixtures/video/text-frame-candidate";
import {
	catalogOnlyNote,
	d4Acknowledgement,
	d4Disclosure,
	type FilteringEvidence,
} from "../../../shared/media-catalog/filtering";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { decodePoyoBasis } from "../../../shared/pricing/poyo-basis";
import { decodePoyoPricingFeed, type PoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import {
	createDerivedVideoDraft,
	type DerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import type { CheckFetch } from "../../providers/connection-check";
import manuals from "../../providers/poyo/review-manuals.json";
import { seedanceFrameIssuanceDigests } from "../../providers/poyo/seedance-frame-calibrations";
import {
	historicalSeedanceIssuers,
	textFrameIssuers,
} from "../../providers/poyo/text-frame-calibrations";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { inClaim } from "../file-edit/in-claim.fixture";
import { createJobTracking } from "../jobs/tracking";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { createVideoAccess } from "../providers/video-access";
import { contractFrameAllowance, contractReader } from "./contract";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import { reviewSigner } from "./review-signature";
import { closedAbsentSendsField } from "./video";

let directory: string;
let db: Installation;
let now: number;
let jobs: ReturnType<typeof createJobTracking> | undefined;
const task = "derived_video_task";
const clip = "https://media.example.org/derived.mp4";
const prompt = "A lighthouse beam sweeps across a calm sea at dusk";

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openInstallation(directory);
	now = Date.parse("2026-11-29T12:00:00Z");
});
afterEach(async () => {
	jobs?.close();
	jobs = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

const keyOf = (model: string): QueueKey<"text-to-video"> => ({
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation: "text-to-video",
});
function rowOf(model: string) {
	const row = videoQueueRowFor(keyOf(model));
	if (!row) throw new Error(`${model} is not a video queue row.`);
	return row;
}
/** A request as the browser sends it, before parsing. */
const requestBody = (model: string, change: Record<string, unknown> = {}) => ({
	draft: { ...createDerivedVideoDraft(rowOf(model)), prompt },
	operationKey: keyOf(model),
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
	...change,
});
function reviewed(model: string) {
	const parsed = parseDerivedVideoRequest(requestBody(model), "review");
	if (!parsed) throw new Error(`Invalid ${model} fixture.`);
	return parsed;
}
/** A submit click: the same draft, the token and the consent, with or without the acknowledgement. */
function click(
	model: string,
	token: string,
	{ accept = true, ack }: { accept?: boolean; ack?: unknown } = {},
) {
	const parsed = parseDerivedVideoRequest(
		requestBody(model, {
			acceptUnknown: accept,
			token,
			...(ack !== undefined && { acknowledgeD4: ack }),
		}),
		"submit",
	);
	if (!parsed) throw new Error("Invalid click fixture.");
	return parsed;
}
const withRow = (model: string, change: (row: VideoQueueRow) => VideoQueueRow | undefined) => ({
	row: (key: QueueKey) => (key.model === model ? change(rowOf(model)) : derivedVideoRows.row(key)),
	schemas: derivedVideoRows.schemas,
});

type Calls = { posts: number; reads: number; bodies: unknown[] };
const calls = (): Calls => ({ posts: 0, reads: 0, bodies: [] });
const accepted = () => Response.json({ code: 200, data: { task_id: task } });
function poyo(seen: Calls, submit: () => Response = accepted): CheckFetch {
	return (async (url: string, init: RequestInit) => {
		if (url.endsWith("/api/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 100 } });
		if (init.method === "POST") {
			seen.posts++;
			seen.bodies.push(JSON.parse(String(init.body)));
			return submit();
		}
		seen.reads++;
		return Response.json({
			code: 200,
			data: {
				task_id: task,
				status: "finished",
				files: [{ file_type: "video", file_url: clip }],
			},
		});
	}) as CheckFetch;
}

/** Tracking, access and the derived video queue over one installation. */
async function studio(seen: Calls, options: DerivedVideoOptions = {}, submit?: () => Response) {
	jobs?.close();
	const store = providerStore(db);
	jobs = createJobTracking(db, store, {
		fetch: poyo(seen, submit),
		now: () => now,
		random: () => 0,
	});
	const tracker = jobs;
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		tracker.dispatchVideo,
		{ now: () => now, feeds: async () => ({}), ...options },
	);
	return { store, queue, jobs: tracker };
}
/** The same, on a balance-verified Poyo.ai key. */
async function connected(seen: Calls, options: DerivedVideoOptions = {}, submit?: () => Response) {
	const opened = await studio(seen, options, submit);
	await opened.store.save("poyo", "balance-only", now, false, 0);
	return opened;
}
type Queue = Awaited<ReturnType<typeof studio>>["queue"];
async function reviewOf(queue: Queue, request: string | ReturnType<typeof reviewed>) {
	const review = await queue.review(
		"owner",
		typeof request === "string" ? reviewed(request) : request,
	);
	if (!("token" in review)) throw new Error(`Expected a Review, got ${JSON.stringify(review)}`);
	return review;
}

describe("the structural parse", () => {
	test("acknowledgeD4 is valid only as true, and only on a submit", () => {
		const parse = (change: Record<string, unknown>, action: "review" | "submit") =>
			parseDerivedVideoRequest(requestBody("h3-max-turbo", change), action);
		expect(parse({}, "review")?.acknowledgeD4).toBe(false);
		expect(parse({ acknowledgeD4: true }, "submit")?.acknowledgeD4).toBe(true);
		expect(parse({ acknowledgeD4: true }, "review")).toBeNull();
		for (const value of [false, "true", 1, null])
			expect(parse({ acknowledgeD4: value }, "submit")).toBeNull();
	});

	test("H3 Max keeps its own parser, and only text-to-video keys parse", () => {
		const draft = requestBody("h3-max-turbo").draft;
		const h3 = { operationKey: keyOf("h3-max"), draft: { ...draft, model: "h3-max" } };
		expect(parseDerivedVideoRequest(requestBody("h3-max-turbo", h3))).toBeNull();
		const frame = {
			operationKey: { ...keyOf("h3-max-turbo"), operation: "first-frame-to-video" },
			draft: { ...draft, operation: "first-frame-to-video" },
		};
		expect(parseDerivedVideoRequest(requestBody("h3-max-turbo", frame))).toBeNull();
		expect(parseDerivedVideoRequest(requestBody("h3-max-turbo", { count: 2 }))).toBeNull();
		expect(parseDerivedVideoRequest(requestBody("h3-max-turbo", { extra: 1 }))).toBeNull();
	});

	test("a tampered draft, another owner or a bad signature is refused before any row lookup", async () => {
		const seen = calls();
		let lookups = 0;
		const { queue } = await connected(seen, {
			rows: {
				row: (key) => {
					lookups++;
					return derivedVideoRows.row(key);
				},
				schemas: derivedVideoRows.schemas,
			},
		});
		const review = await reviewOf(queue, "h3-max-turbo");
		const before = lookups;
		const tap = click("h3-max-turbo", review.token);
		const tampered = { ...tap, draft: { ...tap.draft, prompt: "Another prompt entirely" } };
		const last = review.token.at(-1) === "0" ? "1" : "0";
		const forged = click("h3-max-turbo", `${review.token.slice(0, -1)}${last}`);
		expect(await queue.submit("owner", tampered)).toEqual({ error: "invalid" });
		expect(await queue.submit("other-owner", tap)).toEqual({ error: "invalid" });
		expect(await queue.submit("owner", forged)).toEqual({ error: "invalid" });
		expect(lookups).toBe(before);
		expect(seen.posts).toBe(0);
	});
});

describe("Review, claim and replay", () => {
	const currentPricing = async (): Promise<PricingFeeds> => ({
		poyo: decodePoyoPricingFeed(bundledFeed) ?? undefined,
		poyoBasis: decodePoyoBasis(bundledBasis) ?? undefined,
	});

	describe("Kling 2.5 Turbo Pro text", () => {
		const model = "kling-2.5-turbo-pro";
		const request = (options: DerivedVideoDraft["options"]) => {
			const live = reviewed(model);
			return { ...live, draft: { ...live.draft, prompt: " Wave ", options } };
		};

		for (const aspect_ratio of ["16:9", "9:16", "1:1"]) {
			test.each([
				[5, "42"],
				[10, "84"],
			] as const)(
				`${aspect_ratio} at %i seconds costs %s credits`,
				async (duration, perRequest) => {
					now = Date.parse(bundledFeed.confirmedAt) + 1000;
					const seen = calls();
					const { queue } = await connected(seen, { feeds: currentPricing });
					const live = request({
						duration,
						aspect_ratio,
						negative_prompt: duration === 5 ? "red" : "",
					});
					const review = await queue.review("owner", live);
					if (!("token" in review)) throw new Error(JSON.stringify(review));
					expect(review).toMatchObject({
						blockers: [],
						requiresConsent: false,
						requiresAcknowledgement: false,
						quote: { status: "known", perRequest },
						wording: { d4: [d4Disclosure("poyo")] },
					});
					expect(review.wording.save).toContain("10 seconds");
					const expected = {
						model,
						input: {
							prompt: "Wave",
							aspect_ratio,
							duration,
							...(duration === 5 && { negative_prompt: "red" }),
							enable_safety_checker: false,
						},
					};
					expect(JSON.stringify(review.preview)).toBe(JSON.stringify(expected));
					expect(await queue.submit("owner", { ...live, token: review.token })).toHaveProperty(
						"jobId",
					);
					expect(JSON.stringify(seen.bodies)).toBe(JSON.stringify([expected]));
					const [job] = await imageJobStore(db).list();
					expect(job.save_seconds).toBe(10);
					expect(JSON.parse(job.video_terms ?? "[]")).toContain(review.wording.framing);
				},
			);
		}

		test("the chosen ratio and explanation are signed and missing rates need consent", async () => {
			const seen = calls();
			let omit = false;
			const { queue } = await connected(seen, {
				wording: (row, input) => ({
					...derivedVideoWording(row, input),
					...(omit && { framing: null }),
				}),
			});
			const valid = request({ duration: 10, aspect_ratio: "9:16" });
			const review = await queue.review("owner", valid);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review).toMatchObject({ quote: { status: "unknown" }, requiresConsent: true });
			const framing = review.wording.framing;
			expect(framing).toContain("Kling lists 16:9, 9:16 and 1:1 for text generation, up to 1080p");
			expect(framing).toContain("Poyo.ai showed the same choices in its form on 23 December 2026");
			expect(framing).toContain("API documents only an optional string");
			expect(framing).toContain("refuse the chosen ratio or return a different shape");
			expect(framing).not.toContain("×");
			const tap = { ...valid, token: review.token, acceptUnknown: true };
			const invalid: DerivedVideoDraft["options"][] = [
				{ duration: 10 },
				...["auto", "21:9", "4:3", 1, false].map((aspect_ratio) => ({
					duration: 10,
					aspect_ratio,
				})),
				{ duration: 10, aspect_ratio: "9:16", resolution: "720p" },
				{ duration: 10, aspect_ratio: "9:16", negative_prompt: "é".repeat(2001) },
			];
			for (const options of invalid) {
				expect(await queue.review("owner", request(options))).toEqual({ error: "invalid" });
			}
			expect(
				await queue.submit("owner", {
					...tap,
					draft: request({ duration: 10, aspect_ratio: "1:1" }).draft,
				}),
			).toEqual({ error: "invalid" });
			expect(await queue.submit("owner", { ...tap, acceptUnknown: false })).toEqual({
				error: "invalid",
			});
			omit = true;
			expect(await queue.submit("owner", tap)).toHaveProperty("error", "stale");
			expect(seen.posts).toBe(0);
			omit = false;
			expect(await queue.submit("owner", tap)).toHaveProperty("jobId");
			expect(seen.posts).toBe(1);
		});

		test("missing or changed documents and schemas block Review and stale unused approvals", async () => {
			const seen = calls();
			const pins: Record<string, string> = { ...manuals };
			const base = derivedVideoRows.schemas(keyOf(model));
			if (!base?.rest) throw new Error("Missing Kling inputs");
			let schemas = base;
			const { queue } = await connected(seen, {
				manualPins: pins,
				rows: { ...derivedVideoRows, schemas: () => schemas },
			});
			const approved = await reviewOf(queue, model);
			const invalid = async () => {
				expect(await queue.review("owner", reviewed(model))).toEqual({ error: "invalid" });
				expect(await queue.submit("owner", click(model, approved.token))).toHaveProperty(
					"error",
					"stale",
				);
			};
			const documents = Object.keys(pins).filter(
				(key) => key === model || key.startsWith(`${model}:text-to-video:`),
			);
			expect(documents).toHaveLength(4);
			for (const source of documents) {
				const pin = pins[source];
				delete pins[source];
				await invalid();
				pins[source] = "a".repeat(64);
				await invalid();
				pins[source] = pin;
			}
			for (const side of ["catalog", "rest"] as const) {
				const source = base[side];
				if (!source) throw new Error("Missing Kling input");
				schemas = { ...base, [side]: { ...source, sha256: "a".repeat(64) } };
				await invalid();
				schemas = {
					...base,
					[side]: { ...source, schema: { ...source.schema, title: "changed" } },
				};
				await invalid();
			}
			schemas = { ...base, rest: null };
			await invalid();
			expect(seen.posts).toBe(0);
			expect(await imageJobStore(db).list()).toHaveLength(0);
		});

		test("rechecks the inputs across pricing reads and the manual before handoff", async () => {
			const pins: Record<string, string> = { ...manuals };
			const base = derivedVideoRows.schemas(keyOf(model));
			if (!base?.rest) throw new Error("Missing Kling inputs");
			let schemas = base;
			let withdraw = false;
			const posts: string[] = [];
			const queue = await createDerivedVideoQueue(
				inClaim("run", () => {
					delete pins[model];
				})(db),
				createVideoAccess(db, providerStore(db)),
				async (id) => {
					posts.push(id);
				},
				{
					now: () => now,
					manualPins: pins,
					rows: { ...derivedVideoRows, schemas: () => schemas },
					feeds: async () => {
						if (withdraw) schemas = { ...base, rest: null };
						return {};
					},
				},
			);
			await providerStore(db).save("poyo", "balance-only", now, false, 0);
			const approved = await reviewOf(queue, model);
			const tap = click(model, approved.token);
			withdraw = true;
			expect(await queue.review("owner", reviewed(model))).toEqual({ error: "invalid" });
			schemas = base;
			expect(await queue.submit("owner", tap)).toHaveProperty("error", "stale");
			expect(pins[model]).toBeDefined();
			withdraw = false;
			schemas = base;
			expect(await queue.submit("owner", tap)).toHaveProperty("error", "stale");
			expect(pins[model]).toBeUndefined();
			expect(posts).toHaveLength(0);
			expect(await imageJobStore(db).list()).toHaveLength(0);
		});
	});

	test("Seedance 2.6 withdraws new approvals when the manual changes", async () => {
		const model = "seedance-2.6";
		const seen = calls();
		const { queue } = await connected(seen);
		const original = await reviewOf(queue, model);
		const stalePins: Record<string, string>[] = [{}, { [model]: "a".repeat(64) }];
		for (const manualPins of stalePins) {
			const changed = await studio(seen, { manualPins });
			expect(await changed.queue.review("owner", reviewed(model))).toEqual({ error: "invalid" });
			expect(
				await changed.queue.submit("owner", click(model, original.token, { ack: true })),
			).toMatchObject({ error: "stale" });
		}
		expect(seen.posts).toBe(0);
	});

	test("Seedance 2.6 signs Auto ceilings and requires D4 and charge acceptance before dispatch", async () => {
		const model = "seedance-2.6";
		now = Date.parse(bundledFeed.confirmedAt) + 1000;
		const seen = calls();
		let omitFraming = false;
		const { queue } = await connected(seen, {
			feeds: currentPricing,
			wording: (row, input) => ({
				...derivedVideoWording(row, input),
				...(omitFraming && { framing: null }),
			}),
		});
		const review = await reviewOf(queue, model);
		expect(review).toMatchObject({
			quote: { status: "known", perRequest: "202.4" },
			requiresConsent: false,
			requiresTerms: true,
			acceptTerms: false,
			requiresAcknowledgement: true,
			wording: { d4: [d4Acknowledgement("both")] },
			blockers: [],
		});
		expect(review.wording.framing).toContain("chooses the aspect ratio from the prompt");
		expect(review.wording.framing).toContain(
			"Siluet infers limits of 1,470 px per edge and 927,408 px from BytePlus’s Seedance 2.6 table.",
		);
		expect(review.wording.framing).not.toContain("×");
		expect(review.wording.price).toContain("requested seconds");
		expect(review.wording.price).toContain("output duration");
		expect(review.wording.output).toContain("does not specify the codec at 720p");
		expect(review.wording.output).toContain("charged for a clip Gallery cannot save");
		expect(review.wording.save).toContain("30 seconds");
		const tap = parseDerivedVideoRequest(
			requestBody(model, { token: review.token, acknowledgeD4: true, acceptTerms: true }),
			"submit",
		);
		if (!tap) throw new Error("Missing Seedance 2.6 submit");
		expect(await queue.submit("owner", { ...tap, acknowledgeD4: false })).toEqual({
			error: "invalid",
		});
		const noTerms = click(model, review.token, { ack: true, accept: false });
		expect(await queue.submit("owner", noTerms)).toEqual({ error: "invalid" });
		omitFraming = true;
		expect(await queue.submit("owner", tap)).toMatchObject({ error: "stale" });
		omitFraming = false;
		expect(seen.posts).toBe(0);
		expect(await queue.submit("owner", tap)).toHaveProperty("jobId");
		const expected = {
			model,
			input: {
				prompt,
				aspect_ratio: "auto",
				duration: 4,
				generate_audio: true,
				resolution: "720p",
			},
		};
		expect(JSON.stringify(review.preview)).toBe(JSON.stringify(expected));
		expect(JSON.stringify(seen.bodies)).toBe(JSON.stringify([expected]));
	});

	test("Seedance 2.6 signs BytePlus sizes and asks for unknown-price consent without a rate", async () => {
		const model = "seedance-2.6";
		const seen = calls();
		const { queue } = await connected(seen);
		const start = reviewed(model);
		for (const [aspect_ratio, size] of [
			["21:9", "1470 × 630"],
			["16:9", "1280 × 720"],
			["4:3", "1112 × 834"],
			["1:1", "960 × 960"],
			["3:4", "834 × 1112"],
			["9:16", "720 × 1280"],
		]) {
			const options = { ...start.draft.options, aspect_ratio, duration: 30, generate_audio: false };
			const draft = { ...start.draft, options };
			const review = await queue.review("owner", { ...start, draft });
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review.wording.framing).toContain(
				`BytePlus lists ${size} pixels for this setting. Poyo.ai may return a different size.`,
			);
			expect(review.requiresConsent).toBe(true);
			const tap = { ...click(model, review.token, { ack: true, accept: false }), draft };
			expect(await queue.submit("owner", tap)).toEqual({ error: "invalid" });
		}
		expect(seen.posts).toBe(0);
	});

	test.each([
		["480p", "992 px per edge and 428,544 px"],
		["720p", "1,470 px per edge and 927,408 px"],
	])("Seedance 2.5 Flash text Auto uses the inferred %s ceilings", async (resolution, limits) => {
		const model = "seedance-2.5-flash";
		const seen = calls();
		const row = rowOf(model);
		let current = row;
		const { queue } = await connected(seen, { rows: withRow(model, () => current) });
		const start = reviewed(model);
		expect(start.draft.options).toMatchObject({ resolution: "720p", aspect_ratio: "auto" });
		const draft = { ...start.draft, options: { ...start.draft.options, resolution } };
		const review = await queue.review("owner", { ...start, draft });
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.framing).toContain(
			`The model chooses the aspect ratio. Siluet infers limits of ${limits} from BytePlus`,
		);
		expect(review.wording.framing).toContain("still charged");
		const tap = { ...click(model, review.token, { ack: true }), draft };
		if (resolution === "720p") {
			if (!row.cells) throw new Error("Missing Flash cells");
			current = {
				...row,
				cells: {
					...row.cells,
					offered: row.cells.offered.filter((cell) => cell.aspect_ratio !== "auto"),
				},
			};
			expect(await queue.submit("owner", tap)).toEqual({ error: "stale" });
			expect(seen.posts).toBe(0);
			current = row;
		}
		expect(await queue.submit("owner", tap)).toHaveProperty("jobId");
		expect(seen.bodies).toEqual([
			{
				model,
				input: { prompt, resolution, aspect_ratio: "auto", duration: 4, generate_audio: true },
			},
		]);
	});

	test.each(["fixed", "expanded"])(
		"G14c %s retains the 21:9 claim across a projection switch, but stales an unused approval",
		async (version) => {
			const model = "seedance-2";
			const seen = calls();
			now = Date.parse(bundledFeed.confirmedAt) + 1000;
			const fixed = standardFixedFixture();
			const expanded = rowOf(model);
			const row = version === "fixed" ? fixed : expanded;
			const next = version === "fixed" ? expanded : fixed;
			const { queue } = await connected(seen, {
				rows: withRow(model, () => row),
				feeds: currentPricing,
			});
			const start = reviewed(model);
			expect(start.draft.options).toEqual({
				aspect_ratio: "1:1",
				duration: 4,
				generate_audio: false,
				resolution: "1080p",
			});
			expect(row.d4.d4).toBe("open-absent");
			const unused = await reviewOf(queue, model);
			expect(unused.quote).toMatchObject({ status: "known", perRequest: "360" });
			const draft = { ...start.draft, options: { ...start.draft.options, aspect_ratio: "21:9" } };
			const review = await queue.review("owner", { ...start, draft });
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			const tap = { ...click(model, review.token, { accept: false }), draft };
			const claim = await queue.submit("owner", tap);
			if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
			jobs?.close();
			jobs = undefined;
			await db.close();
			db = await openInstallation(directory);
			const reopened = await studio(seen, {
				rows: withRow(model, () => next),
				feeds: currentPricing,
			});
			expect(
				await reopened.queue.submit("owner", click(model, unused.token, { accept: false })),
			).toMatchObject({ error: "stale" });
			await reopened.store.remove("poyo");
			expect(await reopened.queue.submit("owner", tap)).toEqual(claim);
			const [job] = await imageJobStore(db).list();
			expect(job.id).toBe(claim.jobId);
			expect(JSON.parse(job.contract ?? "{}")).toMatchObject({
				rowDigest: row.contract,
				frameCell: { resolution: "1080p", aspect_ratio: "21:9" },
			});
			expect(contractFrameAllowance(job)).toBe("seedance-2-1080p-21x9-v1");
			expect(seen.posts).toBe(1);
		},
	);

	test.each(["fixed", "expanded"])(
		"G14c %s requires the measured row, both schemas and a complete issuer even for a fixed choice",
		async (version) => {
			const seen = calls();
			const model = "seedance-2";
			const row = version === "fixed" ? standardFixedFixture() : rowOf(model);
			const issuer = textFrameIssuers.find((i) => i.digest === row.contract);
			if (!issuer || !row.save) throw new Error("Missing Standard issuer or Save limit.");
			const schemas = derivedVideoRows.schemas(row.key);
			if (!row.cells || !schemas?.rest) throw new Error("Missing Standard text evidence.");
			let current = row;
			let pins = schemas;
			const frameIssuers = [...textFrameIssuers];
			const { queue } = await connected(seen, {
				rows: { row: () => current, schemas: () => pins },
				frameIssuers,
			});
			const live = reviewed(model);
			const review = await reviewOf(queue, model);
			const check = async () => {
				expect(await queue.review("owner", live)).toEqual({ error: "invalid" });
				expect(await queue.submit("owner", click(model, review.token))).toEqual({ error: "stale" });
			};
			for (const change of [
				{ contract: version === "fixed" ? rowOf(model).contract : standardFixedFixture().contract },
				{ fixed: { aspect_ratio: "auto" } },
				{ save: { ...row.save, seconds: 14 } },
				{
					cells: {
						...row.cells,
						offered: row.cells.offered.filter((cell) => cell.aspect_ratio !== "21:9"),
					},
				},
			]) {
				current = { ...row, ...change };
				await check();
			}
			current = row;
			for (const source of ["catalog", "rest"] as const) {
				const entry = schemas[source];
				if (!entry) throw new Error(source);
				for (const changed of [
					{ ...entry, sha256: "0".repeat(64) },
					{ ...entry, schema: { ...entry.schema, description: "changed" } },
				]) {
					pins = { ...schemas, [source]: changed };
					await check();
				}
			}
			pins = { ...schemas, rest: null };
			await check();
			pins = schemas;
			frameIssuers.length = 0;
			for (const bad of [
				{ ...issuer, model: "flux-3/text-to-video" as const },
				{ ...issuer, allowances: issuer.allowances.slice(1) },
				{ ...issuer, legacy: true as const },
			]) {
				frameIssuers[0] = bad;
				await check();
			}
			frameIssuers.length = 0;
			await check();
			expect(await imageJobStore(db).list()).toEqual([]);
			expect(seen.posts).toBe(0);
		},
	);

	test("G14c Auto rechecks evidence after pricing before signing or claiming", async () => {
		const seen = calls();
		const model = "seedance-2";
		const row = rowOf(model);
		const issuer = textFrameIssuers.find((i) => i.digest === row.contract);
		if (!issuer) throw new Error("Missing Standard issuer.");
		const frameIssuers = [issuer];
		let withdraw = true;
		const { queue } = await connected(seen, {
			rows: withRow(model, () => row),
			frameIssuers,
			feeds: async () => {
				if (withdraw) frameIssuers.length = 0;
				return {};
			},
		});
		const start = reviewed(model);
		const draft = {
			...start.draft,
			options: { ...start.draft.options, resolution: "720p", aspect_ratio: "auto" },
		};
		const live = { ...start, draft };
		expect(await queue.review("owner", live)).toEqual({ error: "invalid" });
		frameIssuers.push(issuer);
		withdraw = false;
		const review = await queue.review("owner", live);
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		withdraw = true;
		expect(await queue.submit("owner", { ...click(model, review.token), draft })).toEqual({
			error: "stale",
		});
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(seen.posts).toBe(0);
	});

	test.each([
		["480p", "80", "992 px per edge and 428,544 px"],
		["720p", "160", "1,470 px per edge and 927,408 px"],
	])(
		"G14c Auto signs the %s limit and price, then replays after withdrawal",
		async (resolution, perRequest, limits) => {
			const model = "seedance-2";
			now = Date.parse(bundledFeed.confirmedAt) + 1000;
			const seen = calls();
			const row = rowOf(model);
			let current: VideoQueueRow | undefined = row;
			let priced = false;
			const { queue, store } = await connected(seen, {
				rows: withRow(model, () => current),
				feeds: async () => (priced ? currentPricing() : {}),
			});
			const start = reviewed(model);
			const draft = {
				...start.draft,
				options: { ...start.draft.options, resolution, aspect_ratio: "auto" },
			};
			const request = { ...start, draft };
			const unknown = await queue.review("owner", request);
			if (!("token" in unknown)) throw Error(JSON.stringify(unknown));
			expect(unknown.requiresConsent).toBeTrue();
			expect(
				await queue.submit("owner", { ...click(model, unknown.token, { accept: false }), draft }),
			).toEqual({ error: "invalid" });
			priced = true;
			const review = await queue.review("owner", request);
			if (!("token" in review)) throw Error(JSON.stringify(review));
			expect(review).toMatchObject({
				quote: { status: "known", perRequest },
				requiresConsent: false,
				requiresAcknowledgement: false,
				blockers: [],
			});
			expect(review.wording.framing).toContain(
				`Siluet infers that the model chooses from the prompt, with limits of ${limits} from BytePlus’s Seedance 2.0 table.`,
			);
			expect(review.wording.framing).toContain("still charged");
			const tap = { ...click(model, review.token, { accept: false }), draft };
			current = standardFixedFixture();
			expect(await queue.submit("owner", tap)).toEqual({ error: "stale" });
			expect(seen.posts).toBe(0);
			current = row;
			const claim = await queue.submit("owner", tap);
			expect(claim).toHaveProperty("jobId");
			const [job] = await imageJobStore(db).list();
			expect(job.save_seconds).toBe(15);
			expect(JSON.parse(job.video_terms ?? "[]")).toContain(review.wording.framing);
			const contract = JSON.parse(job.contract ?? "{}");
			expect(contract.rowDigest).toBe(row.contract);
			expect(contract.frameAllowance).toBeUndefined();
			expect(contractFrameAllowance(job)).toBeUndefined();
			await store.remove("poyo");
			current = undefined;
			expect(await queue.submit("owner", tap)).toEqual(claim);
			expect(seen.posts).toBe(1);
			const input = {
				prompt,
				aspect_ratio: "auto",
				duration: 4,
				generate_audio: false,
				resolution,
				enable_safety_checker: false,
			};
			expect(JSON.stringify(seen.bodies)).toBe(JSON.stringify([{ model, input }]));
		},
	);

	test.each(
		["seedance-2-fast", "seedance-2-mini"].flatMap((model) => [
			[model, "480p", "992 px per edge and 428,544 px"],
			[model, "720p", "1,470 px per edge and 927,408 px"],
		]),
	)("%s offers Auto at %s as a choice and says what is inferred", async (model, tier, limits) => {
		const seen = calls();
		const row = rowOf(model);
		let current = row;
		const { queue } = await connected(seen, { rows: withRow(model, () => current) });
		const start = reviewed(model);
		expect(start.draft.options).toEqual({
			aspect_ratio: "1:1",
			duration: 4,
			generate_audio: false,
			resolution: "720p",
		});
		const fixed = await queue.review("owner", start);
		if (!("token" in fixed)) throw new Error(JSON.stringify(fixed));
		expect(fixed.wording.framing ?? "").not.toContain("Auto");

		const options = { ...start.draft.options, aspect_ratio: "auto", resolution: tier };
		const draft = { ...start.draft, options };
		const review = await queue.review("owner", { ...start, draft });
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.framing).toStartWith(
			`Poyo.ai does not say how Auto picks the aspect ratio. Siluet infers limits of ${limits} from BytePlus’s Seedance 2.0 table.`,
		);
		expect(review.wording.framing).toContain("still charged");
		// These keys have no routing text, so nothing can contradict the framing.
		expect(review.wording.routing).toBeUndefined();
		const tap = { ...click(model, review.token), draft };
		if (!row.cells) throw new Error(`Missing ${model} cells`);
		current = {
			...row,
			cells: {
				...row.cells,
				offered: row.cells.offered.filter((cell) => cell.aspect_ratio !== "auto"),
			},
		};
		expect(await queue.submit("owner", tap)).toEqual({ error: "stale" });
		expect(seen.posts).toBe(0);
		current = row;
		const claim = await queue.submit("owner", tap);
		expect(claim).toHaveProperty("jobId");
		current = { ...row, contract: "0".repeat(64) };
		expect(await queue.submit("owner", tap)).toEqual(claim);
		expect(seen.posts).toBe(1);
		const input = {
			prompt,
			aspect_ratio: "auto",
			duration: 4,
			generate_audio: false,
			resolution: tier,
			enable_safety_checker: false,
		};
		expect(seen.bodies).toEqual([{ model, input }]);
		const [sent] = seen.bodies as { input: object }[];
		expect(Object.keys(sent.input)).toEqual(Object.keys(input));
	});

	test("Kling 4.5 Preview still refuses Auto and its routing says why", async () => {
		const model = "kling-4.5-preview";
		const seen = calls();
		const { queue } = await connected(seen);
		const start = reviewed(model);
		const review = await queue.review("owner", start);
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.routing).toContain(
			"Siluet sends the selected ratio because auto has no documented size limit.",
		);
		const options = { ...start.draft.options, aspect_ratio: "auto", resolution: "480p" };
		expect(await queue.review("owner", { ...start, draft: { ...start.draft, options } })).toEqual({
			error: "invalid",
		});
		expect(seen.posts).toBe(0);
	});

	// Fixed-ratio contracts from 69a7c2ff2, before the 720p Auto offer.
	for (const [model, short, long, previousContract] of [
		[
			"flux-3.1/text-to-video",
			"120",
			"480",
			"6dd4db60d8742d2a3e0f10656f307906e1e098e9b7c868424131542e524e77df",
		],
		[
			"flux-3.1-fast/text-to-video",
			"100",
			"400",
			"2a487809329afc00f333ec2b46ad25643ab5c9121a4941bcddcb1ca908553eaa",
		],
	] as const) {
		describe(model, () => {
			const row = rowOf(model);
			if (!row.cells) throw new Error("Missing FLUX cells");
			const fixedOnly: VideoQueueRow = {
				...row,
				contract: previousContract,
				cells: {
					...row.cells,
					offered: row.cells.offered.filter((cell) => cell.aspect_ratio !== "auto"),
					held: [
						{
							cell: { aspect_ratio: "auto", resolution: "720p" },
							state: "unknown",
							question: 11,
							reason: "720p × auto: no stated frame",
						},
						...row.cells.held,
					],
				},
			};
			const auto = (duration: number) => {
				const live = reviewed(model);
				const options = { aspect_ratio: "auto", duration, resolution: "720p" };
				return { ...live, draft: { ...live.draft, options } };
			};

			test.each([
				[5, short],
				[20, long],
			] as const)(
				"Auto at %i seconds costs %s credits and signs the inferred HD limits",
				async (duration, perRequest) => {
					now = Date.parse(bundledFeed.confirmedAt) + 1000;
					const seen = calls();
					const { queue } = await connected(seen, { feeds: currentPricing });
					const live = auto(duration);
					const review = await reviewOf(queue, live);
					expect(review).toMatchObject({
						blockers: [],
						quote: { status: "known", perRequest },
						requiresConsent: false,
						requiresAcknowledgement: true,
						wording: { d4: [d4Acknowledgement("both")] },
					});
					expect(review.wording.framing).toStartWith(
						"Poyo.ai says the model chooses the aspect ratio. Black Forest Labs says Auto uses the prompt. Siluet infers that the model chooses among the eight HD sizes Black Forest Labs lists, up to 1,440 px per edge and 921,600 pixels in total. Actual dimensions may differ.",
					);
					expect(review.wording.framing).toContain("outside Gallery's limits is still charged");
					expect(review.wording.selection).toBe("Selected output · 720p · auto");
					expect(JSON.stringify(review.wording)).not.toMatch(
						/×|1,?440\s*x\s*640|1,?280\s*x\s*704/i,
					);
					expect(review.wording.output).toContain("one video");
					expect(review.wording.save).toContain("up to 20 seconds");
					const expected = {
						model,
						input: { prompt, aspect_ratio: "auto", duration, resolution: "720p" },
					};
					expect(JSON.stringify(review.preview)).toBe(JSON.stringify(expected));
					const tap = { ...live, token: review.token };
					expect(await queue.submit("owner", tap)).toEqual({ error: "invalid" });
					expect(seen.posts).toBe(0);
					expect(await queue.submit("owner", { ...tap, acknowledgeD4: true })).toHaveProperty(
						"jobId",
					);
					expect(JSON.stringify(seen.bodies)).toBe(JSON.stringify([expected]));
					const [job] = await imageJobStore(db).list();
					expect(JSON.parse(job.video_terms ?? "[]")).toContain(review.wording.framing);
					expect(job.save_seconds).toBe(20);
					expect(contractFrameAllowance(job)).toBeUndefined();
				},
			);

			test("Auto refuses altered options, stale framing and missing price consent before submission", async () => {
				const seen = calls();
				let current = row;
				let omit = false;
				const { queue } = await connected(seen, {
					rows: withRow(model, () => current),
					wording: (row, input) => ({
						...derivedVideoWording(row, input),
						...(omit && { framing: null }),
					}),
				});
				const live = auto(5);
				const review = await reviewOf(queue, live);
				expect(review).toMatchObject({ quote: { status: "unknown" }, requiresConsent: true });
				const tap = { ...live, token: review.token, acknowledgeD4: true };
				expect(await queue.submit("owner", tap)).toEqual({ error: "invalid" });
				const accepted = { ...tap, acceptUnknown: true };
				const changes: DerivedVideoDraft["options"][] = [
					{ duration: 4 },
					{ duration: 5.5 },
					{ duration: 21 },
					{ resolution: "1080p" },
					{ enable_safety_checker: false },
					{ mode: "fast" },
				];
				for (const change of changes) {
					const draft = { ...live.draft, options: { ...live.draft.options, ...change } };
					expect(await queue.review("owner", { ...live, draft })).toEqual({ error: "invalid" });
					expect(await queue.submit("owner", { ...accepted, draft })).toEqual({ error: "invalid" });
				}
				expect(await queue.submit("owner", { ...accepted, draft: auto(20).draft })).toEqual({
					error: "invalid",
				});
				omit = true;
				expect(await queue.submit("owner", accepted)).toMatchObject({ error: "stale" });
				omit = false;
				current = fixedOnly;
				expect(await queue.submit("owner", accepted)).toEqual({ error: "stale" });
				expect(seen.posts).toBe(0);
				current = row;
				expect(await queue.submit("owner", accepted)).toHaveProperty("jobId");
				expect(seen.posts).toBe(1);
			});

			test("Auto rechecks the offer after pricing and before commit", async () => {
				const manualPins: Record<string, string> = {
					[model]: "6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
				};
				let current: VideoQueueRow | undefined = row;
				let withdraw = false;
				let wrote = false;
				const posts: string[] = [];
				const queue = await createDerivedVideoQueue(
					inClaim("run", () => {
						wrote = true;
						if (model === "flux-3.1/text-to-video") current = undefined;
						else delete manualPins[model];
					})(db),
					createVideoAccess(db, providerStore(db)),
					async (id) => {
						posts.push(id);
					},
					{
						now: () => now,
						manualPins,
						rows: withRow(model, () => current),
						feeds: async () => {
							if (withdraw) current = undefined;
							return {};
						},
					},
				);
				await providerStore(db).save("poyo", "balance-only", now, false, 0);
				const live = auto(5);
				const review = await reviewOf(queue, live);
				const tap = { ...live, token: review.token, acknowledgeD4: true, acceptUnknown: true };
				withdraw = true;
				expect(await queue.review("owner", live)).toEqual({ error: "invalid" });
				current = row;
				expect(await queue.submit("owner", tap)).toEqual({ error: "stale" });
				expect(wrote).toBe(false);
				withdraw = false;
				current = row;
				expect(await queue.submit("owner", tap)).toEqual({ error: "stale" });
				expect(wrote).toBe(true);
				expect(posts).toHaveLength(0);
				expect(await imageJobStore(db).list()).toHaveLength(0);
			});

			test("adding Auto preserves earlier fixed drafts and claims, but refreshes unused approvals", async () => {
				const seen = calls();
				let current = fixedOnly;
				const { queue } = await connected(seen, { rows: withRow(model, () => current) });
				const fixed = { ...reviewed(model), draft: createDerivedVideoDraft(current, prompt) };
				const review = await reviewOf(queue, fixed);
				const unused = await reviewOf(queue, fixed);
				const tap = { ...fixed, token: review.token, acknowledgeD4: true, acceptUnknown: true };
				const claim = await queue.submit("owner", tap);
				expect(claim).toHaveProperty("jobId");
				const [job] = await imageJobStore(db).list();
				expect(JSON.parse(job.contract ?? "{}").rowDigest).toBe(previousContract);
				current = row;
				expect(await queue.submit("owner", tap)).toEqual(claim);
				expect(await queue.submit("owner", { ...tap, acknowledgeD4: false })).toEqual({
					error: "invalid",
				});
				expect(await queue.submit("owner", { ...tap, token: unused.token })).toMatchObject({
					error: "stale",
					review: { preview: review.preview },
				});
				expect(seen.posts).toBe(1);
			});
		});
	}

	test.each([
		["flux-3.1/text-to-video", "720p", "480"],
		["flux-3.1-fast/text-to-video", "1080p", "800"],
	] as const)(
		"%s claims one 20-second video only after D4 acknowledgement",
		async (model, resolution, credits) => {
			now = Date.parse(bundledFeed.confirmedAt) + 1000;
			const seen = calls();
			const { queue } = await connected(seen, { feeds: currentPricing });
			const start = reviewed(model);
			expect(start.draft.options).toEqual({
				resolution: "1080p",
				aspect_ratio: "4:3",
				duration: 5,
			});
			const options = {
				resolution,
				aspect_ratio: resolution === "720p" ? "16:9" : "4:3",
				duration: 20,
			};
			for (const duration of [4, 5.5, 21]) {
				const draft = { ...start.draft, options: { ...options, duration } };
				expect(await queue.review("owner", { ...start, draft })).toEqual({ error: "invalid" });
			}
			const request = { ...start, draft: { ...start.draft, options } };
			const review = await queue.review("owner", request);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review.requiresAcknowledgement).toBe(true);
			expect(review.quote).toMatchObject({ status: "known", perRequest: credits });
			expect(review.wording.output).toContain("one video");
			expect(review.wording.framing).toContain(
				resolution === "720p" ? "1280 × 704" : "1632 × 1216",
			);
			expect(review.wording.save).toContain("up to 20 seconds");
			const submit = { ...request, token: review.token };
			expect(await queue.submit("owner", submit)).toEqual({ error: "invalid" });
			expect(seen.posts).toBe(0);
			const acknowledged = { ...submit, acknowledgeD4: true };
			const claimed = await queue.submit("owner", acknowledged);
			expect(claimed).toHaveProperty("jobId");
			expect(await queue.submit("owner", acknowledged)).toEqual(claimed);
			expect(seen.bodies).toEqual([{ model, input: { prompt, ...options } }]);
			const [job] = await imageJobStore(db).list();
			expect(job).toMatchObject({ model, operation: "text-to-video", save_seconds: 20 });
			expect(contractReader(job.contract, "video")).toBe("current");
			expect(contractFrameAllowance(job)).toBeUndefined();
		},
	);

	test("Review takes unknown-price consent and states the same path, Save limit, output and access", async () => {
		const seen = calls();
		const { queue } = await connected(seen);
		const review = await reviewOf(queue, "h3-max-turbo");
		expect(review.quote).toMatchObject({ status: "unknown" });
		expect(review.requiresConsent).toBe(true);
		expect(review.requiresAcknowledgement).toBe(false);
		expect(review.blockers).toEqual([]);
		expect(review.wording).toEqual(
			derivedVideoWording(rowOf("h3-max-turbo"), reviewed("h3-max-turbo").draft.options),
		);
		expect(review.wording.samePath).toBe(
			"Same request path as verified H3 Max on Poyo.ai. Options from Poyo.ai's schema dated 2026-12-22 (51e1b35). This model was not tested individually.",
		);
		expect(review.wording.save).toContain("up to 15 seconds");
		expect(review.preview).toEqual({
			model: "h3-max-turbo",
			input: { prompt, ...reviewed("h3-max-turbo").draft.options, enable_safety_checker: false },
		});
		const declined = click("h3-max-turbo", review.token, { accept: false });
		expect(await queue.submit("owner", declined)).toEqual({ error: "invalid" });
		expect(seen.posts).toBe(0);
	});

	test("a claim stores the poyo-video-v1 contract and the row's Save limit, then saves the one video", async () => {
		const seen = calls();
		const { queue, jobs: tracker } = await connected(seen);
		const row = rowOf("h3-max-turbo");
		const review = await reviewOf(queue, "h3-max-turbo");
		const claimed = await queue.submit("owner", click("h3-max-turbo", review.token));
		if (!("jobId" in claimed)) throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
		expect(seen.posts).toBe(1);
		const [job] = await imageJobStore(db).list();
		expect(job).toMatchObject({
			model: "h3-max-turbo",
			operation: "text-to-video",
			save_seconds: row.save?.seconds,
			accepted_unknown: 1,
		});
		expect(contractReader(job.contract, "video")).toBe("current");
		expect(JSON.parse(job.contract ?? "")).toMatchObject({
			adapter: "poyo-video-v1",
			operationKey: row.key,
			rowDigest: row.contract,
		});
		// Every frame field is sent explicitly; nothing is left to a provider default.
		const sent = (seen.bodies[0] as { input: Record<string, unknown> }).input;
		for (const wire of row.cells?.fields ?? []) expect(sent).toHaveProperty(wire);
		expect(sent.enable_safety_checker).toBe(false);
		now += 2_000;
		await tracker.refresh(claimed.jobId);
		now += 5_000;
		expect(await tracker.readForSave(claimed.jobId)).toEqual({
			kind: "delivered",
			delivery: { url: clip, fallback: null },
		});
	});

	test("a claimed Review replays after a re-pin removes its row, with no second POST, and still saves", async () => {
		const seen = calls();
		const first = await connected(seen);
		const review = await reviewOf(first.queue, "h3-max-turbo");
		const tap = click("h3-max-turbo", review.token);
		const claimed = await first.queue.submit("owner", tap);
		if (!("jobId" in claimed)) throw new Error("Queue refused.");
		const removed = await studio(seen, { rows: withRow("h3-max-turbo", () => undefined) });
		await removed.jobs.resume();
		expect(await removed.queue.submit("owner", tap)).toEqual(claimed);
		expect(seen.posts).toBe(1);
		now += 2_000;
		await removed.jobs.refresh(claimed.jobId);
		now += 5_000;
		expect(await removed.jobs.readForSave(claimed.jobId)).toMatchObject({ kind: "delivered" });
	});

	test("a derived video link Review follows its own manual re-pin and a claimed Review still replays", async () => {
		const seen = calls();
		const previous = await connected(seen, { manualPins: {} });
		const frameKey = { ...keyOf("h3-max"), operation: "first-frame-to-video" } as const;
		const row = videoQueueRowFor(frameKey);
		if (!row) throw new Error("Missing H3 Max frame row.");
		const payload = requestBody("h3-max-turbo", {
			operationKey: frameKey,
			draft: createDerivedVideoDraft(row, prompt, ["https://media.example.org/start.png"]),
		});
		const input = parseDerivedVideoRequest(payload, "review");
		if (!input) throw new Error("Invalid frame Review.");
		const oldReview = await previous.queue.review("owner", input);
		if (!("token" in oldReview)) throw new Error("Expected a frame Review.");
		const unused = parseDerivedVideoRequest(
			{
				...payload,
				token: oldReview.token,
				acceptUnknown: true,
			},
			"submit",
		);
		if (!unused) throw new Error("Invalid frame submit.");
		const current = await studio(seen);
		expect(await current.queue.submit("owner", unused)).toMatchObject({
			error: "stale",
			review: { token: expect.any(String) },
		});
		expect(seen.posts).toBe(0);

		const priorWriter = await studio(seen, { manualPins: {} });
		const claimed = await priorWriter.queue.submit("owner", unused);
		expect(claimed).toMatchObject({ jobId: expect.any(String) });
		expect(await current.queue.submit("owner", unused)).toEqual(claimed);
		expect(seen.posts).toBe(1);
	});

	test("an unclaimed Review of a removed or narrowed row is stale with zero POSTs", async () => {
		const seen = calls();
		const { queue } = await connected(seen);
		const review = await reviewOf(queue, "h3-max-turbo");
		const tap = click("h3-max-turbo", review.token);
		const removed = await studio(seen, { rows: withRow("h3-max-turbo", () => undefined) });
		expect(await removed.queue.submit("owner", tap)).toEqual({ error: "stale" });
		const chosen = Number(tap.draft.options.duration);
		const narrowed = await studio(seen, {
			rows: withRow("h3-max-turbo", (row) => ({
				...row,
				fields: row.fields.map((field) =>
					field.wire === "duration" ? { ...field, min: chosen + 1, preselect: chosen + 1 } : field,
				),
			})),
		});
		expect(await narrowed.queue.submit("owner", tap)).toEqual({ error: "stale" });
		expect(seen.posts).toBe(0);
	});

	test("changed wording, Save limit, contract digest or credential revision makes the Review stale", async () => {
		const seen = calls();
		const save = rowOf("h3-max-turbo").save as NonNullable<VideoQueueRow["save"]>;
		const changes: DerivedVideoOptions[] = [
			{ wording: (row) => ({ ...derivedVideoWording(row), samePath: "Another path." }) },
			{ rows: withRow("h3-max-turbo", (row) => ({ ...row, save: { ...save, seconds: 10 } })) },
			{ rows: withRow("h3-max-turbo", (row) => ({ ...row, contract: "0".repeat(64) })) },
		];
		for (const change of changes) {
			const { queue } = await connected(seen);
			const review = await reviewOf(queue, "h3-max-turbo");
			const changed = await studio(seen, change);
			expect(
				await changed.queue.submit("owner", click("h3-max-turbo", review.token)),
			).toMatchObject({ error: "stale", review: { token: expect.any(String) } });
		}
		const { store, queue } = await connected(seen);
		const review = await reviewOf(queue, "h3-max-turbo");
		await store.save("poyo", "replacement", now, false, 1);
		expect(await queue.submit("owner", click("h3-max-turbo", review.token))).toMatchObject({
			error: "stale",
		});
		expect(seen.posts).toBe(0);
	});
});

describe("D4 at the video Queue site (Check 5)", () => {
	const open = "grok-imagine-video-1.5";
	test.each([
		{ d4: "open-absent-fixed" },
		{ d4: "contradiction" },
		{ d4: "refused" },
		{ d4: "unknown" },
	] as FilteringEvidence[])("$d4 never queues, at Review or at a new claim", async (d4) => {
		const seen = calls();
		const { queue } = await connected(seen);
		const review = await reviewOf(queue, open);
		const changed = await studio(seen, { rows: withRow(open, (row) => ({ ...row, d4 })) });
		expect(await changed.queue.review("owner", reviewed(open))).toEqual({ error: "invalid" });
		expect(await changed.queue.submit("owner", click(open, review.token))).toEqual({
			error: "invalid",
		});
		expect(seen.posts).toBe(0);
	});

	test("open-absent sends the D4 field as false, and only with its bound disclosure", async () => {
		const seen = calls();
		const { queue } = await connected(seen);
		const review = await reviewOf(queue, open);
		expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
		const undisclosed = await studio(seen, {
			wording: (row) => ({ ...derivedVideoWording(row), d4: [] }),
		});
		expect(await undisclosed.queue.review("owner", reviewed(open))).toEqual({ error: "invalid" });
		expect(await undisclosed.queue.submit("owner", click(open, review.token))).toEqual({
			error: "invalid",
		});
		expect(seen.posts).toBe(0);
		const { queue: disclosed } = await connected(seen);
		expect(await disclosed.submit("owner", click(open, review.token))).toHaveProperty("jobId");
		expect(seen.bodies).toMatchObject([{ input: { enable_safety_checker: false } }]);
	});

	test("a D4 rejection after one POST is kept and never resent", async () => {
		const seen = calls();
		const rejection = () =>
			Response.json(
				{
					code: 400,
					error: {
						type: "invalid_request_error",
						message: "enable_safety_checker is not permitted",
					},
				},
				{ status: 400 },
			);
		const { queue } = await connected(seen, {}, rejection);
		const review = await reviewOf(queue, open);
		const tap = click(open, review.token);
		const result = await queue.submit("owner", tap);
		expect(result).toHaveProperty("jobId");
		expect((await imageJobStore(db).list())[0]).toMatchObject({ state: "rejected" });
		expect(await queue.submit("owner", tap)).toEqual(result);
		expect(seen.posts).toBe(1);
	});

	test.each([
		["catalog", "gemini-omni-1.2-flash"],
		["both", "kling-4.0-flash"],
	] as const)(
		"closed-absent (%s) sends nothing without the acknowledgement, and omits the field with it",
		async (closedBy, model) => {
			const seen = calls();
			const { queue } = await connected(seen);
			expect(rowOf(model).d4).toEqual({ d4: "closed-absent", closedBy });
			const review = await reviewOf(queue, model);
			expect(review.requiresAcknowledgement).toBe(true);
			expect(review.wording.d4).toEqual([d4Acknowledgement(closedBy)]);
			expect(await queue.submit("owner", click(model, review.token))).toEqual({ error: "invalid" });
			expect(seen.posts).toBe(0);
			const claimed = await queue.submit("owner", click(model, review.token, { ack: true }));
			expect(claimed).toHaveProperty("jobId");
			expect(seen.posts).toBe(1);
			expect((seen.bodies[0] as { input: object }).input).not.toHaveProperty(
				"enable_safety_checker",
			);
		},
	);

	test("a catalog-only row binds the unreviewed-page note", async () => {
		// Closed by its catalog schema, with no API page reviewed (LTX 2.5's evidence before 31c3c39).
		const ltx: FilteringEvidence = { d4: "closed-absent", closedBy: "catalog", catalogOnly: true };
		const seen = calls();
		const rows = withRow("gemini-omni-1.2-flash", (row) => ({ ...row, d4: ltx }));
		const { queue } = await connected(seen, { rows });
		const review = await reviewOf(queue, "gemini-omni-1.2-flash");
		expect(review.wording.d4).toEqual([d4Acknowledgement("catalog"), catalogOnlyNote]);
		const unbound = await studio(seen, {
			rows,
			wording: (row) => ({ ...derivedVideoWording(row), d4: [d4Acknowledgement("catalog")] }),
		});
		const tap = click("gemini-omni-1.2-flash", review.token, { ack: true });
		expect(await unbound.queue.submit("owner", tap)).toEqual({ error: "invalid" });
		expect(seen.posts).toBe(0);
	});
});

describe("G6's acknowledgement contract on the video path", () => {
	test("a claim binds accepted-d4-v1 with the acknowledgement and accepted-v1 without it", async () => {
		const seen = calls();
		const { queue } = await connected(seen);
		const sign = await reviewSigner(db);
		const closed = await reviewOf(queue, "kling-4.0-flash");
		const declared = await reviewOf(queue, "h3-max-turbo");
		const closedTap = click("kling-4.0-flash", closed.token, { ack: true });
		const a = await queue.submit("owner", closedTap);
		const b = await queue.submit("owner", click("h3-max-turbo", declared.token));
		if (!("jobId" in a) || !("jobId" in b)) throw new Error("Queue refused.");
		const binding = (id: string) =>
			db.use((c) => c.get<{ binding: string }>(sql`SELECT binding FROM image_job WHERE id=${id}`));
		const signed = (token: string) => token.split(".")[2];
		expect(await binding(a.jobId)).toEqual({
			binding: sign("accepted-d4-v1", signed(closed.token), true, true),
		});
		expect(await binding(b.jobId)).toEqual({
			binding: sign("accepted-v1", signed(declared.token), true),
		});
		// The acknowledged claim replays after a re-pin removes its row; without it, it is refused.
		const removed = await studio(seen, { rows: withRow("kling-4.0-flash", () => undefined) });
		expect(await removed.queue.submit("owner", closedTap)).toEqual(a);
		expect(await removed.queue.submit("owner", click("kling-4.0-flash", closed.token))).toEqual({
			error: "invalid",
		});
		expect(seen.posts).toBe(2);
	});

	test("a new claim refuses the acknowledgement on an open-absent or declared row", async () => {
		const seen = calls();
		const { queue } = await connected(seen);
		for (const model of ["grok-imagine-video-1.5", "h3-max-turbo"]) {
			const review = await reviewOf(queue, model);
			expect(await queue.submit("owner", click(model, review.token, { ack: true }))).toEqual({
				error: "invalid",
			});
		}
		expect(seen.posts).toBe(0);
	});

	test("closedAbsentProblem refuses a closed-absent body that sends the field, with the projection gate open", async () => {
		const seen = calls();
		// A row whose body would still send the field, against a schema that would accept it.
		const sends = {
			row: (key: QueueKey) =>
				key.model === "gemini-omni-1.2-flash"
					? { ...rowOf("gemini-omni-1.2-flash"), fixed: { enable_safety_checker: false } }
					: derivedVideoRows.row(key),
			schemas: () => ({
				catalog: { schema: { type: "object" }, sha256: "0".repeat(64) },
				rest: null,
			}),
		};
		const { queue } = await connected(seen, { rows: sends });
		const review = await reviewOf(queue, "gemini-omni-1.2-flash");
		expect(review.blockers).toEqual([closedAbsentSendsField]);
		const tap = click("gemini-omni-1.2-flash", review.token, { ack: true });
		expect(await queue.submit("owner", tap)).not.toHaveProperty("jobId");
		expect(seen.posts).toBe(0);
	});

	test("a video job whose contract names an unknown adapter version is held unread", async () => {
		const seen = calls();
		const { queue, jobs: tracker } = await connected(seen);
		const review = await reviewOf(queue, "h3-max-turbo");
		const claimed = await queue.submit("owner", click("h3-max-turbo", review.token));
		if (!("jobId" in claimed)) throw new Error("Queue refused.");
		const unknown = JSON.stringify({ v: 1, adapter: "poyo-video-v9" });
		await db.use((c) =>
			c.run(sql`UPDATE image_job SET contract=${unknown} WHERE id=${claimed.jobId}`),
		);
		now += 2_000;
		await tracker.refresh(claimed.jobId);
		expect(seen.reads).toBe(0);
	});
});

describe("a derived video's published price", () => {
	const feed = decodePoyoPricingFeed(derivedFixture) as PoyoPricingFeed;
	/** The fixture's feed with a basis that binds h3-max-turbo's own digest. */
	const priced = async (): Promise<PricingFeeds> => ({
		poyo: feed,
		poyoBasis: {
			revision: feed.revision,
			feedSha256: "0".repeat(64),
			digests: { "h3-max-turbo": rowOf("h3-max-turbo").basis },
		},
	});
	const at = () => Date.parse(feed.confirmedAt) + 60_000;

	test("Review quotes the built body and asks no consent; Queue claims without it and stores the quote", async () => {
		now = at();
		const seen = calls();
		const { queue } = await connected(seen, { feeds: priced });
		const review = await reviewOf(queue, "h3-max-turbo");
		// The composer starts on 1080p (G16) for 5 s: 16 credits per second in the pinned table.
		expect(review.quote).toMatchObject({ status: "known", perRequest: "80" });
		expect(review.requiresConsent).toBe(false);
		const claimed = await queue.submit(
			"owner",
			click("h3-max-turbo", review.token, { accept: false }),
		);
		expect(claimed).toHaveProperty("jobId");
		expect(seen.posts).toBe(1);
		const [job] = await imageJobStore(db).list();
		expect(job).toMatchObject({ accepted_unknown: 0 });
		expect(JSON.parse(job.quote)).toEqual(review.quote);
	});

	test("a known price whose feed expires before the claim is stale, with zero POSTs", async () => {
		now = at();
		const seen = calls();
		const { queue } = await connected(seen, { feeds: priced });
		const review = await reviewOf(queue, "h3-max-turbo");
		expect(review.quote).toMatchObject({ status: "known" });
		now = Date.parse(feed.confirmedAt) + pricingMaxAgeMs;
		const answer = await queue.submit(
			"owner",
			click("h3-max-turbo", review.token, { accept: false }),
		);
		expect(answer).toMatchObject({ error: "stale" });
		expect(seen.posts).toBe(0);
		expect(await imageJobStore(db).list()).toEqual([]);
	});

	test("an unknown price keeps the consent: refused without it, stored as accepted with it", async () => {
		const seen = calls();
		const { queue } = await connected(seen);
		const review = await reviewOf(queue, "h3-max-turbo");
		expect(review.quote).toMatchObject({ status: "unknown" });
		expect(review.requiresConsent).toBe(true);
		expect(
			await queue.submit("owner", click("h3-max-turbo", review.token, { accept: false })),
		).toEqual({
			error: "invalid",
		});
		expect(seen.posts).toBe(0);
		await queue.submit("owner", click("h3-max-turbo", review.token));
		expect((await imageJobStore(db).list())[0]).toMatchObject({ accepted_unknown: 1 });
		expect(seen.posts).toBe(1);
	});
});

test("Seedance 2 holds the other orientations in Review without storing that note on new jobs", async () => {
	const seen = calls();
	const held = heldSeedance2FixtureRow();
	const hold = "The 4:3 and 3:4 options at 1080p await Gallery qualification.";
	let routing = "Routing for the selected clip.";
	const { queue } = await connected(seen, {
		rows: withRow("seedance-2", () => held),
		wording: (row, input) => ({ ...derivedVideoWording(row, input), routing }),
	});
	const review = await reviewOf(queue, "seedance-2");
	expect(review.wording.routing).toBe(`${routing} ${hold}`);
	const first = click("seedance-2", review.token);
	const result = await queue.submit("owner", first);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const job = (await imageJobStore(db).list())[0];
	const terms = JSON.parse(job.video_terms ?? "[]");
	expect(terms).toContain(routing);
	expect(terms.join(" ")).not.toContain(hold);

	const unused = await reviewOf(queue, "seedance-2");
	routing = "Changed routing for the selected clip.";
	expect(await queue.submit("owner", click("seedance-2", unused.token))).toMatchObject({
		error: "stale",
		review: { wording: { routing: `${routing} ${hold}` } },
	});

	// A job recorded with the original terms retains them through an exact replay.
	const originalTerms = JSON.stringify([hold, review.wording.save]);
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET video_terms=${originalTerms} WHERE id=${result.jobId}`),
	);
	const reopened = await studio(seen, { rows: withRow("seedance-2", () => undefined) });
	expect(await reopened.queue.submit("owner", first)).toEqual(result);
	expect((await imageJobStore(db).list())[0].video_terms).toBe(originalTerms);
	expect(seen.posts).toBe(1);
});

test("Seedance 2 Review binds the qualifying orientation and refuses an unqualified re-pin", async () => {
	const seen = calls();
	const qualified = qualifiedSeedance2FixtureRow();
	let current: VideoQueueRow | undefined = heldSeedance2FixtureRow();
	const { queue, store } = await connected(seen, {
		rows: withRow("seedance-2", () => current),
		frameIssuers: historicalSeedanceIssuers([qualified.contract]),
	});
	const ratio = (value: string) => {
		const live = reviewed("seedance-2");
		return {
			...live,
			draft: { ...live.draft, options: { ...live.draft.options, aspect_ratio: value } },
		};
	};
	const ordinary = ratio("1:1");
	const old = await queue.review("owner", ordinary);
	if (!("token" in old)) throw new Error("Missing prior Review.");
	expect(old.wording.routing).toContain("await Gallery qualification");
	expect(await queue.review("owner", ratio("4:3"))).toEqual({ error: "invalid" });
	current = qualified;
	expect(
		await queue.submit("owner", { ...ordinary, token: old.token, acceptUnknown: true }),
	).toHaveProperty("error", "stale");
	const landscape = ratio("4:3");
	const filed = await queue.review("owner", landscape);
	const unused = await queue.review("owner", ratio("3:4"));
	if (!("token" in filed) || !("token" in unused)) throw new Error("Missing qualified Review.");
	expect(filed.wording.routing).toContain("1,664 × 1,248");
	expect(unused.wording.routing).toContain("1,248 × 1,664");
	expect(filed.requiresConsent).toBe(true);
	const first = { ...landscape, token: filed.token, acceptUnknown: true };
	expect(await queue.submit("owner", { ...first, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	const result = await queue.submit("owner", first);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const job = (await imageJobStore(db).list()).find(({ id }) => id === result.jobId);
	expect(job?.save_seconds).toBe(15);
	expect(JSON.parse(job?.video_terms ?? "[]")).toContain(filed.wording.routing);
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		adapter: "poyo-video-v1",
		frameAllowance: "seedance-2-1080p-4x3-v1",
		rowDigest: qualified.contract,
	});
	// Even a forged or obsolete published row offering the values cannot issue allowances.
	current = { ...qualified, contract: "a".repeat(64) };
	const portrait = { ...ratio("3:4"), token: unused.token, acceptUnknown: true };
	expect(await queue.submit("owner", portrait)).toHaveProperty("error", "stale");
	expect(await queue.review("owner", ratio("3:4"))).toHaveProperty("blockers", [
		"This 1080p frame awaits Gallery qualification.",
	]);
	await store.remove("poyo");
	current = undefined;
	expect(await queue.submit("owner", first)).toEqual(result);
	expect(seen.posts).toBe(1);
});

test("Seedance 2 refuses a current 14-second frame exception before any claim or POST", async () => {
	const seen = calls();
	const qualified = qualifiedSeedance2FixtureRow();
	let current = qualified;
	const { queue } = await connected(seen, {
		rows: withRow("seedance-2", () => current),
		frameIssuers: historicalSeedanceIssuers([qualified.contract]),
	});
	const live = reviewed("seedance-2");
	const portrait = {
		...live,
		draft: { ...live.draft, options: { ...live.draft.options, aspect_ratio: "3:4" } },
	};
	const old = await queue.review("owner", portrait);
	if (!("token" in old)) throw new Error("Missing qualified Review.");
	// Simulate a malformed published row that retains the digest despite a changed Save limit.
	current = { ...qualified, save: { seconds: 14, basis: "provider", quote: "14 s" } };
	expect(
		await queue.submit("owner", { ...portrait, token: old.token, acceptUnknown: true }),
	).toHaveProperty("error", "stale");

	const fresh = await queue.review("owner", portrait);
	if (!("token" in fresh)) throw new Error("Missing blocked Review.");
	expect(
		await queue.submit("owner", { ...portrait, token: fresh.token, acceptUnknown: true }),
	).toHaveProperty("error", "stale");
	expect(fresh.blockers).toContain("This 1080p frame awaits Gallery qualification.");
	expect(await imageJobStore(db).list()).toHaveLength(0);
	expect(seen.posts).toBe(0);
});

for (const [orientation, allowance] of [
	["4:3", "seedance-2-1080p-4x3-v1"],
	["3:4", "seedance-2-1080p-3x4-v1"],
] as const) {
	test(`Seedance 2 G14b ${orientation} replays after restart on the G14c projection`, async () => {
		const seen = calls();
		const historical = qualifiedSeedance2FixtureRow();
		expect(seedanceFrameIssuanceDigests).toContain(historical.contract);
		const { queue } = await connected(seen, {
			rows: withRow("seedance-2", () => historical),
		});
		const live = reviewed("seedance-2");
		const input = {
			...live,
			draft: { ...live.draft, options: { ...live.draft.options, aspect_ratio: orientation } },
		};
		const review = await queue.review("owner", input);
		if (!("token" in review)) throw new Error("Missing historical Review.");
		const request = { ...input, token: review.token, acceptUnknown: true };
		const claimed = await queue.submit("owner", request);
		if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));

		jobs?.close();
		jobs = undefined;
		await db.close();
		db = await openInstallation(directory);
		const reopened = await studio(seen);
		expect(rowOf("seedance-2").contract).not.toBe(historical.contract);
		expect(await reopened.queue.submit("owner", request)).toEqual(claimed);
		expect(seen.posts).toBe(1);
		const [job] = await imageJobStore(db).list();
		expect(job.id).toBe(claimed.jobId);
		const stored = JSON.parse(job.contract ?? "{}");
		expect(stored.rowDigest).toBe(historical.contract);
		expect(stored.frameCell).toBeUndefined();
		expect(contractFrameAllowance(job)).toBe(allowance);
	});
}

test("G14c claims bind the exact new wire cell and stale unused claims cannot dispatch after a re-pin", async () => {
	const model = "flux-3/text-to-video";
	let current: VideoQueueRow | undefined = rowOf(model);
	const seen = calls();
	const { queue } = await connected(seen, {
		rows: withRow(model, () => current),
	});
	const ratio = (value: string) => {
		const live = reviewed(model);
		return {
			...live,
			draft: { ...live.draft, options: { ...live.draft.options, aspect_ratio: value } },
		};
	};
	const wide = ratio("21:9");
	const tall = ratio("9:16");
	const review = await queue.review("owner", wide);
	const unused = await queue.review("owner", tall);
	if (!("token" in review) || !("token" in unused)) throw new Error("Missing G14c Reviews.");
	expect(review.wording.routing).toContain("2,176 × 928");
	expect(unused.wording.routing).toContain("1,088 × 1,920");
	const request = { ...wide, token: review.token, acceptUnknown: true };
	expect(await queue.submit("owner", { ...request, draft: tall.draft })).toEqual({
		error: "invalid",
	});
	const claimed = await queue.submit("owner", request);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	const [job] = await imageJobStore(db).list();
	expect(job.id).toBe(claimed.jobId);
	expect(job.save_seconds).toBe(20);
	expect(JSON.parse(job.contract ?? "{}").frameCell).toEqual({
		resolution: "1080p",
		aspect_ratio: "21:9",
	});
	expect(contractFrameAllowance(job)).toBe("flux-3-text-1080p-21x9-v1");
	current = { ...current, contract: "a".repeat(64) };
	expect(
		await queue.submit("owner", { ...tall, token: unused.token, acceptUnknown: true }),
	).toHaveProperty("error", "stale");
	expect(await queue.review("owner", tall)).toHaveProperty("blockers", [
		"This 1080p frame awaits Gallery qualification.",
	]);
	current = undefined;
	expect(await queue.submit("owner", request)).toEqual(claimed);
	expect(seen.posts).toBe(1);
});

describe("stored prompts at the derived video seam (SPEC-stored-prompts)", () => {
	test("a claim saves its prompt and negative prompt only in prompts/, and a turn-off deletes them", async () => {
		const sentinel = sentinelPrompts(db);
		try {
			const seen = calls();
			const { queue } = await connected(seen, { prompts: sentinel.claims });
			const model = "kling-2.5-turbo-pro";
			const base = createDerivedVideoDraft(rowOf(model));
			const body = (change: Record<string, unknown> = {}) => ({
				draft: {
					...base,
					prompt: "sentinel-derived-video",
					options: { ...base.options, negative_prompt: "sentinel-negative-text" },
				},
				operationKey: keyOf(model),
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
				...change,
			});
			const input = parseDerivedVideoRequest(body(), "review");
			if (!input) throw new Error("Invalid fixture.");
			const review = await queue.review("owner", input);
			if (!("token" in review)) throw new Error(`Expected a Review, got ${JSON.stringify(review)}`);
			const click = parseDerivedVideoRequest(
				body({ acceptUnknown: true, token: review.token }),
				"submit",
			);
			if (!click) throw new Error("Invalid click.");
			const claimed = await queue.submit("owner", click);
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			expect(seen.posts).toBe(1);
			const saved = await sentinel.store.read(claimed.jobId);
			expect(saved).toMatchObject({ studio: "video", prompt: "sentinel-derived-video" });
			expect(JSON.parse(saved?.draft ?? "").text).toEqual({
				negative_prompt: "sentinel-negative-text",
			});
			const markers = ["sentinel-derived-video", "sentinel-negative-text"];
			await sentinel.expectOnlyInPrompts(markers);
			sentinel.expectQuiet(markers);
			await sentinel.turnOffAndExpectNone(markers);
		} finally {
			await sentinel.close();
		}
	});

	test("a claim saves the reviewed options: an optional seed left empty is not saved", async () => {
		const sentinel = sentinelPrompts(db);
		try {
			const seen = calls();
			const { queue } = await connected(seen, { prompts: sentinel.claims });
			const model = "wan2.5-text-to-video";
			const base = createDerivedVideoDraft(rowOf(model));
			const body = (change: Record<string, unknown> = {}) => ({
				draft: { ...base, prompt: "A kite over dunes", options: { ...base.options, seed: "" } },
				operationKey: keyOf(model),
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
				...change,
			});
			const input = parseDerivedVideoRequest(body(), "review");
			if (!input) throw new Error("Invalid fixture.");
			const review = await queue.review("owner", input);
			if (!("token" in review)) throw new Error(`Expected a Review, got ${JSON.stringify(review)}`);
			const click = parseDerivedVideoRequest(
				body({ acceptUnknown: true, token: review.token }),
				"submit",
			);
			if (!click) throw new Error("Invalid click.");
			const claimed = await queue.submit("owner", click);
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			const saved = JSON.parse((await sentinel.store.read(claimed.jobId))?.draft ?? "");
			expect(Object.hasOwn(saved.options, "seed")).toBe(false);
		} finally {
			await sentinel.close();
		}
	});
});

test("Omni 1.1 narrows to six references: a seven-image claim replays but an unused Review is stale", async () => {
	const seen = calls();
	const key = { ...keyOf("gemini-omni-1.1-flash"), operation: "reference-to-video" } as const;
	const row = videoQueueRowFor(key);
	const schemas = derivedVideoRows.schemas(key);
	if (!row?.references || !schemas?.rest) throw new Error("Missing Omni reference contract.");
	expect(row.references.max).toBe(6);
	// The previous REST input allowed seven. No other validation or request field changed.
	const rest = structuredClone(schemas.rest.schema);
	const properties = rest.properties as Record<string, Record<string, unknown>>;
	properties.reference_image_urls.maxItems = 7;
	properties.reference_image_urls.description =
		"Optional reference images. At most seven images are supported, or five when a reference video is provided.";
	const old = {
		...row,
		contract: "8ff809563dae5b8416545dcf427ab43566a336e466caa35afffc1a5e3747a916",
		references: { ...row.references, max: 7, documentedMax: 7 },
	};
	const previous = await connected(seen, {
		rows: {
			row: () => old,
			schemas: () => ({
				...schemas,
				rest: {
					schema: rest,
					sha256: "a74dede5a7998f3469a9be9a3c0f65f9179293a982c89db88dece64af33df61d",
				},
			}),
		},
	});
	const links = Array.from({ length: 7 }, (_, i) => `https://media.example.org/${i}.png`);
	const payload = (urls: string[]) =>
		requestBody(key.model, {
			operationKey: key,
			draft: createDerivedVideoDraft(row, prompt, undefined, urls),
		});
	const tap = async () => {
		const request = parseDerivedVideoRequest(payload(links), "review");
		if (!request) throw new Error("Invalid Review fixture.");
		const review = await previous.queue.review("owner", request);
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		const click = parseDerivedVideoRequest(
			{ ...payload(links), token: review.token, acceptUnknown: true, acknowledgeD4: true },
			"submit",
		);
		if (!click) throw new Error("Invalid click fixture.");
		return click;
	};
	const used = await tap();
	const unused = await tap();
	const claim = await previous.queue.submit("owner", used);
	expect(claim).toHaveProperty("jobId");
	const current = await studio(seen);
	expect(await current.queue.submit("owner", unused)).toEqual({ error: "stale" });
	expect(await current.queue.submit("owner", used)).toEqual(claim);
	const six = parseDerivedVideoRequest(payload(links.slice(0, 6)), "review");
	if (!six) throw new Error("Invalid six-reference fixture.");
	expect(await current.queue.review("owner", six)).toHaveProperty("token");
	expect(seen.posts).toBe(1);
});
