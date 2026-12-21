import { undocumentedTiers } from "../../../src/lib/server/providers/poyo/catalog/image/tiers";
import {
	imageOperations,
	manyReferencesClass,
	queueingD4,
	unqualifiedClass,
} from "../../../src/lib/shared/media-catalog/eligibility";
import type { QueueOperation } from "../../../src/lib/shared/media-catalog/queue-row";
import { nanoStandardOperation } from "../../../src/lib/shared/media-catalog/toapis-nano";
import { frameFields } from "../../../src/lib/shared/video-studio/frame-geometry";
import { p3 } from "../assignment";
import type { DerivedRow } from "../derive";
import { queueRow } from "../queue-build";
import {
	type CoverageItem,
	elementsFamily,
	type ListedGap,
	manyVideoReferences,
	mediaReferences,
	noMaximumCount,
	type TagItem,
	untestedClasses,
} from "./items";
import { keyReasons, mediaOf, type Provider } from "./keys";
import type { operationObligations } from "./obligations";
import {
	type coverageSource,
	manyReferencesReason,
	policies,
	policyFor,
	providerOrder,
} from "./policy";

/** What one item adds to its operation that can queue. */
export type ItemKind =
	| { kind: "C" | "D" | "E" | "none" }
	/** Listed gap 3: one value left out because no bound is documented. */
	| { kind: "listed" }
	| { kind: "B"; classes: readonly string[] };

/** Fields that set the saved file's duration, frame or size. */
const saveFields = new Set<string>(["duration", "size", "width", "height", ...frameFields]);

/** The class of each Phase 3 input an operation that can queue documents. */
const phase3Classes: Readonly<Record<string, string>> = {
	[p3("multi-output and image sets")]: untestedClasses.outputs,
	[elementsFamily]: untestedClasses.elements,
	[p3("source-video operations on Poyo.ai")]: untestedClasses.sourceVideo,
	[p3("frames with image references")]: untestedClasses.framesBesideReferences,
	[manyVideoReferences]: manyReferencesClass,
};

/** The class of a schema construct an option uses: `oneOf`, `anyOf` or a nested object. */
function constructClass(construct: string) {
	const name = construct.split(" in ")[0];
	if (name === "oneOf" || name === "anyOf" || name === untestedClasses.nested) return name;
	throw new Error(`No class for the construct ${construct}.`);
}

/** Whether a guard catches an item: unsupported without evidence, or unknown without a question. */
const guarded = (item: CoverageItem) =>
	(item.state === "unsupported" && !item.evidence) ||
	(item.state === "unknown" && item.question === undefined);

/**
 * What one item, not a frame cell, adds to its operation that can queue. A value one source alone
 * lists or the sources dispute (questions 7 and 8) adds nothing, and so does an offered tier with
 * its Review statement. So does a value with no documented bound that sets no Save bound, such as a
 * prompt limit, a seed, a reference count past its documented values or a domain not documented:
 * today's shipped cap applies, or the field is refused. With no bound on a field that sets the
 * saved file's duration, frame or size, it is C until a paid check settles it or it becomes listed
 * gap 3. A count with no documented maximum becomes listed gap 3 once its family qualifies more
 * than one output: the operation sends `n: 1`. A class the family's registry does not qualify is B.
 */
export function itemKind(
	item: CoverageItem,
	row: DerivedRow | undefined,
	qualifies: (name: string) => boolean,
): ItemKind {
	if (item.state === "verified" || item.state === "contract-covered") return { kind: "none" };
	if (guarded(item)) return { kind: "E" };
	if (item.state === "unsupported") return { kind: "none" };
	if (item.envelope) return { kind: "D" };
	if (item.question === 7 || item.question === 8) return { kind: "none" };
	const untested = (name: string): ItemKind =>
		qualifies(name) ? { kind: "C" } : { kind: "B", classes: [name] };
	const option = row?.options.find((option) => option.field === item.option);
	if (option?.kind === "number") return untested(untestedClasses.number);
	if (option?.kind === "count")
		return item.reason === noMaximumCount && qualifies(untestedClasses.outputs)
			? { kind: "listed" }
			: untested(untestedClasses.outputs);
	if (item.reason === manyReferencesReason(policyFor(item.provider, policies)))
		return untested(manyReferencesClass);
	if (option?.kind === "free-text" && item.question === 6)
		return untested(untestedClasses.freeText);
	const named = item.reason.startsWith(unqualifiedClass(""))
		? item.reason.slice(unqualifiedClass("").length)
		: null;
	if (named) return untested(named);
	const constructs = /^uses (.+)$/.exec(item.reason)?.[1];
	if (constructs) {
		const missing = constructs
			.split(", ")
			.map(constructClass)
			.filter((name) => !qualifies(name));
		if (missing.length) return { kind: "B", classes: missing };
		// Once qualified, apply the usual Save bound check to undocumented domains below.
		if (item.question !== 11) return { kind: "C" };
	}
	if (item.reason === mediaReferences)
		return untested(
			item.option === "reference_audio_urls"
				? untestedClasses.referenceAudio
				: untestedClasses.referenceVideo,
		);
	if (item.reason.startsWith(p3(""))) {
		const name = phase3Classes[item.reason];
		if (!name) throw new Error(`No class for ${item.reason} on ${item.model} ${item.operation}.`);
		return untested(name);
	}
	if (item.question === 10) return { kind: "none" };
	if (item.question === 11) {
		// D11 gap 3. Only this omitted duration lacks a bound while every explicit second queues.
		if (
			item.state === "unknown" &&
			item.option === "duration" &&
			item.values === "omitted" &&
			item.provider === "toapis" &&
			item.model === "gemini-omni-flash-preview-official" &&
			item.route === "POST /v1/videos/generations" &&
			(item.operation === "text-to-video" || item.operation === "first-frame-to-video")
		)
			return { kind: "listed" };
		if (
			item.reason === undocumentedTiers.reason ||
			item.reason.includes(": output size documented only at ")
		)
			return { kind: "none" };
		return saveFields.has(item.option ?? "") ? { kind: "C" } : { kind: "none" };
	}
	return { kind: "C" };
}

const outputCountReason = /^no evidence of one output(: question [69]| \(page reviewed, silent\))$/;

/**
 * Whether an image operation is held only by its undocumented output count (listed gap 1): with
 * that reason gone, its row would queue. A class it sends goes with the gap, and any other hold
 * keeps it Blocking.
 */
function outputCountOnly(row: DerivedRow, operation: string) {
	const output = row.outputPending?.[operation];
	if (
		row.media !== "image" ||
		!output ||
		!outputCountReason.test(output) ||
		!imageOperations.has(operation) ||
		!queueingD4.includes(row.d4.d4)
	)
		return false;
	const { [operation]: _held, ...outputPending } = row.outputPending ?? {};
	const made = queueRow(
		{ ...row, outputPending, counts: { ...row.counts, [operation]: null } },
		operation as QueueOperation,
	);
	return typeof made !== "string" || made.startsWith(unqualifiedClass(""));
}

/** Count operation blockers in ledger order, then untested classes and local kinds by family. */
export function classifyTags(
	operations: readonly ReturnType<typeof operationObligations>[],
	sources: Record<Provider, ReturnType<typeof coverageSource>>,
) {
	const tag: TagItem[] = [];
	const listed: ListedGap[] = [];
	const untested = new Map<string, TagItem>();
	for (const { key, row, eligible, verdict, hold, items: own, cellKinds } of operations) {
		const source = policyFor(key.provider, sources);
		// The operation's tag items (docs-first rule): every item a guard catches, then its own state.
		const media = mediaOf(key);
		const family = `${source.name} ${media}`;
		const [keyItem] = own;
		for (const item of own)
			if (guarded(item)) tag.push({ kind: "E", family, key, reason: item.reason });
		if (!key.verified && !eligible) {
			if (keyItem.state === "unsupported" || guarded(keyItem)) continue;
			const additionalHold =
				verdict &&
				row &&
				(hold ||
					keyReasons(row, key.operation)[0] ||
					(!queueingD4.includes(row.d4.d4)
						? "filtering evidence does not allow Queue"
						: undefined));
			if (verdict && verdict.question === 2 && verdict.evidence && !additionalHold)
				listed.push({ category: 2, key, reason: verdict.reason, evidence: verdict.evidence });
			else if (verdict && verdict.question === "documented one output" && !additionalHold)
				listed.push({ category: 1, key, reason: verdict.reason });
			else if (!verdict && row && outputCountOnly(row, key.operation))
				listed.push({ category: 1, key, reason: row.outputPending?.[key.operation] as string });
			else tag.push({ kind: "A", family, key, reason: additionalHold || keyItem.reason });
			continue;
		}
		const qualifies = (name: string) => source[media].includes(name);
		const found = { C: undefined as string | undefined, D: undefined as string | undefined };
		for (const item of own) {
			const cell = cellKinds.get(item);
			const made: ItemKind = cell ? { kind: cell } : itemKind(item, row, qualifies);
			if (made.kind === "C" || made.kind === "D") found[made.kind] ??= item.reason;
			else if (made.kind === "listed")
				listed.push({
					category: 3,
					key,
					reason: `\`${item.option}\` ${item.values}: no documented maximum`,
				});
			else if (made.kind === "B")
				for (const name of made.classes)
					if (!untested.has(`${family}\n${name}`))
						untested.set(`${family}\n${name}`, {
							kind: "B",
							family,
							class: name,
							key,
							reason: unqualifiedClass(name),
						});
		}
		// An unexpected delivery is independent of selectable values such as 8K.
		// Keep one D per operation until both Gallery gaps close.
		if (nanoStandardOperation(key))
			found.D = [
				found.D,
				"The Standard guide warns of multiple deliveries. Gallery cannot save them.",
			]
				.filter(Boolean)
				.join(". ");
		for (const kind of ["C", "D"] as const) {
			const reason = found[kind];
			if (reason) tag.push({ kind, family, key, reason });
		}
	}
	tag.push(...untested.values());
	for (const provider of providerOrder) {
		const source = policyFor(provider, sources);
		for (const media of ["image", "video"] as const)
			for (const name of source.localKinds[media])
				if (!source[media].includes(name))
					tag.push({
						kind: "B-local",
						family: `${source.name} ${media}`,
						class: name,
						reason: "local-file kind not yet qualified",
					});
	}
	return { tag, listed };
}
