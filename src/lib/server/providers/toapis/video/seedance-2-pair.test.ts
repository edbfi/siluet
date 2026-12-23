import { expect, mock, test } from "bun:test";
import { matchesBillingOnly, observedResultLinks } from "../../result-links";
import { readOfflineHappyWanPair, readOfflineSeedancePair } from "../video";
import { observedHappyWanPair, pairCompletion, pairDestinations } from "./happywan-pair";
import { observedSeedancePair } from "./pair-result";

const taskId = "task_pair";
const business = "siluet-019ab1da-89a8-706b-b7cf-a8e236ca8723";
const fast = "seedance-2-fast";
const mini = "seedance-2-mini";
const item = {
	url: "https://cdn.example.net/primary?sig=1",
	fallback_url: "https://cdn.example.net/alternate",
	last_frame_url: "https://cdn.example.net/primary?sig=2",
	fallback_last_frame_url: "https://cdn.example.net/frame-backup",
};
const envelope = {
	id: taskId,
	object: "generation.task",
	model: fast,
	client_business_id: business,
	status: "completed",
	billing: { status: "settled", credits: "5.5" },
	usage: { total_tokens: 123 },
	expires_at: 1800000000,
	result: { type: "video", data: [item] },
};

test.each([fast, mini])(
	"%s pair lookup and status bind both files to the same task and business ID",
	async (model) => {
		const expected = { model, business, taskId };
		const identity = { provider: "toapis", model, taskId } as const;
		for (const id of [null, taskId]) {
			const query = { ...expected, taskId: id };
			const respond = mock((_id: string) =>
				Response.json({
					...envelope,
					model,
					client_business_id: id === null ? business : undefined,
				}),
			);
			const reply = await readOfflineSeedancePair(query, respond);
			expect(respond.mock.calls).toEqual([[id ?? business]]);
			expect(reply).toMatchObject({
				kind: "observed",
				taskId,
				state: "completed",
				billing: { status: "settled", credits: "5.5", totalTokens: 123 },
				expiresAt: 1800000000000,
				resultUrl: null,
			});
			expect(
				observedResultLinks(reply, identity)?.map(
					(link) => link.state === "available" && [link.position, link.role, link.url],
				),
			).toEqual([
				[1, "primary", item.url],
				[1, "alternate", item.fallback_url],
				[2, "primary", item.last_frame_url],
				[2, "alternate", item.fallback_last_frame_url],
			]);
			const delivery = observedSeedancePair(reply, expected);
			expect(delivery?.pair).toEqual([
				{ state: "available", url: item.url },
				{ state: "available", url: item.last_frame_url },
			]);
			expect(delivery?.reserve?.(2, `${item.url}#same`)).toBeFalse();
			expect(delivery?.reserve?.(1, item.last_frame_url)).toBeFalse();
			expect(observedSeedancePair({ ...reply }, expected)).toBeUndefined();
			for (const change of [
				{ model: model === mini ? fast : mini },
				{ taskId: "other" },
				{ business: "other" },
			])
				expect(observedSeedancePair(reply, { ...expected, ...change })).toBeUndefined();
			expect(observedHappyWanPair(reply, taskId)).toBeNull();
			expect(pairCompletion(reply, taskId)).toBeFalse();
			expect(pairDestinations(reply, taskId)).toBeUndefined();
			expect(JSON.stringify(reply)).not.toContain("cdn.example.net");
		}
	},
);

const expected = { model: fast, business, taskId };
const identity = { provider: "toapis", model: fast, taskId } as const;
const lookup = { ...expected, taskId: null };

test("HappyWan keeps its original observation fields", async () => {
	const happy = await readOfflineHappyWanPair(taskId, () =>
		Response.json({ ...envelope, model: "happywan", progress: 50 }),
	);
	expect(happy).toMatchObject({ kind: "observed", state: "completed" });
	expect(happy).not.toHaveProperty("taskId");
	expect(happy).not.toHaveProperty("progress");
	expect(happy).not.toHaveProperty("billing.totalTokens");
	expect(observedSeedancePair(happy, expected)).toBeUndefined();
});

test("Seedance lookup requires the business ID on the task itself and a valid returned task ID", async () => {
	for (const change of [
		{ client_business_id: undefined, metadata: { client_business_id: business } },
		{ id: "bad/id" },
		{ model: mini },
		{ object: "video" },
	]) {
		const reply = await readOfflineSeedancePair(lookup, () =>
			Response.json({ ...envelope, ...change }),
		);
		expect(reply).toMatchObject({ kind: "paused", reason: "unknown-status" });
		expect(reply).not.toHaveProperty("taskId");
	}
	const different = await readOfflineSeedancePair(expected, () =>
		Response.json({ ...envelope, id: "different" }),
	);
	expect(different.kind).toBe("paused");
});

test.each([lookup, expected])(
	"Seedance rejects inconsistent and repeated fields even in discarded files (%j)",
	async (query) => {
		const serialized = JSON.stringify(envelope);
		for (const body of [
			{ ...envelope, client_business_id: "other" },
			{ ...envelope, error: {} },
			{ ...envelope, billing: { ...envelope.billing, client_business_id: "other" } },
			{ ...envelope, metadata: { record: { object: "generation.task", id: "other" } } },
			{ ...envelope, result: { type: "video", data: [item, { model_id: mini }] } },
			{ ...envelope, result: { type: "video", data: [item, { task_id: "other" }] } },
			{ ...envelope, result: { type: "video", data: [item, { client_business_id: "other" }] } },
			serialized.replace(
				'"client_business_id"',
				String.raw`"client_business_\u0069d":"other","client_business_id"`,
			),
			serialized.replace('"last_frame_url"', '"last_frame_url":null,"last_frame_url"'),
			serialized.replace("}]}", '},{"model":"other","model":"seedance-2-fast"}]}'),
		]) {
			const reply = await readOfflineSeedancePair(query, () =>
				typeof body === "string" ? new Response(body) : Response.json(body),
			);
			expect(reply).toEqual({ kind: "paused", reason: "unknown-status", retryAfter: null });
			expect(observedResultLinks(reply, identity)).toBeNull();
			expect(observedSeedancePair(reply, expected)).toBeUndefined();
		}
	},
);

test("a lookup with multiple clips keeps billing but cannot supply either file", async () => {
	const reply = await readOfflineSeedancePair(lookup, () =>
		Response.json({ ...envelope, result: { type: "video", data: [item, item] } }),
	);
	expect(reply).toMatchObject({
		kind: "observed",
		taskId,
		billing: { credits: "5.5" },
		unsupportedVideoResult: true,
	});
	expect(matchesBillingOnly(reply, identity)).toBeTrue();
	expect(observedSeedancePair(reply, expected)).toEqual({ pair: null });
	expect(observedResultLinks(reply, identity)).toEqual([]);
});

test("recovery reports unfinished and failed tasks without granting delivery", async () => {
	for (const [status, state, progress] of [
		["in_progress", "running", 52],
		["queued", "waiting", 101],
		["failed", "failed", -1],
	] as const) {
		const billing =
			state === "failed"
				? { status: "refunded", credits: "0", cost_usd: "0" }
				: { status: "pending" };
		const reply = await readOfflineSeedancePair(lookup, () =>
			Response.json({
				...envelope,
				status,
				progress,
				billing,
				usage: undefined,
				generation: { usage: { total_tokens: 999 } },
				...(state === "failed" && { error: { code: 400, message: "private details" } }),
			}),
		);
		expect(reply).toMatchObject({
			kind: "observed",
			taskId,
			state,
			progress: progress === 52 ? 52 : null,
			billing: { status: billing.status },
			failureReason: null,
		});
		expect(matchesBillingOnly(reply, identity)).toBe(state === "failed");
		expect(reply).not.toHaveProperty("billing.totalTokens");
		expect(JSON.stringify(reply)).not.toContain("private details");
		expect(observedSeedancePair(reply, expected)).toBeUndefined();
		expect(observedResultLinks(reply, identity)).toBeNull();
	}
});

test("invalid pair identity stops locally and only a successful read can supply a task", async () => {
	const respond = mock(() => Response.json(envelope));
	for (const change of [
		{ model: "seedance-2" },
		{ model: "happywan" },
		{ business: "" },
		{ taskId: "a/b" },
	])
		expect((await readOfflineSeedancePair({ ...lookup, ...change }, respond)).kind).toBe("paused");
	expect(respond).not.toHaveBeenCalled();
	const missing = await readOfflineSeedancePair(lookup, () => new Response(null, { status: 404 }));
	expect(missing).toEqual({ kind: "paused", reason: "missing-task", retryAfter: null });
});
