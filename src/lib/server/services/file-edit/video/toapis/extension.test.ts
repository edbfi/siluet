import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { slotPlaceholder } from "../../../../../shared/image-studio/file-edit";
import { extensionMp4Profile } from "../../../../../shared/media-staging/descriptor";
import { inventoryFreshMs } from "../../../../../shared/providers/inventory";
import type { ExtensionModel } from "../../../../../shared/video-studio/seedance-extension";
import { sendToapisFileVideo, toapisFileEdit } from "../../../../providers/toapis/file-edit";
import { extensionEvidence } from "../../../../providers/toapis/video/extension-evidence";
import type { ExtensionSource } from "../../../media-staging/extension-stage";
import { bodySnapshot } from "../../../prompts/snapshot";
import { acceptanceTerms, parseReviewToken, provisionalTokens } from "../../acceptance";
import { createDraftBatches } from "../../draft-batches";
import { matchesDraft } from "../../draft-handoff";
import { checkedDraft } from "../../draft-identity";
import { draftReview, fileDraft } from "../../draft-review";
import { parseLocalMp4 } from "../../local-mp4";
import { videoReviewTokens } from "../review-token";
import { extensionDispatch, extensionReviewTerms, parseExtensionRequest } from "./extension";

const editions = ["seedance-2-5", "seedance-2-5-flash"] as const;
const now = Date.UTC(2026, 11, 15);
const review = "f840ab00-b7df-49a7-af71-3bbaa82b1652";
const mac = (...parts: unknown[]) =>
	createHmac("sha256", "offline").update(JSON.stringify(parts)).digest("hex");
const receipt = "https://cdn.example.com/clip.mp4?signed=literal%2Fx#keep";

const batch = {
	composer: "44ecafc8-e404-4093-8ba0-089860591019",
	revision: 1,
	attachments: ["ea21cd10-6767-4076-ab18-9bccc847b7cf"],
	terms: {
		batch: "275a4019-9012-412b-ae1d-504ad9e3be64",
		revision: 1,
		requiresUploadConsent: true,
		slots: [{ position: 1, copy: 1, transfer: "first" as const }],
	},
};
const { signature } = draftReview(
	createDraftBatches(1, () => now),
	mac,
);
const { final, finalSignature } = provisionalTokens(mac, () => now);
const signedFor = (original: string, categories?: string) =>
	finalSignature(signature(batch, original), categories);

function fixture(model: ExtensionModel = editions[0], original = false) {
	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "video-extension",
	} as const;
	const stage = {
		draft: "b62530ca-ce78-4ad0-88cc-51fd8c7db7fe",
		generation: 3,
		handle: "b2356532-e4b7-40f1-bfaa-5f47734123a9",
		digest: "e".repeat(64),
		deadline: now + 1000,
		transform: original ? "original" : "none",
		mime: "video/mp4",
		size: 50000000,
	} as const;
	const slot = { kind: "file", stage };
	const draft = {
		prompt: "  continue over the valley  ",
		duration: 5,
		resolution: "720P",
		generate_audio: false,
		watermark: false,
		frames: [slot],
	};
	const value = {
		operationKey: key,
		draft,
		count: 1,
		retryLimit: 0,
		acceptTerms: false,
		acceptUnknown: false,
	};
	const source: ExtensionSource = {
		scope: { owner: "creator", session: "browser", draft: stage.draft },
		key,
		role: "reference_video",
		stage,
		cleaning: { enabled: !original, revision: 7 },
		total: 5,
		mp4: {
			duration: 4,
			width: 1280,
			height: 720,
			codec: "avc1",
			audio: "aac-lc",
			extension: {
				model,
				profile: extensionMp4Profile,
				counted: { numerator: "4", denominator: "1" },
				displayRatio: { numerator: "16", denominator: "9" },
			},
		},
	};
	const revision = 5;
	const snapshot = {
		origin: "https://api.toapis.com",
		scope: "video",
		checkedAt: now - 1,
		revision,
		outcome: "succeeded",
		models: [model],
	} as const;
	const context = { now, revision, feeds: {}, snapshot, evidence: extensionEvidence(model) };
	return { source, context, key, draft, slot, value, stage, snapshot };
}

test.each(editions)(
	"closed local %s draft preserves false switches, seed zero and the complete total",
	(model) => {
		const { draft, value } = fixture(model);
		const live = parseExtensionRequest({ ...value, draft: { ...draft, seed: 0 } }, "review");
		expect(live?.body).toEqual({
			model,
			prompt: "continue over the valley",
			duration: 5,
			seed: 0,
			resolution: "720p",
			aspect_ratio: "adaptive",
			video_operation: "extend",
			generate_audio: false,
			watermark: false,
			disable_nsfw: false,
			output_format: "mp4",
			return_last_frame: false,
			video_with_roles: [{ role: "reference_video", url: slotPlaceholder(1) }],
		});
		expect(parseLocalMp4(value, "review")).toBeNull();
	},
);

test.each(editions)("refuses non-local, unnumbered and out-of-profile requests on %s", (model) => {
	const { key, value, draft, slot, stage } = fixture(model);
	for (const patch of [
		{ count: 2 },
		{ retryLimit: 1 },
		{ acceptTerms: true },
		{ acceptUnknown: true },
		{ token: undefined },
		{ batch: {} },
		{ model },
		{ client_business_id: "mine" },
	])
		expect(parseExtensionRequest({ ...value, ...patch }, "review")).toBeNull();
	for (const patch of [
		{ provider: "poyo" },
		{ model: "seedance-2-mini" },
		{ model: "seedance-2-6" },
		{ model: "seedance-2-6-flash" },
		{ operation: "video-edit" },
		{ route: "POST /v1/videos" },
		{ extra: true },
	])
		expect(
			parseExtensionRequest({ ...value, operationKey: { ...key, ...patch } }, "review"),
		).toBeNull();
	for (const patch of [
		{ prompt: "  " },
		{ prompt: `${"🌉".repeat(1000)}x` },
		{ watermark: 0 },
		{ generate_audio: "true" },
		...[3, 31, -1, 5.5, "5", null, undefined].map((duration) => ({ duration })),
		...[-2, 2 ** 32, 0.5, null, "0", undefined].map((seed) => ({ seed })),
		...["1080p", "4K", " 720P", "auto"].map((resolution) => ({ resolution })),
		...[
			"url",
			"video_with_roles",
			"aspect_ratio",
			"model",
			"client_business_id",
			"trace_id",
			"callback_url",
			"tools",
			"disable_nsfw",
			"seed_value",
			"measured",
			"direction",
			"video_operation",
			"output_format",
			"return_last_frame",
			"real_avatar_group_id",
		].map((k) => ({ [k]: "override" })),
		...[
			[],
			[slot, slot],
			[{ kind: "url", url: receipt }],
			[{ ...slot, url: receipt }],
			[{ ...slot, role: "reference_video" }],
		].map((frames) => ({ frames })),
		...[
			{ generation: undefined },
			{ generation: 0 },
			{ mime: "audio/wav" },
			{ size: 50000001 },
			{ digest: "bad" },
			{ url: receipt },
		].map((delta) => ({ frames: [{ ...slot, stage: { ...stage, ...delta } }] })),
	])
		expect(parseExtensionRequest({ ...value, draft: { ...draft, ...patch } }, "review")).toBeNull();
});

function build(f: ReturnType<typeof fixture>, draft: object = f.draft, signedTerms?: string) {
	const live = parseExtensionRequest({ ...f.value, draft }, "review");
	if (!live) throw new Error("Missing draft");
	const terms = extensionReviewTerms(mac, live, f.source, f.context);
	if (!terms) throw new Error("Missing terms");
	const base = videoReviewTokens(mac).videoToken(
		review,
		signedTerms ?? terms.terms,
		f.source.scope,
		terms.reviewed,
	);
	const start = base.lastIndexOf(".") + 1;
	const intent = {
		key: live.key,
		contract: null,
		roles: [f.source.role],
		mp4Profile: extensionMp4Profile,
		snapshot: () => bodySnapshot("video", live.key, live.body),
	};
	const digests = acceptanceTerms(
		mac,
		{ ...f.source.scope, batch },
		terms.reviewed.slots,
		intent,
		f.context.revision,
		f.source.cleaning,
		terms,
		batch.terms,
	);
	const token = final(base.slice(0, start) + signature(batch, base.slice(start)), digests);
	const click = { ...f.value, draft, token, acceptUnknown: true, acceptTerms: true };
	const submit = parseExtensionRequest(click, "submit");
	if (!submit) throw new Error("Missing submission");
	return { terms, live, token, submit, click, intent };
}

test.each(editions)("exact totals, tier, seed and both cleaning modes on %s", (model) => {
	for (const [numerator, denominator, total, original, seed] of [
		[2, 1, 4, true, -1],
		[39999, 10000, 4, false, 0],
		[4, 1, 5, true, undefined],
		[15, 1, 16, false, 4294967295],
		[15, 1, 30, true, undefined],
	] as const) {
		const f = fixture(model, original);
		f.source = {
			...f.source,
			total,
			mp4: {
				...f.source.mp4,
				duration: numerator / denominator,
				extension: {
					...f.source.mp4.extension,
					counted: { numerator: String(numerator), denominator: String(denominator) },
					displayRatio: original
						? { numerator: "2", denominator: "5" }
						: { numerator: "5", denominator: "2" },
				},
			},
		};
		const draft = {
			...f.draft,
			prompt: "🌉".repeat(1000),
			duration: total,
			resolution: original ? "480P" : "720p",
			generate_audio: !original,
			watermark: original,
			...(seed !== undefined && { seed }),
		};
		const { terms, submit, token } = build(f, draft);
		if (total === 4 && denominator !== 1)
			expect(terms.disclosure.join(" ")).toContain("3.9999 seconds");
		expect(parseReviewToken(token, "extension-mp41")?.terms).toBe(terms.terms);
		const send = extensionDispatch(mac, submit, f.source, f.context, signedFor);
		const request = send?.build([receipt]);
		expect(request).toEqual({
			url: "https://api.toapis.com/v1/videos/generations",
			business: `siluet-${review}`,
			body: {
				model,
				prompt: draft.prompt,
				video_operation: "extend",
				duration: total,
				video_with_roles: [{ role: "reference_video", url: receipt }],
				aspect_ratio: "adaptive",
				resolution: original ? "480p" : "720p",
				generate_audio: !original,
				watermark: original,
				...(seed !== undefined && { seed }),
				disable_nsfw: false,
				output_format: "mp4",
				return_last_frame: false,
			},
		});
		expect(terms.acceptance.save).toEqual({ seconds: 30, basis: "provider" });
		expect(terms.quote).toEqual({
			status: "unknown",
			reason: "token-usage-unknown",
			maxAttempts: 1,
		});
	}
});

test.each(editions)("Review on %s binds source, options, disclosures and exact access", (model) => {
	const f = fixture(model, true);
	const { terms, live, click, submit } = build(f);
	const { source, context, snapshot } = f;
	const sibling = fixture(model === "seedance-2-5" ? "seedance-2-5-flash" : "seedance-2-5");
	const wrongListing = { ...context, snapshot: sibling.snapshot };
	expect(extensionReviewTerms(mac, live, source, wrongListing)).toBeNull();
	expect(extensionDispatch(mac, submit, source, wrongListing, signedFor)).toBeNull();
	expect(terms.requiresConsent).toBeTrue();
	expect(terms.disclosure.join(" ")).toContain("metadata");
	expect(terms.disclosure.join(" ")).toContain("Generate audio is off");
	expect(terms.statements.join(" ")).toContain("BytePlus");
	expect(terms.statements.join(" ")).toMatch(/multiple/i);
	expect(JSON.stringify(terms.preview)).not.toContain("valley");
	expect(JSON.stringify(terms.statements)).not.toContain(source.stage.digest);
	expect(JSON.stringify(terms.statements)).not.toContain("1280");
	expect(terms.preview).toMatchObject({
		resolution: "720p",
		aspect_ratio: "adaptive",
		duration: 5,
	});
	expect(extensionReviewTerms(mac, submit, source, context)?.terms).toBe(terms.terms);
	for (const patch of [
		{ acceptUnknown: false },
		{ acceptTerms: false },
		{ token: undefined },
		{ token: "wrong" },
	])
		expect(parseExtensionRequest({ ...click, ...patch }, "submit")).toBeNull();
	for (const patch of [
		{ prompt: "different" },
		{ seed: 0 },
		{ resolution: "480p" },
		{ generate_audio: true },
		{ watermark: true },
	])
		expect(build(f, { ...f.draft, ...patch }).terms.terms).not.toBe(terms.terms);
	for (const patch of [{ owner: "other" }, { session: "other" }])
		expect(
			extensionReviewTerms(mac, live, { ...source, scope: { ...source.scope, ...patch } }, context)
				?.terms,
		).not.toBe(terms.terms);
	const changed = { ...source, cleaning: { ...source.cleaning, revision: 8 } };
	expect(extensionReviewTerms(mac, live, changed, context)?.terms).not.toBe(terms.terms);
	for (const patch of [
		{ origin: "https://toapis.com" },
		{ models: [] },
		{ scope: "image" as const },
		{ revision: 4 },
		{ checkedAt: now - inventoryFreshMs },
		{ checkedAt: now + 1 },
	]) {
		expect(
			extensionReviewTerms(mac, live, source, { ...context, snapshot: { ...snapshot, ...patch } }),
		).toBeNull();
	}
	expect(extensionReviewTerms(mac, live, source, { ...context, revision: 3 })).toBeNull();
	for (const name of Object.keys(context.evidence))
		expect(
			extensionReviewTerms(mac, live, source, {
				...context,
				evidence: { ...context.evidence, [name]: "changed" },
			}),
		).toBeNull();
	const other = editions.find((id) => id !== model) ?? editions[1];
	expect(
		extensionReviewTerms(mac, live, source, { ...context, evidence: extensionEvidence(other) }),
	).toBeNull();
});

test.each(editions)("rechecks source and final body for %s", (model) => {
	const f = fixture(model);
	const { live, submit } = build(f);
	const { source, context } = f;
	const send = extensionDispatch(mac, submit, source, context, signedFor);
	if (!send) throw new Error("No dispatcher");
	expect(send.accepts(1, receipt)).toBeTrue();
	expect(send.accepts(2, receipt)).toBeFalse();
	for (const urls of [
		[],
		[receipt, receipt],
		[slotPlaceholder(1)],
		["https://127.0.0.1/x"],
		["http://cdn.example.com/x"],
		["https://cdn.example.com:443/x"],
		[`${receipt.padEnd(2045, "a")}🌉`],
	])
		expect(send.build(urls)).toBeNull();
	const extension = source.mp4.extension;
	for (const altered of [
		{ ...source, total: 4 },
		{ ...source, stage: { ...source.stage, digest: "f".repeat(64) } },
		{ ...source, scope: { ...source.scope, draft: review } },
		{ ...source, cleaning: { enabled: false, revision: 7 } },
		...[
			{ counted: { numerator: "5", denominator: "1" } },
			{ counted: { numerator: "5001", denominator: "1000" } },
			{ displayRatio: { numerator: "16", denominator: "3" } },
			{ model: editions.find((id) => id !== model) ?? editions[1] },
		].map((patch) => ({
			...source,
			mp4: { ...source.mp4, extension: { ...extension, ...patch } },
		})),
	]) {
		expect(extensionReviewTerms(mac, live, altered, context)).toBeNull();
		expect(extensionDispatch(mac, submit, altered, context, signedFor)).toBeNull();
	}
	const changed = { ...source, cleaning: { ...source.cleaning, revision: 8 } };
	expect(extensionDispatch(mac, submit, changed, context, signedFor)).toBeNull();
	const poisoned = { ...submit, body: { ...submit.body, trace_id: "foreign" } };
	expect(extensionDispatch(mac, poisoned, source, context, signedFor)).toBeNull();
});

test.each(editions)(
	"a signed Review cannot be moved to another business ID or upload copy on %s",
	(model) => {
		const f = fixture(model);
		const { click, submit, token, intent } = build(f);
		const changed = parseExtensionRequest(
			{ ...click, token: token.replace(review, f.stage.draft) },
			"submit",
		);
		if (!changed) throw new Error("Missing changed submission");
		expect(extensionDispatch(mac, changed, f.source, f.context, signedFor)).toBeNull();
		const send = extensionDispatch(mac, submit, f.source, f.context, signedFor);
		if (!send) throw new Error("No dispatcher");
		const other = {
			...batch,
			terms: { ...batch.terms, slots: [{ position: 1, copy: 2, transfer: "expired" as const }] },
		};
		expect(
			extensionDispatch(mac, submit, f.source, f.context, (original, categories) =>
				finalSignature(signature(other, original), categories),
			),
		).toBeNull();
		const { source } = f;
		const input = fileDraft(batch, send.slots, intent, f.context.revision, source.cleaning);
		if (!input) throw Error("Missing file draft");
		const mode = {
			rotated: false,
			revision: source.cleaning.revision,
			width: source.mp4.width,
			height: source.mp4.height,
			mp4: structuredClone(source.mp4),
		};
		const resolved = checkedDraft(input, [mode]);
		expect(matchesDraft(send, resolved)).toBeTrue();
		expect(matchesDraft(send, { ...resolved, credentialRevision: 4 })).toBeFalse();
		expect(
			matchesDraft(send, { ...resolved, options: { ...resolved.options, seed: 0 } }),
		).toBeFalse();
		const stage = { ...source.stage, handle: review };
		const slots = [{ kind: "file", stage }] as const;
		const swapped = { ...send, slots, files: [{ position: 1, stage }] };
		const [file] = resolved.slots;
		if (file.kind !== "file") throw Error("Missing file");
		expect(matchesDraft(swapped, { ...resolved, slots: [{ ...file, stage }] })).toBeFalse();
		mode.mp4.extension.counted.numerator = "3";
		expect(matchesDraft(send, resolved)).toBeFalse();
		mode.mp4.extension.counted.numerator = "4";
		f.source.mp4.extension.counted.numerator = "3";
		expect(matchesDraft(send, resolved)).toBeFalse();
		expect(send.build([receipt])).toBeNull();
	},
);

test.each(editions)(
	"the offline adapter serializes one assigned URL and reserved ID on %s",
	async (model) => {
		const f = fixture(model);
		const { submit } = build(f);
		const { stage } = f.source;
		const result = toapisFileEdit.interpretUpload(
			200,
			{
				success: true,
				data: { id: "upload", url: receipt, size: stage.size, mime_type: stage.mime },
			},
			stage,
		);
		if (result.kind !== "ready") throw new Error("Missing prepared receipt");
		const request = extensionDispatch(mac, submit, f.source, f.context, signedFor)?.build([
			result.url,
		]);
		if (!request) throw new Error("Missing request");
		const calls: unknown[] = [];
		const outcome = await sendToapisFileVideo("fixture", request, async (url, init) => {
			calls.push({
				url,
				method: init.method,
				redirect: init.redirect,
				body: JSON.parse(String(init.body)),
			});
			return Response.json({
				object: "generation.task",
				model,
				id: "task_one",
				client_business_id: `siluet-${review}`,
			});
		});
		expect(calls).toEqual([
			{
				url: "https://api.toapis.com/v1/videos/generations",
				method: "POST",
				redirect: "error",
				body: { ...request.body, client_business_id: `siluet-${review}` },
			},
		]);
		expect(outcome).toEqual({ kind: "accepted", taskId: "task_one" });
		// Only the routed draft dispatcher supports this offline path.
		expect(toapisFileEdit.mp4Limit(model, f.key.operation, f.key.route)).toBe(1);
		expect(toapisFileEdit.mp4Limit(model, f.key.operation)).toBe(0);
		expect(toapisFileEdit.mp4Limit(model, f.key.operation, "POST /v1/videos")).toBe(0);
		for (const held of ["seedance-2-mini", "seedance-2-6", "seedance-2-6-flash"])
			expect(toapisFileEdit.mp4Limit(held, f.key.operation, f.key.route)).toBe(0);
	},
);

test.each(editions)("only Review may renew the %s stage deadline", (model) => {
	const f = fixture(model);
	const { source, context } = f;
	const { live, submit } = build(f);
	const renewed = { ...source, stage: { ...source.stage, deadline: now + 2000 } };
	const terms = extensionReviewTerms(mac, live, renewed, context);
	expect(terms?.reviewed.files[0].stage).toEqual(renewed.stage);
	expect(extensionReviewTerms(mac, submit, renewed, context)).toBeNull();
	const expired = { ...context, now: source.stage.deadline };
	expect(extensionDispatch(mac, submit, source, expired, signedFor)).toBeNull();
	expect(extensionReviewTerms(mac, live, source, expired)).toBeNull();
});

test("missing listing, invalid signature and missing URL array fail closed", () => {
	const f = fixture();
	const { live, submit } = build(f);
	const { source, context } = f;
	expect(extensionReviewTerms(mac, live, source, { ...context, snapshot: null })).toBeNull();
	expect(extensionDispatch(mac, submit, source, context, () => "")).toBeNull();
	const send = extensionDispatch(mac, submit, source, context, signedFor);
	if (!send) throw new Error("Missing send");
	expect(Reflect.apply(send.build, null, [undefined])).toBeNull();
});

test.each(editions)("the previous %s Review cannot authorize a new upload", (model) => {
	// Signed terms of this fixture with each previous set of evidence.
	const december15 = {
		"seedance-2-5": "2b9471e8090b508ffa8b1c145f155457ce15f2a4704e13f327c690c051e932ae",
		"seedance-2-5-flash": "5bf06f08e0f153220cbc4bf3e8d441454d9ed8b7bc119b361cdacb808efe1097",
	};
	const december18 = {
		"seedance-2-5": "dd5d2d16f47db89b4de36033582c98c5174cee7abd3b5fdb425b8dde92d5b307",
		"seedance-2-5-flash": "efb570dfd0d0f4576c09be7f811535169892dc196a02138853bc6ba3d2e2cfc4",
	};
	const december19 = {
		"seedance-2-5": "6b0722de83635f9916076cb58c07d7c6e1418f38ec412e2a8fe67d4791ef40f4",
		"seedance-2-5-flash": "01ba04548f9ab5d129b00eaa0420da20dec98b279ed0fe4f6339278532c53227",
	};
	const december22 = {
		"seedance-2-5": "a09b26580b343aa5ff6c6a926d72fcfea68f420f6a431be63ffdb2b414ecccd4",
		"seedance-2-5-flash": "ed6abb229a8b777f925d3a17365a2452d590d986358da4e2d84b11881982fe27",
	};
	const f = fixture(model);
	for (const terms of [
		december15[model],
		december18[model],
		december19[model],
		december22[model],
	]) {
		const { submit } = build(f, f.draft, terms);
		expect(extensionDispatch(mac, submit, f.source, f.context, signedFor)).toBeNull();
	}
});
