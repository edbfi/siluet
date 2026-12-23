import type { KlingOperationEvidence } from "../../../src/lib/server/providers/toapis/kling-operation-evidence";
import { extensionHolds } from "../../../src/lib/server/services/video-studio/extension-holds";
import { isLocalizedKey } from "../../../src/lib/shared/image-studio/references";
import type { PageEvidence } from "../../../src/lib/shared/media-catalog/page-evidence";
import { toapisVideoRows } from "../../../src/lib/shared/media-catalog/toapis-video-rows";
import { assignment, type Key, q, sameKey } from "../assignment";
import type { DerivedRow } from "../derive";
import { countingBlockers, firstHold, holds } from "../holds";
import { klingVerdictItem } from "../providers/toapis/kling-coverage";
import { queueRow } from "../queue-build";
import { heldTextFact } from "../toapis-video-coverage";
import { type VerifiedOptions, withdrawnSubjects } from "../verified";
import type { CoverageItem } from "./items";
import { keyReasons, type Provider } from "./keys";

/**
 * The item a provider page's verdict gives one key: provider-unsupported with the page's line as
 * evidence, unknown with its question, or pending with what its slice still needs. A verdict
 * without its line and quote carries no evidence, so it blocks the tag.
 */
function verdictItem(key: Key, slice: string, page: PageEvidence): CoverageItem | undefined {
	const verdict =
		page.verdicts?.[key.operation] ??
		(key.operation === "reference-image-edit" &&
		page.verdicts?.["text-to-image"]?.state !== "unsupported"
			? page.verdicts?.["text-to-image"]
			: undefined);
	if (!verdict) return undefined;
	if (verdict.state === "unsupported")
		return {
			...key,
			slice,
			state: "unsupported",
			reason: verdict.reason,
			...(verdict.line !== undefined &&
				verdict.quote !== undefined && {
					evidence: `${page.url}.md (sha256 ${page.markdownSha256}) line ${verdict.line}, observed ${verdict.observedOn}: "${verdict.quote}"`,
				}),
		};
	const missingStatus =
		verdict.state === "unknown" &&
		verdict.question === 2 &&
		!page.status.names.length &&
		!page.status.links.length &&
		/^\d{4}-\d{2}-\d{2}$/.test(page.accessed) &&
		/^[0-9a-f]{64}$/.test(page.markdownSha256);
	if (verdict.state === "unknown")
		return {
			...key,
			slice: typeof verdict.question === "string" ? q(verdict.question) : slice,
			state: "unknown",
			reason: verdict.reason,
			question: verdict.question,
			...(missingStatus && {
				evidence: `${page.url}.md (sha256 ${page.markdownSha256}), reviewed ${page.accessed}`,
			}),
		};
	return { ...key, slice, state: "pending", reason: `${slice}; ${verdict.reason}` };
}

/**
 * The page that decides a key's verdict: a ToAPIs key reads its pages and retired pages, a Poyo.ai
 * key its retired docs pages, and any other provider none.
 */
export function retiredPageFor(
	key: { readonly provider: string; readonly model: string },
	pages: Readonly<Record<Provider, ReadonlyMap<string, PageEvidence>>>,
) {
	return Object.hasOwn(pages, key.provider)
		? pages[key.provider as Provider].get(key.model)
		: undefined;
}

/** Resolve one ledger key against its provider evidence, typed row and Queue eligibility. */
export function operationCoverage(
	expanded: Key & { verified: boolean },
	row: DerivedRow | undefined,
	pages: Readonly<Record<Provider, ReadonlyMap<string, PageEvidence>>>,
	klingEvidence: readonly KlingOperationEvidence[],
	contract: readonly VerifiedOptions[],
) {
	// An ambiguous registration can remove a descriptor while its composer and ledger entry remain.
	const missing = !row && toapisVideoRows.some(({ key }) => sameKey(key, expanded));
	// A localized edit can lose its mask evidence independently of the ordinary edit.
	const localized = isLocalizedKey(expanded)
		? row
			? queueRow(row, "localized-mask-image-edit")
			: "missing localized edit row"
		: undefined;
	const blocked = missing || row?.countHeld || typeof localized === "string";
	const unverified = blocked || (!!row && withdrawnSubjects([row], expanded));
	const key = unverified ? { ...expanded, verified: false } : expanded;
	const slice = assignment(key, row?.d4.d4);
	const page = retiredPageFor(key, pages);
	const verdict =
		klingVerdictItem(key, slice, klingEvidence) ??
		(page && !key.verified && verdictItem(key, slice, page));
	// A blocked row has no covered path, whichever contract options were passed in (G11a).
	const eligible =
		key.verified || verdict || blocked
			? undefined
			: contract.find((entry) => sameKey(entry.key, key));
	// A G7 key left Review-only only by its frame, Save or output hold is unknown with question 11.
	const held =
		key.provider === "poyo" && row && !key.verified && !eligible ? holds(row, key.operation) : {};
	const hold = firstHold(held);
	const withoutPath = !!hold && !!row && !countingBlockers(row, key.operation).length;
	// The slice follows the first hold: an output Gallery cannot save before the frame (G8b).
	const holdSlice =
		hold &&
		q(
			held.output
				? "documented MP4 output"
				: held.frame
					? "documented frame size"
					: "documented Save bound",
		);
	let item: CoverageItem;
	if (verdict) item = verdict;
	else if (typeof localized === "string")
		item = { ...key, slice, state: "pending", reason: localized };
	else if (withoutPath)
		item = {
			...key,
			slice: holdSlice as string,
			state: "unknown",
			reason: hold,
			question: 11,
		};
	else if (key.verified) item = { ...key, slice, state: "verified", reason: "shipped operation" };
	else if (eligible)
		item = {
			...key,
			slice,
			state: "contract-covered",
			reason: "Queue-eligible through the family's verified adapter",
		};
	else if (slice.startsWith("Q ·"))
		item = { ...key, slice, state: "unknown", reason: slice, question: slice.slice(4) };
	else {
		// Question 9 is the one output reason no slice owns: its key is unknown with it. Others
		// (question 6, a reviewed hold, a silent page) wait for their slices and stay pending.
		const output = row?.outputPending?.[key.operation];
		const extension =
			slice === "P3 · video extension"
				? extensionHolds.find(
						({ provider, model, route }) =>
							provider === key.provider && model === key.model && route === key.route,
					)
				: undefined;
		const reasons = [
			...(extension ? [extension.reason] : []),
			// These ToAPIs models stay outside the picker until qualified.
			...(slice === "P3 · video extension" &&
			key.provider === "toapis" &&
			key.model === "muse-video-2"
				? ["ToAPIs does not say whether the returned clip includes the source"]
				: []),
			...(slice === "P3 · video extension" &&
			key.provider === "toapis" &&
			(key.model === "seedance-2-6" || key.model === "seedance-2-6-flash")
				? ["Seedance 2.6 needs separate evidence for adaptive output bounds, price and Save"]
				: []),
			...(missing
				? ["no unique Queue registration"]
				: row
					? keyReasons(row, key.operation)
					: heldTextFact(key)),
		];
		item =
			output && /: question 9$/.test(output)
				? { ...key, slice, state: "unknown", reason: output, question: 9 }
				: {
						...key,
						slice,
						state: "pending",
						reason: reasons.length ? `${slice}; ${reasons.join("; ")}` : slice,
					};
	}
	return {
		key,
		row,
		slice,
		verdict,
		eligible,
		hold,
		frameHold: withoutPath ? held.frame : undefined,
		item,
	};
}
