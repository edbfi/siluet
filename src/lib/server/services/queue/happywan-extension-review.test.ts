import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import toapis from "../../../../../pricing/v1/toapis.json";
import { poyoExtensionEvidence } from "../../../../../scripts/media-catalog/providers/poyo/happywan-extension";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { poyoFeedExpiryMs } from "../../../shared/pricing/poyo-feed";
import { type AccessInputs, inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageStagingLimit } from "../../db/gallery-staging";
import { toapisExtensionEvidence } from "../../providers/toapis/video/happywan-extension-evidence";
import { happyWanPreviewTrial } from "../video-media/limits";
import { capture } from "./contracts/original-delivery";
import { happyWanExtension } from "./happywan-extension";
import { happyWanExtensionHandoff, happyWanExtensionReview } from "./happywan-extension-review";

const sign = (...parts: unknown[]) =>
	createHmac("sha256", "offline test").update(JSON.stringify(parts)).digest("hex");
const now = Date.parse(poyo.confirmedAt) + 60_000;
const url = "https://media.example.org/clip.mov?sig=private%2Bb%3D&part=2#one";
const frame = { role: "reference_video", url };
const draft = {
	frames: [frame],
	prompt: "A lantern swings.",
	direction: "before",
	duration: 5,
	resolution: "1080p",
	audio: true,
};
const feeds = { ...decodePricingFeeds({ poyo, toapis }), poyoBasis };
const record = { revision: 2, state: "eligible", checked_at: now - 5 } as const;
const snapshot = {
	origin: "https://api.toapis.com",
	scope: "video",
	outcome: "succeeded",
	revision: 2,
	checkedAt: now - 10,
	models: ["happywan", "happywan-prime"],
} as const;
const access = { revision: 2, snapshot };

for (const model of ["happywan", "happywan-prime"] as const) {
	for (const evidence of [poyoExtensionEvidence(model), toapisExtensionEvidence(model)]) {
		if (!evidence) throw Error("Missing evidence");
		const { key } = evidence;
		const api = key.provider === "toapis";
		const choice = api ? { ...draft, watermark: false } : draft;
		const context = { now, feeds, evidence, access: api ? access : record };
		test(`${key.provider} ${model} Review keeps the source private and never borrows a generation rate`, () => {
			const review = happyWanExtensionReview(sign, key, choice, context);
			if (!review) throw Error("Missing extension Review");
			expect(review.quote).toEqual({
				status: "unknown",
				reason: "rate-unavailable",
				maxAttempts: 1,
			});
			expect(review.hostname).toBe("media.example.org");
			expect(review.instruction).toContain("before its first frame.");
			expect(review.selection).toContain("1080p");
			expect(review.selection).toContain("Adaptive");
			expect(review.consent).toStrictEqual(
				api
					? {
							acceptUnknown: false,
							acceptTerms: false,
							acceptance: expect.stringContaining("unknown total charge"),
							terms: expect.stringContaining("Save limits and the risk of a charge"),
						}
					: {
							acceptUnknown: false,
							acknowledgeD4: false,
							acceptance: expect.stringContaining("unknown price and Gallery Save limitations"),
							d4: expect.stringContaining("catalog and API schemas"),
						},
			);
			const text = JSON.stringify(review);
			for (const privateText of ["/clip.mov", "sig=private", "#one", draft.prompt])
				expect(text).not.toContain(privateText);
			expect(text).toContain("90 seconds");
			expect(text).toContain("45 seconds");
			expect(text).toContain("200 MB");
			expect(text).toContain("checks URL syntax only");
			expect(text).toContain("PCM");
			expect(text).toContain("64 MiB");
			expect(text).toContain("512 MiB");
			expect(text).toContain("2,206");
			expect(text).toContain("Audio on");
			if (model === "happywan-prime") {
				expect(text).toContain("Standard");
				expect(text).toContain(
					api ? "2026-12-13" : "Catalog schema published 2026-12-18 (0460d4a)",
				);
				if (!api) expect(text).toContain("OpenAPI read 2026-12-18");
				expect(text).toContain("not been individually qualified or tested");
			}
			if (api) {
				expect(text).toContain("multiple clips");
				expect(text).toContain("Watermark is off.");
				const marked = happyWanExtensionReview(sign, key, { ...choice, watermark: true }, context);
				expect(marked?.disclosures.join(" ")).toContain(
					"Watermark is on. ToAPIs does not document the watermark style.",
				);
				expect(marked?.terms).not.toBe(review.terms);
			}
			const missing = happyWanExtensionReview(sign, key, choice, { ...context, feeds: {} });
			expect(missing?.quote).toEqual(review.quote);
			expect(missing?.terms).not.toBe(review.terms);
			for (const edit of [
				{ direction: "after" },
				{ prompt: "A lantern fades." },
				{ frames: [{ ...frame, url: url.replace("private", "other") }] },
				{ duration: 45 },
				{ audio: false },
			]) {
				const changed = happyWanExtensionReview(sign, key, { ...choice, ...edit }, context);
				expect(changed).not.toBeNull();
				expect(changed?.terms).not.toBe(review.terms);
			}
			expect(happyWanExtensionReview(sign, key, choice, { ...context, evidence: null })).toBeNull();
			expect(
				happyWanExtensionReview(
					sign,
					{ ...key, model: model === "happywan" ? "happywan-prime" : "happywan" },
					choice,
					context,
				),
			).toBeNull();
		});
	}
}
test("Review checks the exact video listing and its deadline", () => {
	const evidence = toapisExtensionEvidence("happywan");
	if (!evidence) throw Error("Missing evidence");
	const review = (listing: Partial<NonNullable<AccessInputs["snapshot"]>> | null) =>
		happyWanExtensionReview(
			sign,
			evidence.key,
			{ ...draft, watermark: false },
			{
				now,
				feeds,
				evidence,
				access: { revision: 2, snapshot: listing === null ? null : { ...snapshot, ...listing } },
			},
		);
	expect(review(null)).toBeNull();
	for (const changed of [
		{ revision: 3 },
		{ scope: "image" },
		{ origin: "https://toapis.com" },
		{ models: ["happywan-prime"] },
		{ outcome: "unavailable" },
	] as const)
		expect(review(changed)).toBeNull();
	const initial = review({});
	const current = review({ checkedAt: now });
	if (!initial || !current) throw Error("Missing Review for a fresh listing");
	expect(current.terms).not.toBe(initial.terms);
	expect(review({ checkedAt: now - inventoryFreshMs })).toBeNull();
	expect(review({ checkedAt: now - inventoryFreshMs + 1 })).not.toBeNull();
});
test("Poyo requires balance verification and binds the price evidence deadline and key revision", () => {
	const evidence = poyoExtensionEvidence("happywan");
	if (!evidence || !feeds.poyo) throw Error("Missing evidence");
	const at = (time: number, rev = 2) =>
		happyWanExtensionReview(sign, evidence.key, draft, {
			now: time,
			feeds,
			evidence,
			access: { ...record, revision: rev },
		});
	const deadline = poyoFeedExpiryMs(feeds.poyo, now);
	expect(at(now, 0)).toBeNull();
	expect(
		happyWanExtensionReview(sign, evidence.key, draft, {
			now,
			feeds,
			evidence,
			access: { ...record, checked_at: null },
		}),
	).toBeNull();
	const refreshed = { ...feeds, poyo: { ...feeds.poyo, confirmedAt: new Date(now).toISOString() } };
	const updated = happyWanExtensionReview(sign, evidence.key, draft, {
		now,
		feeds: refreshed,
		evidence,
		access: record,
	});
	expect(updated?.quote.status).toBe("unknown");
	const initial = at(now);
	const rotated = at(now, 3);
	if (!initial || !rotated) throw Error("Missing Review for a verified key");
	expect(updated?.terms).not.toBe(initial.terms);
	expect(rotated.terms).not.toBe(initial.terms);
	expect(at(deadline - 1)?.terms).toBe(initial.terms);
	const expired = at(deadline);
	expect(expired?.quote.status).toBe("unknown");
	expect(expired?.terms).not.toBe(initial.terms);
});

test("a 2-second request binds the 45-second Save profile and delivery limits", () => {
	const evidence = poyoExtensionEvidence("happywan");
	if (!evidence) throw Error("Missing evidence");
	let payload = "";
	const review = happyWanExtensionReview(
		(...parts) => {
			const [kind, data] = parts;
			if (kind === "happywan-extension-terms-v1" && typeof data === "string") payload = data;
			return sign(...parts);
		},
		evidence.key,
		{ ...draft, duration: 2 },
		{ now, feeds, evidence, access: record },
	);
	expect(review?.terms).toBe(sign("happywan-extension-terms-v1", payload));
	const { evidence: signed, delivery } = JSON.parse(payload);
	expect(signed.save.seconds).toBe(45);
	expect(delivery.stagingBytes).toBe(imageStagingLimit);
	expect(delivery.capture).toEqual(capture);
	expect(delivery.preview.coded).toEqual(happyWanPreviewTrial.coded);
});

for (const readEvidence of [poyoExtensionEvidence, toapisExtensionEvidence]) {
	for (const model of ["happywan", "happywan-prime"]) {
		const evidence = readEvidence(model);
		if (!evidence) throw Error("Missing evidence");
		const { key } = evidence;
		const api = key.provider === "toapis";
		const choice = { ...draft, audio: false, ...(api && { watermark: false }) };
		const current = { now, feeds, evidence, access: api ? access : record, captureLimits: capture };
		const review = happyWanExtensionReview(sign, key, choice, current);
		const request = happyWanExtension(key, choice);
		if (!review || !request) throw Error("Missing extension fixture");
		const { body } = request;
		const consent = api
			? { acceptUnknown: true, acceptTerms: true }
			: { acceptUnknown: true, acknowledgeD4: true };
		const candidate = { terms: review.terms, consent, body };
		const handoff = (value: unknown) => happyWanExtensionHandoff(sign, key, choice, current, value);

		test(`${key.provider} ${model} handoff reconstructs the exact reviewed body with audio off`, () => {
			const fresh = handoff(candidate);
			if (!fresh) throw Error("Missing extension body");
			// Compare without printing signed links on failure.
			expect(isDeepStrictEqual(fresh, body)).toBe(true);
			expect(fresh === body).toBe(false);
			if ("input" in fresh) {
				expect(fresh.input.reference_video_urls[0] === url).toBe(true);
				expect(fresh.input.generate_audio).toBe(false);
			} else {
				expect(fresh.video_with_roles[0].url === url).toBe(true);
				expect(fresh.audio).toBe(false);
				expect(fresh.watermark).toBe(false);
			}
		});

		if (model !== "happywan") continue;
		test(`${key.provider} handoff requires exactly the two applicable consents`, () => {
			const second = api ? "acceptTerms" : "acknowledgeD4";
			const other = api ? "acknowledgeD4" : "acceptTerms";
			for (const consent of [
				undefined,
				{ acceptUnknown: true },
				{ [second]: true },
				{ acceptUnknown: false, [second]: true },
				{ acceptUnknown: true, [second]: "true" },
				{ acceptUnknown: true, [other]: true },
				{ acceptUnknown: true, [second]: true, [other]: true },
			])
				expect(handoff({ ...candidate, consent }) === null).toBe(true);
		});

		test(`${key.provider} handoff refuses aliases and changed wire even with valid terms`, () => {
			expect(handoff({ ...candidate, trace_id: "extra" }) === null).toBe(true);
			expect(handoff({ ...candidate, body: { ...body, trace_id: "extra" } }) === null).toBe(true);
			for (const patch of [
				{ duration: 6 },
				{ return_last_frame: true },
				{ metadata: {} },
				{ callback_url: undefined },
				...(api
					? [{ aspect_ratio: "adaptive" }, { client_business_id: "id" }, { disable_nsfw: true }]
					: [{ ratio: "adaptive" }, { enable_safety_checker: false }]),
			]) {
				const changed =
					"input" in body ? { ...body, input: { ...body.input, ...patch } } : { ...body, ...patch };
				expect(handoff({ ...candidate, body: changed }) === null).toBe(true);
			}
		});

		test(`${key.provider} handoff rechecks the signed terms and current server limits`, () => {
			for (const terms of [undefined, 1, "", "wrong", "é".repeat(64), "0".repeat(64)]) {
				expect(handoff({ ...candidate, terms }) === null).toBe(true);
			}
			const unsigned = happyWanExtensionHandoff(() => "", key, choice, current, {
				...candidate,
				terms: "",
			});
			expect(unsigned === null).toBe(true);
			const drifted = structuredClone(evidence);
			Object.assign(drifted.sources.status, { sha256: "0".repeat(64) });
			const rotated = api
				? { revision: 3, snapshot: { ...snapshot, revision: 3 } }
				: { ...record, revision: 3 };
			for (const change of [
				{ access: rotated },
				{ evidence: null },
				{ evidence: drifted },
				{ feeds: {} },
				{ captureLimits: { ...capture, stallMs: capture.stallMs + 1 } },
			]) {
				const result = happyWanExtensionHandoff(
					sign,
					key,
					choice,
					{ ...current, ...change },
					candidate,
				);
				expect(result === null).toBe(true);
			}
		});

		test(`${key.provider} handoff refuses old terms even when new choices and wire agree`, () => {
			const prime = readEvidence("happywan-prime");
			if (!prime) throw Error("Missing Prime evidence");
			for (const [live, changed] of [
				[evidence, { ...choice, frames: [{ ...frame, url: url.replace("private", "other") }] }],
				[evidence, { ...choice, direction: "after" }],
				[prime, choice],
			] as const) {
				const request = happyWanExtension(live.key, changed);
				if (!request) throw Error("Invalid changed fixture");
				const changedBody = { ...candidate, body: request.body };
				expect(handoff(changedBody) === null).toBe(true);
				const result = happyWanExtensionHandoff(
					sign,
					live.key,
					changed,
					{ ...current, evidence: live },
					changedBody,
				);
				expect(result === null).toBe(true);
			}
		});
	}
}
