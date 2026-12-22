import { timingSafeEqual } from "node:crypto";
import { retryStatement } from "../../../../../shared/image-studio/file-edit";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import {
	extensionMp4Profile,
	parseMp4StageDescriptor,
} from "../../../../../shared/media-staging/descriptor";
import { maxMp4SentBytes } from "../../../../../shared/media-staging/limits";
import type { PricingFeeds } from "../../../../../shared/pricing/feeds";
import {
	type AccessInputs,
	accessBinding,
	accessLine,
	resolveAccess,
} from "../../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../../shared/providers/toapis-origin";
import { extensionTotals } from "../../../../../shared/video-studio/seedance-extension";
import { assetReviewDisclosure } from "../../../../../shared/video-studio/seedance-review";
import { isRecord } from "../../../../providers/connection-check";
import { toapisVideoUploadUrl } from "../../../../providers/toapis/upload";
import { toapisVideoSubmitUrl } from "../../../../providers/toapis/video";
import { extensionBody, extensionDraft } from "../../../../providers/toapis/video/extension";
import {
	extensionCountNote,
	type extensionEvidence,
} from "../../../../providers/toapis/video/extension-evidence";
import { type ExtensionSource, measuredExtension } from "../../../media-staging/extension-stage";
import { parseReviewToken } from "../../acceptance";
import { clipDisclosure, mp4Slots } from "../../local-mp4";
import type { FileDispatch } from "../../request";
import { videoReviewTokens } from "../review-token";

export function extensionInput(value: unknown, action: "review" | "submit") {
	if (!isRecord(value)) return null;
	const {
		operationKey,
		draft: input,
		count,
		retryLimit,
		acceptTerms,
		acceptUnknown,
		token,
		...extra
	} = value;
	const submit = action === "submit";
	if (
		Object.keys(extra).length ||
		count !== 1 ||
		retryLimit !== 0 ||
		acceptTerms !== submit ||
		acceptUnknown !== submit ||
		(submit ? !parseReviewToken(token, "extension-mp41") : Object.hasOwn(value, "token")) ||
		!isRecord(operationKey) ||
		!isRecord(input)
	)
		return null;
	const { provider, model, route, operation, ...other } = operationKey;
	if (
		Object.keys(other).length ||
		provider !== "toapis" ||
		route !== "POST /v1/videos/generations" ||
		operation !== "video-extension" ||
		(model !== "seedance-2-5" && model !== "seedance-2-5-flash")
	)
		return null;
	const { frames, ...options } = input;
	if (!Array.isArray(frames) || frames.length !== 1) return null;
	const [slot] = frames;
	if (!isRecord(slot) || slot.kind !== "file" || Object.keys(slot).length !== 2) return null;
	const stage = parseMp4StageDescriptor(slot.stage);
	if (!stage?.generation) return null;
	return {
		key: { provider, model, route, operation },
		stage,
		options,
		acceptTerms,
		acceptUnknown,
		token: submit ? token : null,
	} as const;
}

export function parseExtensionRequest(value: unknown, action: "review" | "submit") {
	const input = extensionInput(value, action);
	if (!input) return null;
	const { key, options, stage, ...flags } = input;
	const draft = extensionDraft(options);
	const body = extensionBody(key.model, draft);
	if (!draft || !body) return null;
	return {
		extension: true,
		key,
		input: { provider: key.provider, model: key.model },
		draft,
		body,
		...mp4Slots(stage),
		...flags,
	} as const;
}
export type ExtensionRequest = NonNullable<ReturnType<typeof parseExtensionRequest>>;

function matchesSource(live: ExtensionRequest, source: ExtensionSource) {
	const { key, draft, body } = live;
	const stage = parseMp4StageDescriptor(source.stage);
	if (
		!stage?.generation ||
		source.scope.draft !== stage.draft ||
		(live.token !== null && live.files[0].stage.deadline !== stage.deadline) ||
		key.provider !== "toapis" ||
		key.operation !== "video-extension" ||
		key.route !== "POST /v1/videos/generations" ||
		!Number.isSafeInteger(source.cleaning.revision) ||
		source.role !== "reference_video" ||
		canonicalJson(source.key) !== canonicalJson(key) ||
		source.total !== draft.duration ||
		stage.transform !== (source.cleaning.enabled ? "none" : "original") ||
		!measuredExtension(source.mp4, key.model, draft.duration) ||
		canonicalJson(extensionBody(key.model, draft)) !== canonicalJson(body)
	)
		return false;
	// Review renews the lease. Only the server's new deadline can differ.
	return (
		canonicalJson({ ...live.files[0].stage, deadline: stage.deadline }) === canonicalJson(stage)
	);
}

// Supply fileReviewIssuer.signedFor bound to the authenticated accepted batch.
// Only the draft dispatcher can supply the assigned receipt after its batch,
// copy, expiry and first-use checks. The provider adapter adds the business ID.
export function extensionDispatch(
	mac: Mac,
	live: ExtensionRequest,
	source: ExtensionSource,
	context: Context,
	signedFor: (original: string, categories?: string) => string,
) {
	const match = parseReviewToken(live.token, "extension-mp41");
	if (!match || !live.acceptUnknown || !live.acceptTerms) return null;
	const original = videoReviewTokens(mac).videoSignature(match.id, match.terms, source.scope, live);
	const expected = signedFor(original, match.categories);
	if (
		!/^[0-9a-f]{64}$/.test(expected) ||
		!timingSafeEqual(Buffer.from(match.signed), Buffer.from(expected))
	)
		return null;
	if (extensionReviewTerms(mac, live, source, context)?.terms !== match.terms) return null;
	const business = `siluet-${match.id}`;
	const approved = canonicalJson({ source, body: live.body });
	const revision = context.revision;
	const valid = () =>
		matchesSource(live, source) && canonicalJson({ source, body: live.body }) === approved;
	const build = (urls: readonly string[]) => {
		if (!Array.isArray(urls) || !valid()) return null;
		const body = extensionBody(live.key.model, live.draft, urls);
		return body ? ({ url: toapisVideoSubmitUrl, body, business } as const) : null;
	};
	return {
		input: live.input,
		slots: live.slots,
		files: live.files,
		video: "toapis",
		save: save.seconds,
		matchesExtension: (draft, body) => {
			const [slot] = draft.slots;
			if (slot?.kind !== "file" || draft.credentialRevision !== revision || !valid()) return false;
			const claimed = {
				...source,
				stage: slot.stage,
				mp4: slot.mode.mp4,
				cleaning: draft.cleaning,
			};
			return canonicalJson({ source: claimed, body }) === approved;
		},
		build,
		accepts: (position, url) => position === 1 && !!build([url]),
	} satisfies FileDispatch;
}

type Mac = (...parts: unknown[]) => string;
type Context = {
	now: number;
	revision: number;
	snapshot: AccessInputs["snapshot"];
	feeds: PricingFeeds;
	evidence: ReturnType<typeof extensionEvidence>;
};
const save = { seconds: 30, basis: "provider" } as const;
// There is no validated extension mapping for either edition. Never use an edit rate.
export const extensionQuote = {
	status: "unknown",
	reason: "token-usage-unknown",
	maxAttempts: 1,
} as const;
const consent = {
	terms:
		"I agree to send this clip to ToAPIs. I accept the risk of a charge if Gallery cannot save the result, including when ToAPIs returns multiple clips.",
	acceptance: "I accept that the total extension charge is unknown.",
};

const statements = [
	"Use the prompt to request the direction. The total output length includes the source. Siluet requires a longer total. ToAPIs gives no minimum increment or rounding rule.",
	"Siluet accepts one 2–15 second H.264 MP4 with optional AAC-LC audio. ToAPIs lists 2–30 seconds and 50 MB per file. Acceptance of the codec and uploaded link is unverified.",
	"BytePlus says Dreamina-Seedance-2.5 preserves the selected clip’s ratio in omni-reference extension. Siluet assumes these ToAPIs editions and the extend operation follow that rule. ToAPIs leaves both mappings unconfirmed. It requires Adaptive and chooses the output dimensions.",
	"Siluet assumes the general audio, watermark and seed controls apply to extensions. The watermark style and meaning of seed −1 are unspecified.",
	"Siluet sends disable_nsfw: false. Filtering stays enabled for restricted accounts and regions. Fallback availability and price are unknown.",
	assetReviewDisclosure,
	"ToAPIs estimates a token deposit including applicable input and a 10% buffer. It settles on usage.total_tokens. Provider measurements, retained-footage charges and rounding are unknown. The 45-second media budget allows 15 seconds of source and 30 seconds of output. The maximum price is unknown.",
	"Siluet blocks results on the upload host to avoid returning your source clip. If ToAPIs uses that host for the extension too, you could be charged without getting a saved video or a link.",
	"The result count is unstated. Multiple clips can incur a charge and Gallery saves none. Gallery checks a single MP4 against 30 seconds plus one second of output rounding, 64 MiB per file, 4 MiB per movie box, 1,920 px per edge and 2,073,600 pixels.",
];

/** Offline M8a. Supply the server-verified source, readable key revision and current inventory.
 * File Review signs the batch and assigned copy around the resulting token. */
export function extensionReviewTerms(
	mac: Mac,
	live: ExtensionRequest,
	source: ExtensionSource,
	{ now, revision, feeds, snapshot, evidence }: Context,
) {
	const { key, body } = live;
	const note = extensionCountNote(key.model, evidence);
	const access = resolveAccess(key, "video", { revision, snapshot }, now);
	const totals = extensionTotals(source.mp4?.extension?.counted);
	if (
		!note ||
		!totals ||
		!Number.isSafeInteger(now) ||
		source.stage.deadline <= now ||
		!matchesSource(live, source) ||
		!Number.isSafeInteger(revision) ||
		revision < 1 ||
		access.state !== "listed"
	)
		return null;
	const reviewed = { ...live, ...mp4Slots(source.stage) };
	const { numerator, denominator } = source.mp4.extension.counted;
	const counted = denominator === "1" ? numerator : `${numerator}/${denominator}`;
	const disclosure = [
		"One potentially billable extension, no model retries.",
		...(key.model === "seedance-2-5-flash"
			? [
					`Seedance 2.5 Standard is the reference for this request path. Flash uses its own ToAPIs schema checked on ${note.reviewed}. Neither edition has been live-tested for extension.`,
				]
			: []),
		...clipDisclosure(reviewed.files[0].stage, source.mp4),
		`Counted source ${counted} s. Minimum total ${totals.minimum} s. Selected total ${source.total} s. ${body.resolution} · Adaptive.`,
		"Any new or replacement MP4 upload has an unknown cost. ToAPIs applies account retention and promises no minimum link lifetime. The receipt cannot prove the hosted bytes or duration.",
		retryStatement("toapis", key.model),
	];
	const quote = extensionQuote;
	const wording = {
		...consent,
		statements,
		evidence,
		note,
		profile: extensionMp4Profile,
		endpoint: toapisVideoUploadUrl,
	};
	const preview = {
		...body,
		prompt: "[Prompt hidden]",
		video_with_roles: [{ role: source.role, url: "[Source clip MP4 upload]" }],
		client_business_id: "[Siluet assigns a correlation ID at Queue]",
	};
	return {
		reviewed,
		preview,
		quote,
		disclosure,
		consent,
		statements,
		access: accessLine(access, key.model),
		requiresConsent: true,
		acceptance: { feeds, wording, save, nonImage: true, uploads: 1 },
		terms: mac(
			"extension-mp4-terms-v1",
			canonicalJson({
				source,
				body,
				save,
				wording,
				disclosure,
				quote,
				feed: feeds.toapis,
				access: accessBinding(access),
				origin: toapisOrigin,
				submit: ["POST", toapisVideoSubmitUrl, "Bearer", "application/json", 1, 0],
				upload: [
					"POST",
					toapisVideoUploadUrl,
					"Bearer",
					"multipart/form-data",
					"file",
					"source.mp4",
					"video/mp4",
					maxMp4SentBytes,
				],
			}),
		),
	};
}
