import { timingSafeEqual } from "node:crypto";
import { priceCopy } from "../../../shared/image-studio/price-copy";
import { reviewPriceReason } from "../../../shared/image-studio/review-price";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { PriceEstimate } from "../../../shared/pricing/estimate";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { toapisPriceScope } from "../../../shared/pricing/toapis-estimate";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { stageIdleMs } from "../media-staging/stages";
import { reviewIdV4 } from "../queue/review-signature";
import { type FileIntent, type FileScope, uploadCostAcceptance } from "./draft-review";
import type { DraftTerms } from "./numbered-copies";
import type { DispatchSlot } from "./request";

type Mac = (...parts: unknown[]) => string;
export type Acceptance = {
	quote: PriceEstimate;
	requiresConsent: boolean;
	disclosure: readonly string[];
	acceptance: {
		wording?: unknown;
		cleaned?: () => readonly string[];
		nonImage?: boolean;
		rate?: unknown;
		feeds: PricingFeeds;
		d4?: boolean;
		risk?: string;
		uploads?: number;
		save?: unknown;
		fallback?: string;
	};
};

const rotation =
	"Cleaned; re-encoded if rotated. Siluet applies camera orientation to rotated JPEGs and saves them once at quality 95, which can soften detail.";
/** Only rotation of a cleaned JPEG is covered in advance. Keep original
 * rotation notes, GIF disclosures and every other signed sentence verbatim. */
export function acceptedDisclosure({ disclosure, acceptance }: Acceptance, cleaned: boolean) {
	if (!cleaned || acceptance.nonImage) return disclosure;
	return [...(acceptance.cleaned?.() ?? disclosure), rotation];
}

/** Both Reviews use this projection. File identity is checked separately.
 * The final Review's exact signed terms are recomputed under the claim fence. */
export function acceptanceTerms(
	mac: Mac,
	scope: FileScope,
	slots: readonly DispatchSlot[],
	intent: FileIntent,
	revision: number,
	setting: CleaningSetting,
	terms: Acceptance,
	batch?: DraftTerms,
) {
	const { key, contract, roles } = intent;
	const { prompt, draft } = intent.snapshot();
	const { provider, model, route, operation } = key;
	const { quote, requiresConsent, disclosure, acceptance } = terms;
	const { feeds, rate, wording, risk, save, d4, uploads, fallback } = acceptance;
	const toapis = provider === "toapis";
	const files = slots.flatMap((slot) =>
		slot.kind === "file" ? [slot.stage.transform === "original" ? "original" : "cleaned"] : [],
	);
	const editor = scope.batch;
	const digest = (category: string, value: unknown) =>
		mac("file-acceptance-v1", category, canonicalJson(value));
	return {
		provider: digest("provider", {
			provider,
			...(toapis && { origin: toapisOrigin }),
			model,
			route,
			operation,
			revision,
			contract,
		}),
		request: digest("request", {
			prompt,
			options: draft.options,
			text: draft.text,
			uploads,
			slots: slots.map((slot, i) => ({
				kind: slot.kind,
				role: roles?.[i] ?? "reference",
				url: slot.kind === "url" ? slot.url.trim() : undefined,
			})),
		}),
		price: digest("price", {
			quote,
			reason: reviewPriceReason(quote, priceCopy),
			rate,
			feed: toapis ? feeds.toapis : feeds.poyo,
			basis: toapis ? undefined : feeds.poyoBasis,
			scope: toapis ? toapisPriceScope(model) : undefined,
			fallback,
			upload: toapis ? disclosure.filter((line) => /cost|price|estimate/i.test(line)) : undefined,
		}),
		consent: digest("consent", {
			unknown: quote.status === "unknown",
			requiresConsent,
			toapis,
			upload: batch?.requiresUploadConsent,
			fallback: !!fallback,
			risk: !!risk,
			save: save !== undefined,
			d4: !!d4,
		}),
		disclosure: digest("disclosure", {
			version: 1,
			wording,
			risk,
			save,
			lines: acceptedDisclosure(terms, setting.enabled),
			uploadCost: batch?.requiresUploadConsent ? uploadCostAcceptance : undefined,
		}),
		cleaning: digest("cleaning", { enabled: setting.enabled, revision: setting.revision, files }),
		batch: digest(
			"batch",
			editor && batch
				? {
						composer: editor.composer,
						attachments: editor.attachments,
						revision: editor.revision,
						batch,
					}
				: null,
		),
	};
}

type Digests = ReturnType<typeof acceptanceTerms>;
type Signed = {
	deadline: number;
	unresolved: readonly string[];
	digests: Digests;
	bindings: (string | null)[];
};
function bindings(mac: Mac, slots: readonly DispatchSlot[], pending: (index: number) => boolean) {
	return slots.map((slot, i) => {
		if (slot.kind === "url") return null;
		const { deadline: _, ...identity } = slot.stage;
		return pending(i)
			? `p${mac("pending", i, identity.draft, identity.generation)}`
			: `s${mac("staged", i, canonicalJson(identity))}`;
	});
}
export const changed = (...categories: string[]) => ({ error: "changed" as const, categories });

/** Numbered final Reviews bind the category digests alongside the original
 * signature, which still binds the complete request and exact stage descriptors.
 * Keep parsing the previous four-part format for durable replay. */
export function parseReviewToken(token: unknown, prefix: string) {
	if (typeof token !== "string") return null;
	const parsed =
		/^([a-z0-9-]+)\.([0-9a-f-]{36})\.([a-f0-9]{64})\.(?:([A-Za-z0-9_-]{1,2048})\.)?([a-f0-9]{64})$/.exec(
			token,
		);
	if (!parsed || parsed[1] !== prefix || !reviewIdV4.test(parsed[2])) return null;
	const [, , id, terms, categories, signed] = parsed;
	return { id, terms, categories, signed, token };
}
export function provisionalTokens(mac: Mac, now: () => number) {
	const sign = ({ owner, session }: FileScope, payload: string) =>
		mac("pending-review-v1", owner, session, payload);
	const finalSignature = (original: string, categories?: string) =>
		categories ? mac("file-acceptance-final-v1", original, categories) : original;
	return {
		finalSignature,
		final(token: string, digests: Digests) {
			const start = token.lastIndexOf(".") + 1;
			const categories = Buffer.from(JSON.stringify(digests)).toString("base64url");
			return `${token.slice(0, start)}${categories}.${finalSignature(token.slice(start), categories)}`;
		},
		issue(scope: FileScope, slots: readonly DispatchSlot[], digests: Digests) {
			const pending = scope.pending;
			if (!pending) throw new Error("Missing pending slots");
			const deadline = now() + stageIdleMs;
			const { unresolved } = pending;
			const proof: Signed = {
				deadline,
				unresolved,
				digests,
				bindings: bindings(mac, slots, (i) => {
					const slot = slots[i];
					return slot.kind === "file" && pending.handles.has(slot.stage.handle);
				}),
			};
			const payload = Buffer.from(JSON.stringify(proof)).toString("base64url");
			return {
				provisional: true as const,
				deadline,
				unresolved,
				token: `pending1.${payload}.${sign(scope, payload)}`,
			};
		},
		verify(scope: FileScope, slots: readonly DispatchSlot[], categories?: string) {
			if (scope.whenReady === undefined) return;
			const match = /^pending1\.([a-zA-Z0-9_-]+)\.([0-9a-f]{64})$/.exec(scope.whenReady);
			if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(scope, match[1]))))
				return { error: "invalid" } as const;
			// Only decode payloads authored by this version for the same owner and session.
			const proof: Signed = JSON.parse(Buffer.from(match[1], "base64url").toString());
			if (proof.deadline <= now()) return { error: "stale" } as const;
			const current = bindings(mac, slots, (i) => proof.bindings[i]?.startsWith("p") === true);
			if (
				current.length !== proof.bindings.length ||
				current.some((binding, i) => binding !== proof.bindings[i])
			)
				return changed("request");
			if (!categories) return changed("request");
			// The final signature over these categories has already been checked.
			const final: Digests = JSON.parse(Buffer.from(categories, "base64url").toString());
			const differences = (Object.keys(proof.digests) as (keyof Digests)[]).filter(
				(key) => proof.digests[key] !== final[key],
			);
			if (differences.length) return changed(...differences);
			if (proof.unresolved.length)
				return changed(
					...new Set(
						proof.unresolved.map((term) => {
							if (term === "price") return "price";
							if (term === "existing batch") return "batch";
							if (term === "aspect ratio" || term === "upload count") return "request";
							return "disclosure";
						}),
					),
				);
			return { deadline: proof.deadline };
		},
	};
}
