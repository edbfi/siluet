// bun run catalog:coverage: expands every documented ledger key and every creator option of
// the derived Poyo.ai rows, gives each exactly one state, and counts the tag-blocking operations,
// classes and kinds on top of those states (docs-first rule).
// `--write` regenerates the generated sections of docs/catalog-engine-inventory.md.

import { readFileSync, writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { c2Key, c2Options } from "../../src/lib/server/providers/poyo/c2-qualification";
import { retiredPoyoVideoPages } from "../../src/lib/server/providers/poyo/retired-video";
import {
	assertKlingInventoryPins,
	type KlingOperationEvidence,
	klingEvidenceSetProblems,
	klingOperationEvidence,
} from "../../src/lib/server/providers/toapis/kling-operation-evidence";
import { retiredVideoPages } from "../../src/lib/server/providers/toapis/retired-video";
import { extensionHolds } from "../../src/lib/server/services/video-studio/extension-holds";
import { isKlingSet } from "../../src/lib/shared/gallery/kling-image-set";
import { referenceCap } from "../../src/lib/shared/image-studio/references";
import {
	imageVerifiedOperations,
	videoVerifiedOperations,
} from "../../src/lib/shared/media-catalog/derived-verified";
import {
	imageOperations,
	manyReferencesClass,
	optionClass,
	qualifiedClasses,
	queueingD4,
	secondRoleClass,
	unqualifiedClass,
	videoQualifiedClasses,
} from "../../src/lib/shared/media-catalog/eligibility";
import { isFrameOperation, operationRoles } from "../../src/lib/shared/media-catalog/frame-roles";
import { multipleOutputsClass } from "../../src/lib/shared/media-catalog/image-verified";
import type { QueueOperation } from "../../src/lib/shared/media-catalog/queue-row";
import { undocumentedTiers } from "../../src/lib/shared/media-catalog/rules";
import type { ToapisPage } from "../../src/lib/shared/media-catalog/toapis/descriptor";
import { toapisPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import {
	miniLocalFrameKey,
	toapisVideoRows,
} from "../../src/lib/shared/media-catalog/toapis-video-rows";
import {
	type HeldCell,
	type OfferedCells,
	sameCell,
} from "../../src/lib/shared/video-studio/cells";
import {
	firstFrameFramingFor,
	firstFrameShape,
} from "../../src/lib/shared/video-studio/first-frame-framing";
import { fitsLabelFrame } from "../../src/lib/shared/video-studio/frame-limits";
import { statedShape } from "../../src/lib/shared/video-studio/frame-shape";
import {
	areaTiers,
	cellRatio,
	codecReason,
	followingRecord,
	frameFields,
	idTier,
	labelFrame,
	textAutoNotes,
} from "../../src/lib/shared/video-studio/frames";
import { referenceOperations } from "../../src/lib/shared/video-studio/poyo-references";
import { videoPromptBytes } from "../../src/lib/shared/video-studio/prompt-limit";
import { wanGuidance } from "../../src/lib/shared/video-studio/wan-guidance";
import { assignment, type Key, p3, q } from "./assignment";
import {
	type DerivedOption,
	type DerivedRow,
	type Domain,
	deriveRows,
	excludedOn,
	narrowedDomain,
	sizeScopedTiers,
	undocumentedTierValues,
} from "./derive";
import { countingBlockers, firstHold, frameCells, holdSentences, holds } from "./holds";

export { assignment };

import { queueProjection } from "./queue";
import { queueRow } from "./queue-build";
import { referenceFormats } from "./reference-formats";
import { imageTextEnvelope, toapisQueueRows, toapisRows } from "./toapis-derive";
import { heldTextFact, toapisVideoCoverageRows, toapisVideoOptions } from "./toapis-video-coverage";
import { type Offered, queueRowOffered, type VerifiedOptions, verifiedOptions } from "./verified";

type Provider = keyof typeof ledger.providers;
type Row = (typeof ledger.providers)[Provider]["rows"][number];

/** A documented row's primary route. An alias is the same contract and adds no key. */
export function primaryRoute(row: { route: string | null }) {
	return row.route;
}

export function catalogCoverage(provider: Provider) {
	const rows = ledger.providers[provider].rows as Row[];
	const ids = new Set(rows.flatMap((row) => row.ids));
	const unresolved = new Set(
		rows.filter((row) => row.contract !== "documented").flatMap((row) => row.ids),
	);
	let documentedOperations = 0;
	let prerequisiteBound = 0;
	let review = 0;
	let queue = 0;
	let partialOptions = 0;
	let addedSinceBaseline = 0;
	for (const row of rows) {
		const routeIds = primaryRoute(row) === null ? 0 : row.ids.length;
		documentedOperations += routeIds * row.operations.length;
		prerequisiteBound += routeIds * Object.keys(("requires" in row && row.requires) || {}).length;
		for (const name of Object.values(("support" in row && row.support) || {})) {
			const profile = ledger.supportProfiles[name as keyof typeof ledger.supportProfiles];
			if ("addedSinceBaseline" in profile && profile.addedSinceBaseline)
				addedSinceBaseline += row.ids.length;
			if (profile.review) review += row.ids.length;
			if (profile.queue) queue += row.ids.length;
			if (profile.optionCoverage === "partial") partialOptions += row.ids.length;
		}
	}
	return {
		discoveredIds: ids.size,
		unresolvedIds: unresolved.size,
		documentedOperations,
		prerequisiteBound,
		review,
		queue,
		partialOptions,
		addedSinceBaseline,
	};
}

export type { Key };

/** Every documented (provider, exact ID, primary route, operation). */
export function expandKeys(): (Key & { verified: boolean })[] {
	return (Object.keys(ledger.providers) as Provider[]).flatMap((provider) =>
		(ledger.providers[provider].rows as Row[]).flatMap((row) => {
			const route = primaryRoute(row);
			if (row.contract !== "documented" || route === null) return [];
			const support = ("support" in row && row.support) || {};
			return row.ids.flatMap((model) =>
				row.operations.map((operation) => ({
					provider,
					model,
					route,
					operation,
					verified: operation in support,
				})),
			);
		}),
	);
}

export const coverageStates = [
	"verified",
	"contract-covered",
	"pending",
	"unsupported",
	"unknown",
] as const;
export type CoverageState = (typeof coverageStates)[number];
export type CoverageItem = Key & {
	/** The slice, Phase 3 family or question that holds the item's key. */
	slice: string;
	/** The option, and the values this item covers, or none for the key itself. */
	option?: string;
	values?: string;
	state: CoverageState;
	reason: string;
	/** The open question that records missing evidence: a spec number or an inventory label. */
	question?: number | string;
	evidence?: string;
	/** A documented value that a Siluet envelope excludes until the envelope is raised. */
	envelope?: true;
};

/** A queued count with no documented maximum; queueing and qualification decide its class. */
const noMaximumCount = "no documented maximum; counts above 1 are left out";

const range = (domain: Domain) =>
	domain.values
		? domain.values.map((value) => JSON.stringify(value)).join(", ")
		: domain.maxLength !== undefined
			? `up to ${domain.maxLength} characters`
			: `${domain.minimum ?? "…"}–${domain.maximum ?? "…"}`;

/**
 * Why a verified composer does not offer the whole documented domain, or null when it does. A
 * boolean's domain is both values, though its schema lists none.
 */
export function offerGap(
	domain: Domain,
	offered: Offered | undefined,
	kind?: DerivedOption["kind"],
	/** A video frame field: offering one spelling offers its case-only alias (`1080P` is `1080p`). */
	aliases = false,
) {
	if (!offered) return "not offered by the composer";
	if ("values" in offered) {
		const values = kind === "boolean" ? [false, true] : (domain.values ?? []);
		const lower = (value: unknown) => String(value).toLowerCase();
		const missing = values.filter(
			(value) =>
				!offered.values.includes(value) &&
				!(aliases && offered.values.some((other) => lower(other) === lower(value))),
		);
		return missing.length
			? `composer omits ${missing.map((v) => JSON.stringify(v)).join(", ")}`
			: null;
	}
	if ("maxCodePoints" in offered)
		return domain.maxLength !== undefined && offered.maxCodePoints < domain.maxLength
			? `composer allows ${offered.maxCodePoints} of ${domain.maxLength} characters`
			: null;
	if ("maxBytes" in offered)
		return domain.maxLength !== undefined && offered.maxBytes < 4 * domain.maxLength
			? `Siluet's ${offered.maxBytes}-byte envelope excludes the documented ${domain.maxLength} characters`
			: null;
	if (domain.values) {
		const missing = domain.values.filter(
			(value) => typeof value !== "number" || value < offered.minimum || value > offered.maximum,
		);
		return missing.length
			? `composer omits ${missing.map((value) => JSON.stringify(value)).join(", ")}`
			: null;
	}
	const below = domain.minimum !== undefined && offered.minimum > domain.minimum;
	const above = domain.maximum !== undefined && offered.maximum < domain.maximum;
	return below || above
		? `composer offers ${offered.minimum}–${offered.maximum} of ${domain.minimum}–${domain.maximum}`
		: null;
}

const wholeNumbers = new Set<DerivedOption["kind"]>(["count", "integer"]);

/**
 * Values that only one source accepts beyond the shared domain, each its own unknown item with
 * question 8: enum values and the tails of `minimum`, `maximum` and `maxLength`. A bound one
 * source omits leaves that source unbounded.
 */
function disputedTails(option: DerivedOption): { values: string }[] {
	const { disputed, domain } = option;
	if (!disputed) return [];
	const tails: { values: string }[] = [];
	if (domain.values) {
		const values = [
			...new Set([...(disputed.catalog.values ?? []), ...(disputed.api.values ?? [])]),
		];
		const only = values.filter((value) => !domain.values?.includes(value));
		if (only.length) tails.push({ values: range({ values: only }) });
	}
	const sides = [disputed.catalog, disputed.api];
	const wider = (key: "minimum" | "maximum" | "maxLength", pick: (...n: number[]) => number) => {
		const bounds = sides.map((side) => side[key]);
		return bounds.some((bound) => bound === undefined) ? undefined : pick(...(bounds as number[]));
	};
	const whole = wholeNumbers.has(option.kind);
	if (domain.minimum !== undefined) {
		const low = wider("minimum", Math.min);
		if (low !== domain.minimum)
			tails.push({
				values: whole
					? `${low ?? "…"}–${domain.minimum - 1}`
					: `below ${domain.minimum}${low === undefined ? "" : ` down to ${low}`}`,
			});
	}
	if (domain.maximum !== undefined) {
		const high = wider("maximum", Math.max);
		if (high !== domain.maximum)
			tails.push({
				values: whole
					? `${domain.maximum + 1}–${high ?? "…"}`
					: `above ${domain.maximum}${high === undefined ? "" : ` up to ${high}`}`,
			});
	}
	if (domain.maxLength !== undefined) {
		const longest = wider("maxLength", Math.max);
		if (longest !== domain.maxLength)
			tails.push({ values: `${domain.maxLength + 1}–${longest ?? "…"} characters` });
	}
	return tails;
}

/**
 * The composer choices of every Queue-eligible derived key that is not verified: each is
 * contract-covered through its family's verified adapter.
 */
export function contractOptions(rows: DerivedRow[]): readonly VerifiedOptions[] {
	const verified = verifiedOptions(rows);
	const poyo = queueProjection(rows)
		.rows.filter(({ key }) => !verified.some((entry) => sameKey(entry.key, key)))
		.map((queued) => ({
			key: queued.key,
			offered: queueRowOffered(queued),
			// A video row's held cells are its own items, not per-field gaps.
			...(queued.cells && { cells: queued.cells }),
		}));
	return [
		...poyo,
		...[
			...toapisQueueRows().map((row) => ({ key: row.key, offered: queueRowOffered(row) })),
			...toapisVideoOptions,
		].filter(({ key }) => !verified.some((entry) => sameKey(entry.key, key))),
	];
}

/**
 * The reasons one key of a row is pending: the row's own, then its operation's, then its output
 * reason. A key held by its frame or Save bound never reads the output reason.
 */
export const keyReasons = (row: DerivedRow, operation: string) => [
	...row.pending,
	...(row.operationPending?.[operation] ?? []),
	...(row.outputPending?.[operation] && !firstHold(holds(row, operation))
		? [row.outputPending[operation]]
		: []),
];

/** Frame-bearing options, whose items a frame-held key reports unknown with question 11. */
const frameBearing = new Set<string>(frameFields);

export const sameKey = (a: Omit<Key, "provider"> & { provider: string }, b: typeof a) =>
	a.provider === b.provider &&
	a.model === b.model &&
	a.route === b.route &&
	a.operation === b.operation;

/**
 * One creator option's obligations on one key; fixed values add none. `covered` names the
 * key's covered path: its verified composer, or the contract-covered derived composer.
 */
export function optionObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	option: DerivedOption,
	offered: Record<string, Offered> | undefined,
	slice: string,
	covered: "verified" | "contract-covered" | null = key.verified ? "verified" : null,
): CoverageItem[] {
	const base = { ...key, slice, option: option.field };
	const documented = narrowedDomain(row, option, key.operation);
	// Values held back until a later slice are one envelope item, in every key state, and leave
	// the domain the rest of the option is judged on (G10a D2).
	const { held } = option;
	const heldItems: CoverageItem[] = held
		? [
				{
					...base,
					slice: held.slice,
					values: range({ values: held.values }),
					state: "pending",
					reason: held.reason,
					envelope: true,
				},
			]
		: [];
	const domain = held
		? { ...documented, values: documented.values?.filter((value) => !held.values.includes(value)) }
		: documented;
	// A boolean narrowed to one documented value is sent fixed, and a fixed value is no choice. On
	// a video row's frame operation (G8) or reference mode (G8b), so is any listed domain
	// of one value.
	if (option.kind === "boolean" && domain.values?.length === 1) return heldItems;
	if (
		row.media === "video" &&
		(isFrameOperation(key.operation) || key.operation === "reference-to-video") &&
		domain.values?.length === 1
	)
		return heldItems;
	const disputed: CoverageItem[] = disputedTails(option).map(({ values }) => ({
		...base,
		values,
		state: "unknown",
		reason: "the catalog and the API schema disagree",
		question: 8,
	}));
	// The key's own reasons: the row's, then its operation's output reason. An option on a key
	// held by an output question is pending with it, not unknown.
	const reasons = keyReasons(row, key.operation);
	const blocked = (values: string): CoverageItem | null =>
		option.gap
			? { ...base, values, ...option.gap }
			: reasons.length
				? { ...base, values, state: "pending", reason: reasons.join("; ") }
				: null;
	if (option.kind === "count") {
		// `n: 1` is pinned. Shared counts above one are Phase 3 multi-output; a count with no
		// documented maximum is unknown, and on an operation that can queue its tail is listed gap 3
		// once the family qualifies more than one output (otherwise B).
		// Values only one source documents are unknown. An option's gap or its row's pending reasons
		// come first.
		const numbers = domain.values?.filter((value): value is number => typeof value === "number");
		const max = numbers ? Math.max(1, ...numbers) : domain.maximum;
		if (max !== undefined && max <= 1) return disputed;
		const values = `2–${max ?? "…"}`;
		const first = blocked(values);
		if (first) return [first, ...disputed];
		// Images on a covered key covers the counts it offers from 2 (multi-output image sets spec,
		// S1; the Kling series starts there, S9).
		const images = covered ? offered?.[option.field] : undefined;
		const top =
			images && "maximum" in images && images.minimum <= 2 && max !== undefined
				? Math.min(images.maximum, max)
				: 1;
		if (covered && max !== undefined && top >= 2) {
			const pendingTail: CoverageItem[] =
				top < max
					? [
							{
								...base,
								values: `${top + 1}–${max}`,
								state: "pending",
								reason: p3("multi-output and image sets"),
							},
						]
					: [];
			return [
				{
					...base,
					values: `2–${top}`,
					state: covered,
					reason: top < max ? "offered by Images" : "offered in full",
				},
				...pendingTail,
				...disputed,
			];
		}
		return [
			max === undefined
				? {
						...base,
						values,
						state: "unknown",
						reason: covered
							? noMaximumCount
							: `no documented maximum; counts above 1 are ${p3("multi-output and image sets")}`,
						question: 11,
					}
				: { ...base, values, state: "pending", reason: p3("multi-output and image sets") },
			...disputed,
		];
	}
	const items = [...disputed, ...heldItems];
	const values = range(domain);
	// A local ceiling never establishes a provider limit. Until the composer actually offers
	// the field on this operation, the omission still belongs to question 6.
	if (
		key.provider === "toapis" &&
		option.kind === "free-text" &&
		option.field !== "prompt" &&
		((row.media === "image" && !option.gap) ||
			(row.media === "video" && option.gap?.question === 6)) &&
		domain.maxLength === undefined
	) {
		const choice = offered?.[option.field];
		const available =
			covered &&
			choice &&
			(row.media === "image"
				? "maxCodePoints" in choice && choice.maxCodePoints >= imageTextEnvelope
				: "maxBytes" in choice && choice.maxBytes >= videoPromptBytes);
		items.push({
			...base,
			values,
			state: "unknown",
			reason: available ? "character limit not documented" : "free text: question 6",
			question: available ? 10 : 6,
		});
		return items;
	}
	const first = blocked(values);
	if (first) {
		items.push(first);
		return items;
	}
	// An integer with no documented maximum is unknown, as a count without one is, even when the
	// composer offers it (question 11). Listed values bound it.
	if (option.kind === "integer" && domain.maximum === undefined && !domain.values) {
		items.push({
			...base,
			values,
			state: "unknown",
			reason: "no documented maximum",
			question: 11,
		});
		return items;
	}
	if (covered) {
		// A covered option leaves its tiers documented at one size, its offered tiers of
		// undocumented size and its custom branch to their own items.
		const choice = offered?.[option.field];
		const offers = (value: unknown) =>
			!!choice && "values" in choice && choice.values.includes(value as never);
		// A tier documented at one size is covered there; the other offered sizes are question 11.
		const sizes = offered?.size;
		// A tier counts as covered only where its documented size is itself offered.
		const scoped = sizeScopedTiers(row, option, key.operation).filter(
			(tier) =>
				offers(tier.value) &&
				!!sizes &&
				"values" in sizes &&
				sizes.values.includes(tier.size as never),
		);
		for (const tier of scoped) {
			const value = JSON.stringify(tier.value);
			const others =
				sizes && "values" in sizes ? sizes.values.filter((size) => size !== tier.size) : [];
			items.push({
				...base,
				values: `${value} with size ${JSON.stringify(tier.size)}`,
				state: covered,
				reason: "documented at this size",
			});
			if (others.length)
				items.push({
					...base,
					values: `${value} with size ${others.map((size) => JSON.stringify(size)).join(", ")}`,
					state: "unknown",
					reason: `${tier.value}: output size documented only at ${tier.size}; Review states Gallery's limit`,
					question: undocumentedTiers.question,
				});
		}
		const stated = undocumentedTierValues(row, option, domain, key.operation).filter(offers);
		if (stated.length)
			items.push({
				...base,
				values: range({ values: stated }),
				state: "unknown",
				reason: undocumentedTiers.reason,
				question: undocumentedTiers.question,
			});
		// A custom range the composer offers is covered with the listed values.
		const customOffered = !!choice && "values" in choice && choice.custom === true;
		if (option.custom && !customOffered) {
			const { state, reason, question, envelope: whole } = option.custom;
			items.push({
				...base,
				values: "custom sizes",
				state,
				reason,
				...(question !== undefined && { question }),
				...(whole && { envelope: true as const }),
			});
		}
		// Names a page allows without listing them are their own item, whatever the composer offers.
		if (option.unlisted) {
			const { values: unlisted, ...state } = option.unlisted;
			items.push({ ...base, values: unlisted, ...state });
		}
		// A pair the sources dispute stays refused, and is unknown with question 8 and both quotes.
		for (const pair of option.disputedCombinations ?? [])
			items.push({
				...base,
				values: combinationLabel(pair),
				state: "unknown",
				reason: "Poyo.ai's sources disagree whether these values combine",
				question: pair.question,
				evidence: pair.quotes.join(" | "),
			});
		const split = [...scoped.map((tier) => tier.value), ...stated];
		const remaining = split.length
			? { ...domain, values: domain.values?.filter((value) => !split.includes(value)) }
			: domain;
		const listed = range(remaining);
		const gap = offerGap(
			remaining,
			choice,
			option.kind,
			row.media === "video" && frameBearing.has(option.field),
		);
		items.push(
			gap
				? {
						...base,
						values: listed,
						state: "pending",
						reason: gap,
						...(choice && "maxBytes" in choice && { envelope: true as const }),
					}
				: { ...base, values: listed, state: covered, reason: "offered in full" },
		);
		return items;
	}
	items.push({ ...base, values, state: "pending", reason: slice });
	return items;
}

/** A combination as coverage names it: `size "auto" with resolution "2K", "4K"`. */
const combinationLabel = ({
	when,
	refuses,
}: NonNullable<DerivedOption["disputedCombinations"]>[number]) =>
	[
		Object.entries(when)
			.map(([field, value]) => `${field} ${JSON.stringify(value)}`)
			.join(", "),
		Object.entries(refuses)
			.map(
				([field, values]) => `${field} ${values.map((value) => JSON.stringify(value)).join(", ")}`,
			)
			.join("; "),
	].join(" with ");

/** One item per held frame cell, named by its fields and values; an alias is listed beside its value. */
export function cellItems(
	key: Key & { verified: boolean },
	slice: string,
	cells: OfferedCells,
): CoverageItem[] {
	return cells.held.map((held) => ({
		...key,
		slice,
		option: cells.fields.join(" × "),
		values: cells.fields
			.map((field) =>
				[held.cell[field], ...(held.aliases && field in held.aliases ? [held.aliases[field]] : [])]
					.map((value) => JSON.stringify(value))
					.join(", "),
			)
			.join(" × "),
		...(held.state === "unknown"
			? { state: "unknown" as const, reason: held.reason, question: held.question }
			: {
					state: "pending" as const,
					reason: held.reason,
					...(held.envelope && { envelope: true as const }),
				}),
	}));
}

/** Character and object elements on Kling image rows, a Phase 3 input (spec, bespoke work). */
export const elementsFamily = p3("character and object elements");

/** More than 10 video references: the documented tail above Siluet's offer (G8b). */
const manyVideoReferences = p3("more than 10 video references");
/** Video and audio references, which G8b never sends. */
const mediaReferences = p3("video or audio references");
const fileReferences = q("file and webpage references (accepted types, who fetches)");

/**
 * Reference modes that also document a start frame beside their references (G8b), each
 * with the words of its catalog `image_urls` description. G8b sends no frame beside references, so
 * each is one Phase 3 item.
 */
export const framesWithReferences: Readonly<Record<string, string>> = {
	"kling-4.0": "Reference generation allows only one first frame",
	"kling-4.0-flash": "Start frame for image-to-video or reference generation.",
	...Object.fromEntries(
		["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].map((model) => [
			model,
			"In `reference-to-video`, `image_urls[0]` and `image_urls[1]` are used as optional `start_image_url` and `end_image_url` anchors",
		]),
	),
};

/**
 * A video reference key's media inputs (G8b): one count item on its reference wire, its
 * whole range while the key is pending and only its tail once covered; video and audio references
 * (Phase 3); Omni Flash's source video (Phase 3); Wan 3.0's file and webpage references (question);
 * and a start frame documented beside references (Phase 3).
 */
function referenceObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	slice: string,
	covered: "verified" | "contract-covered" | null,
): CoverageItem[] {
	const items: CoverageItem[] = [];
	const { references } = row;
	const wire =
		references?.wire ??
		(row.inputs.includes("reference_image_urls") ? "reference_image_urls" : "image_urls");
	const base = { ...key, slice, option: wire };
	if (row.disputedReferenceMax) {
		const { catalog, rest } = row.disputedReferenceMax;
		const first = Math.min(catalog, rest) + 1;
		const last = Math.max(catalog, rest);
		items.push({
			...base,
			values: first === last ? String(last) : `${first}–${last}`,
			state: "unknown",
			reason: "the catalog and the API schema disagree",
			evidence: `catalog: "maxItems": ${catalog}; REST: "maxItems": ${rest}`,
			question: 8,
		});
	}
	if (!references) items.push({ ...base, state: "pending", reason: "reference role not quoted" });
	else if (!covered) {
		const reasons = keyReasons(row, key.operation);
		items.push({
			...base,
			values: `${references.min}–${references.documentedMax ?? "…"}`,
			state: "pending",
			reason: reasons.length ? reasons.join("; ") : slice,
		});
	} else if (references.documentedMax === null)
		items.push({
			...base,
			values: `${references.max + 1}–…`,
			state: "unknown",
			reason: "Poyo.ai does not document how many references this model accepts",
			question: 11,
		});
	else if (references.documentedMax > references.max)
		items.push({
			...base,
			slice: manyVideoReferences,
			values: `${references.max + 1}–${references.documentedMax}`,
			state: "pending",
			reason: manyVideoReferences,
		});
	const input = (option: string, at: string, state: "pending" | "unknown") =>
		items.push({
			...key,
			...(option === "reference_video_urls" && covered && wanGuidance(key) && { values: "2–5" }),
			slice: at,
			option,
			state,
			reason: at,
			...(state === "unknown" && { question: at.slice(4) }),
		});
	for (const option of ["reference_video_urls", "reference_audio_urls"])
		if (row.inputs.includes(option)) input(option, mediaReferences, "pending");
	if (row.inputs.includes("video_urls"))
		input("video_urls", p3("source-video operations on Poyo.ai"), "pending");
	for (const option of ["reference_file_urls", "reference_link_urls"])
		if (row.inputs.includes(option)) input(option, fileReferences, "unknown");
	if (Object.hasOwn(framesWithReferences, row.model) && row.inputs.includes("image_urls"))
		input("image_urls", p3("frames with image references"), "pending");
	return items;
}

/** Midjourney modes share one input schema per ID, not one set of creator choices.
 * The catalog pairs iw with image_urls and task_id with index on video. The manual's
 * two input modes each allow end_image_url; only the last-frame keys take it. */
function midjourneyField(key: Key, field: string) {
	if (key.model === "midjourney" && key.operation === "text-prompt")
		return field !== "image_urls" && field !== "iw";
	if (key.model === "midjourney-video") {
		if (field === "index" || field === "task_id") return key.operation.startsWith("parent-");
		if (field === "image_urls") return key.operation.startsWith("standalone-");
		if (field === "end_image_url") return key.operation.includes("-and-");
	}
	return true;
}

/**
 * The obligations of one key's media inputs that the full contract documents (spec, "Option
 * obligations"). A reference edit counts its references once: a covered key only its tail above
 * Siluet's cap (undocumented: question 11; documented above 10: G6b), and any other key its whole
 * range, pending with its key's reasons. Kling image elements are a Phase 3 item on every key.
 */
export function inputObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	slice: string,
	covered: "verified" | "contract-covered" | null = key.verified ? "verified" : null,
	qualified: readonly string[] = qualifiedClasses(undefined, key.provider),
): CoverageItem[] {
	const items: CoverageItem[] = [];
	if (key.provider === "poyo" && slice === p3("Midjourney actions")) {
		return row.inputs
			.filter((field) => midjourneyField(key, field))
			.map((option) => ({ ...key, slice, option, state: "pending", reason: slice }));
	}
	if (
		row.media === "video" &&
		key.provider === "poyo" &&
		referenceOperations.includes(key.operation)
	)
		items.push(...referenceObligations(key, row, slice, covered));
	const { references } = row;
	// A covered series offers its references whole (S9).
	if (isKlingSet(key) && references && !covered)
		items.push({
			...key,
			slice,
			option: references.wire,
			state: "pending",
			reason: "reference-driven series await qualification",
		});
	if (references && key.operation === "reference-image-edit") {
		const base = { ...key, slice, option: references.wire };
		const { min, max, documentedMax } = references;
		if (!covered) {
			const reasons = keyReasons(row, key.operation);
			items.push({
				...base,
				values: `${min}–${documentedMax ?? "…"}`,
				state: "pending",
				reason: reasons.length ? reasons.join("; ") : slice,
			});
		} else if (documentedMax === null)
			items.push({
				...base,
				values: `${max + 1}–…`,
				state: "unknown",
				reason: "Poyo.ai does not document how many references this model accepts",
				question: 11,
			});
		else if (
			documentedMax > referenceCap &&
			(max < documentedMax || !qualified.includes(manyReferencesClass))
		)
			// The tail above Siluet's cap leaves only once the row offers it whole and a registered
			// representative qualifies the class (G6b).
			items.push({
				...base,
				values: `${referenceCap + 1}–${documentedMax}`,
				state: "pending",
				reason:
					key.provider === "toapis"
						? "G10b: more than 10 references"
						: "G6b: more than 10 references",
			});
	}
	// A second-role reference input on an image edit, such as Ideogram's reference_image_urls, is
	// documented, and leaves only once a role note binds it on the row and a registered
	// representative qualifies its class (G6b).
	if (
		row.media === "image" &&
		key.operation === "reference-image-edit" &&
		row.inputs.includes("reference_image_urls") &&
		!(row.guides && covered && qualified.includes(secondRoleClass))
	)
		items.push({
			...key,
			slice: "G6b",
			option: "reference_image_urls",
			state: "pending",
			reason: "class not yet qualified: second-role reference",
		});
	const excluded = excludedOn(row, key.operation);
	for (const input of row.inputs.filter(
		(name) => /^(kling_)?elements$/.test(name) && !excluded.has(name),
	))
		items.push({ ...key, slice, option: input, state: "pending", reason: elementsFamily });
	return items;
}

/**
 * The item a ToAPIs page's verdict gives one key: provider-unsupported with the page's line as
 * evidence, unknown with its question, or pending with what its slice still needs. A verdict
 * without its line and quote carries no evidence, so it blocks the tag.
 */
function verdictItem(key: Key, slice: string, page: ToapisPage): CoverageItem | undefined {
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

function evidenceText({ source, excerpts }: KlingOperationEvidence) {
	return [
		`${source.url} (sha256 ${source.sha256}), observed ${source.observedOn}`,
		...excerpts.map(({ line, quote }) => `line ${line}: "${quote}"`),
	].join("; ");
}

function klingVerdictItem(
	key: Key,
	slice: string,
	records: readonly KlingOperationEvidence[],
): CoverageItem | undefined {
	const verdict = records.find((record) => sameKey(record.key, key));
	if (!verdict || verdict.state === "alias") return undefined;
	const reason =
		verdict.state === "pending"
			? `${slice}; ${verdict.reason}`
			: `For ordinary frame generation, ${verdict.reason}`;
	return { ...key, slice, state: verdict.state, reason, evidence: evidenceText(verdict) };
}

/** Every reviewed verdict binds a ledger operation, or an alias of a canonical ledger operation. */
function operationAliases(
	keys: ReturnType<typeof expandKeys>,
	records: readonly KlingOperationEvidence[],
) {
	return records.flatMap((record) => {
		const { key } = record;
		const expanded = keys.find((candidate) => sameKey(candidate, key));
		if (record.state !== "alias") {
			if (!expanded || expanded.verified)
				throw new Error(`Invalid Kling verdict for ${key.model} ${key.operation}.`);
			return [];
		}
		if (expanded || !keys.some((candidate) => sameKey(candidate, record.target)))
			throw new Error(`Invalid Kling alias for ${key.model} ${key.operation}.`);
		return [record];
	});
}

/** The six kinds of tag-blocking item (docs-first rule). */
export const tagKinds = ["A", "B", "B-local", "C", "D", "E"] as const;
export type TagKind = (typeof tagKinds)[number];

/**
 * One tag-blocking item: a Blocking operation (A), a family's untested class (B) or local-file kind
 * (B-local), an operation that can queue but whose composer is incomplete (C) or whose output
 * Gallery cannot save yet (D), or one coverage item a guard catches (E).
 */
export type TagItem = {
	kind: TagKind;
	family: string;
	reason: string;
	key?: Key;
	/** The class or local-file kind of a B or B-local item. */
	class?: string;
};

/** The closed categories of listed gaps. A listed gap never blocks, and the release notes name it. */
export const listedCategories = {
	1: "image operations whose docs don't state their output count",
	2: "facts an approved check could not settle, including reviewed pages with no status route",
	3: "single values left out because no bound is documented",
} as const;
export type ListedGap = {
	category: keyof typeof listedCategories;
	key: Key;
	reason: string;
	evidence?: string;
};

const providerNames = { poyo: "Poyo.ai", toapis: "ToAPIs" } as const;

/** Each documented row's media, by provider, exact ID and route. */
const rowMedia = new Map(
	(Object.keys(ledger.providers) as Provider[]).flatMap((provider) =>
		(ledger.providers[provider].rows as Row[]).flatMap((row) =>
			row.ids.map((model) => [`${provider} ${model} ${row.route}`, row.media] as const),
		),
	),
);

/** A key's D2 contract family, named by its provider and media. */
const familyOf = (key: Key) =>
	`${providerNames[key.provider]} ${rowMedia.get(`${key.provider} ${key.model} ${key.route}`)}`;

/** Seedance 2.5's generation/edit and Mini's public reference inputs. */
const toapisVideoClasses = [
	"prompt",
	// G11a Wan 3.0 negative prompt on Standard (toapis-wan30-d2.qualification.test.ts and toapis-wan30.spec.ts).
	"free text",
	"enum",
	"integer",
	"boolean",
	"frames",
	"source video",
	"image references",
	"reference video",
	// G11c Mini public image-and-audio reference. Local WAV stays a B-local item.
	"reference audio",
	// G11b Mini Starting frame. The D2 and built-app mini-local-frame tests exercise both formats.
	"local frames",
];

/**
 * The classes the docs-first rule names beyond today's qualified ones. With each family's
 * registry, the list of classes is closed.
 */
export const untestedClasses = {
	outputs: multipleOutputsClass,
	referenceVideo: "reference video",
	referenceAudio: "reference audio",
	sourceVideo: "source video",
	elements: "elements",
	framesBesideReferences: "frames beside references",
	number: "number",
	freeText: "free text",
	oneOf: "oneOf",
	anyOf: "anyOf",
	nested: "nested object",
} as const;

/**
 * The local-file kinds each family needs for v0.1.0 (B-local), named as in the qualification
 * registries. D11 defers local single-frame GIF for the ToAPIs image family.
 */
const localKinds: Readonly<Record<string, readonly string[]>> = {
	// The pinned bria-rmbg-3.0 image_urls schema accepts WebP and GIF as inputs.
	"Poyo.ai image": ["local WebP", "local GIF"],
	"Poyo.ai video": ["local frames", "local reference images"],
	"ToAPIs image": ["local WebP"],
	"ToAPIs video": [
		"local frames",
		"local audio (WAV)",
		"local source video (MP4)",
		"local reference video (MP4)",
	],
};

/** The classes one family's registry qualifies; `image` is Poyo.ai image's, which tests replace. */
function familyClasses(family: string, image: readonly string[], toapisImage: readonly string[]) {
	if (family === "Poyo.ai image") return image;
	if (family === "Poyo.ai video") return videoQualifiedClasses();
	if (family === "ToAPIs image") return toapisImage;
	return family === "ToAPIs video" ? toapisVideoClasses : [];
}

/** Classify held and omitted cells against Gallery limits, including input-following tiers and
 * automatic ratios. A documented text-mode auto ratio is evaluated at 16:9. */
export function cellKind(key: Key, held: HeldCell): "C" | "D" {
	if (held.state === "pending" && (held.envelope || held.reason === codecReason)) return "D";
	const { resolution } = held.cell;
	const rawRatio = cellRatio(held.cell);
	const tier =
		typeof resolution === "string" ? resolution.toLowerCase() : idTier(key.model)?.toLowerCase();
	if (tier === undefined) return "C";
	const c1 = key.provider === "poyo" ? firstFrameFramingFor(key.model, key.operation) : undefined;
	if (c1?.source && !firstFrameShape(c1, tier)) return "D";
	if (followingRecord(key.model, key.operation) && statedShape(tier) === null) return "D";
	if (rawRatio === undefined) return "C";
	let ratio = String(rawRatio);
	if (
		ratio.toLowerCase() === "auto" &&
		key.operation === "text-to-video" &&
		// The notes quote Poyo.ai's pages; a ToAPIs key with the same model ID reads its own.
		key.provider === "poyo" &&
		textAutoNotes.some((note) => note.model === key.model)
	)
		ratio = "16:9";
	if (["auto", "adaptive"].includes(ratio.toLowerCase()) && statedShape(tier) === null) return "D";
	if (
		areaTiers.some(
			(area) =>
				area.model === key.model && area.tier.toLowerCase() === tier && area.ratios.includes(ratio),
		)
	)
		return "D";
	const frame = labelFrame(tier, ratio);
	return frame && !fitsLabelFrame(frame) ? "D" : "C";
}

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
	if (
		item.reason === "G6b: more than 10 references" ||
		item.reason === "G10b: more than 10 references"
	)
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
		return missing.length ? { kind: "B", classes: missing } : { kind: "C" };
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

/**
 * The page that decides a key's verdict: a ToAPIs key reads its pages and retired pages, a Poyo.ai
 * key its retired docs pages, and any other provider none.
 */
export function retiredPageFor(
	key: { readonly provider: string; readonly model: string },
	pages: Readonly<Record<Provider, ReadonlyMap<string, ToapisPage>>>,
) {
	return Object.hasOwn(pages, key.provider)
		? pages[key.provider as Provider].get(key.model)
		: undefined;
}

export function coverage({
	rows = deriveRows(),
	offered = verifiedOptions(rows),
	contract = contractOptions(rows),
	qualified = qualifiedClasses(),
	toapisQualified = qualifiedClasses(undefined, "toapis"),
	pages = toapisPages,
	retired = retiredVideoPages,
	retiredPoyo = retiredPoyoVideoPages,
	toapis = [...toapisRows(), ...toapisVideoCoverageRows()],
	klingEvidence = klingOperationEvidence,
}: {
	/** Reviewed Kling verdicts. */
	klingEvidence?: readonly KlingOperationEvidence[];
	rows?: DerivedRow[];
	/** The image family's qualified classes; tests stand in for a registration. */
	qualified?: readonly string[];
	toapisQualified?: readonly string[];
	offered?: readonly VerifiedOptions[];
	contract?: readonly VerifiedOptions[];
	/** The ToAPIs pages whose key verdicts settle their keys (G10a). */
	pages?: readonly ToapisPage[];
	/** The ToAPIs video pages whose retired IDs' keys are provider unsupported (G11a). */
	retired?: readonly ToapisPage[];
	/** The Poyo.ai docs pages whose retired IDs' keys are provider unsupported. */
	retiredPoyo?: readonly ToapisPage[];
	/** Typed ToAPIs image and video operations. */
	toapis?: readonly DerivedRow[];
} = {}) {
	assertKlingInventoryPins();
	const evidenceProblems = klingEvidenceSetProblems(klingEvidence);
	if (evidenceProblems.length)
		throw new Error(evidenceProblems.map(({ detail }) => detail).join("; "));
	const derived = new Map(rows.map((row) => [`poyo ${row.model}`, row]));
	for (const row of toapis)
		for (const operation of row.operations) derived.set(`toapis ${row.model} ${operation}`, row);
	const pageOf = new Map(
		[...pages, ...retired].flatMap((page) => page.models.map((model) => [model, page])),
	);
	const poyoPageOf = new Map(
		retiredPoyo.flatMap((page) => page.models.map((model) => [model, page])),
	);
	const items: CoverageItem[] = [];
	const tag: TagItem[] = [];
	const listed: ListedGap[] = [];
	const untested = new Map<string, TagItem>();
	const keys = expandKeys();
	const aliases = operationAliases(keys, klingEvidence);
	for (const expanded of keys) {
		const row =
			expanded.provider === "toapis"
				? derived.get(`toapis ${expanded.model} ${expanded.operation}`)
				: derived.get(`poyo ${expanded.model}`);
		// A verified ToAPIs key whose count note is stale is Review-only until a review rebinds it.
		const key = row?.countHeld ? { ...expanded, verified: false } : expanded;
		const slice = assignment(key, row?.d4.d4);
		const page = retiredPageFor(key, { toapis: pageOf, poyo: poyoPageOf });
		const verdict =
			klingVerdictItem(key, slice, klingEvidence) ??
			(page && !key.verified && verdictItem(key, slice, page));
		// A count-held row has no covered path, whichever contract options were passed in (G11a).
		const eligible =
			key.verified || verdict || row?.countHeld
				? undefined
				: contract.find((entry) => sameKey(entry.key, key));
		const start = items.length;
		// Each held cell's kind (C or D), by its item.
		const cellKinds = new Map<CoverageItem, "C" | "D">();
		// A G7 key left Review-only only by its frame, Save or output hold is unknown with question 11.
		const held = row && !key.verified && !eligible ? holds(row, key.operation) : {};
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
		if (verdict) items.push(verdict);
		else if (withoutPath)
			items.push({
				...key,
				slice: holdSlice as string,
				state: "unknown",
				reason: hold,
				question: 11,
			});
		else if (key.verified)
			items.push({ ...key, slice, state: "verified", reason: "shipped operation" });
		else if (eligible)
			items.push({
				...key,
				slice,
				state: "contract-covered",
				reason: "Queue-eligible through the family's verified adapter",
			});
		else if (slice.startsWith("Q ·"))
			items.push({ ...key, slice, state: "unknown", reason: slice, question: slice.slice(4) });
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
				...(row ? keyReasons(row, key.operation) : heldTextFact(key)),
			];
			items.push(
				output && /: question 9$/.test(output)
					? { ...key, slice, state: "unknown", reason: output, question: 9 }
					: {
							...key,
							slice,
							state: "pending",
							reason: reasons.length ? `${slice}; ${reasons.join("; ")}` : slice,
						},
			);
		}
		if (row && !verdict) {
			const choices = (eligible ? [eligible] : offered).find(
				(entry) =>
					entry.key.provider === key.provider &&
					entry.key.model === key.model &&
					entry.key.operation === key.operation,
			)?.offered;
			const covered = key.verified ? "verified" : eligible ? "contract-covered" : null;
			// A field a reviewed exclusion removes from this operation is not one of its options.
			const excluded = excludedOn(row, key.operation);
			// A covered key with frame cells names each documented combination it does not offer by
			// the cell, so its frame fields carry no per-field gap item.
			const cells = (eligible ? [eligible] : offered).find((entry) =>
				sameKey(entry.key, key),
			)?.cells;
			const celled = covered && cells && !keyReasons(row, key.operation).length ? cells : undefined;
			const representative = key.verified
				? (row.media === "video" ? videoVerifiedOperations : imageVerifiedOperations).find(
						(entry) => sameKey(entry.key, key),
					)
				: undefined;
			for (const option of row.options.filter(({ field }) => !excluded.has(field))) {
				if (
					key.provider === "poyo" &&
					slice === p3("Midjourney actions") &&
					!midjourneyField(key, option.field)
				)
					continue;
				// An edit verified for local WebP doesn't verify a new free-text field. Only
				// the representative for that class verifies it; siblings inherit the contract.
				const name = optionClass(option);
				const optionCoverage =
					representative &&
					(representative.classOptionsOnly || name === untestedClasses.freeText) &&
					!representative.classes.includes(name)
						? "contract-covered"
						: covered;
				const made = optionObligations(key, row, option, choices, slice, optionCoverage).filter(
					(item) =>
						!celled?.fields.includes(option.field) ||
						item.state === "verified" ||
						item.state === "contract-covered",
				);
				// A frame-held key's frame-bearing items have no path either (question 11), under the frame
				// slice and sentence even where an output hold is read first (G8b).
				items.push(
					...(withoutPath && held.frame && frameBearing.has(option.field)
						? made.map(
								(item): CoverageItem =>
									item.state === "unknown"
										? item
										: {
												...item,
												slice: q("documented frame size"),
												state: "unknown",
												reason: holdSentences.frame,
												question: 11,
											},
							)
						: made),
				);
			}
			items.push(
				...inputObligations(
					key,
					row,
					slice,
					covered,
					key.provider === "poyo" ? qualified : toapisQualified,
				),
			);
			// Each held cell is one item, and so is each documented cell the composer leaves out.
			if (celled) {
				const cellItem = (held: HeldCell) => {
					const [item] = cellItems(key, slice, { ...celled, held: [held] });
					cellKinds.set(item, cellKind(key, held));
					items.push(item);
				};
				for (const held of celled.held) cellItem(held);
				// C2 lifts one of 54 duration/audio combinations. The other 53
				// remain one codec obligation on that cell, even with 1080p offered.
				if (
					sameKey(key, c2Key) &&
					celled.offered.some(
						(cell) =>
							cell.resolution === c2Options.resolution &&
							cell.aspect_ratio === c2Options.aspect_ratio,
					)
				) {
					const frame = { ...key, slice, option: celled.fields.join(" × ") };
					const pending: CoverageItem = {
						...frame,
						values: '"16:9" × "1080p" × (4 s with audio on or 5–30 s with audio off or on)',
						state: "pending",
						reason: codecReason,
					};
					cellKinds.set(pending, "D");
					items.push(pending, {
						...frame,
						values: '"16:9" × "1080p" × 4 s with audio off',
						state: "contract-covered",
						reason: "C2 Main 10 BT.709 SDR",
					});
				}
				const named = [...celled.offered, ...celled.held.map((held) => held.cell)];
				// A tier sent on another wire, such as Kling's `mode`, is no frame-bearing field: it joins
				// the documented grid with its own documented values, so each of its cells is named too.
				const documented = frameCells(row, key.operation);
				let grid = documented.cells.map(({ cell }) => cell);
				const fields = [...documented.fields];
				// A frame field the composer's cells leave out because the row sends one value, such as
				// Kling 4.0's `dynamic_range: "sdr"`, keeps only that value's cells; the option's held
				// values (`hdr`) are counted once, as that option's own items. It projects only while
				// Queue's actual offer is that same single value.
				for (const field of documented.fields.filter((name) => !celled.fields.includes(name))) {
					const option = row.options.find((candidate) => candidate.field === field);
					const sent = option?.domain.values?.filter(
						(value) => !option.held?.values.includes(value),
					);
					const offer = choices?.[field];
					const actual = offer && "values" in offer ? offer.values : undefined;
					if (sent?.length !== 1 || actual?.length !== 1 || actual[0] !== sent[0]) continue;
					grid = grid
						.filter((cell) => cell[field] === sent[0])
						.map(({ [field]: _, ...rest }) => rest);
					fields.splice(fields.indexOf(field), 1);
				}
				for (const field of celled.fields.filter((name) => !fields.includes(name))) {
					const values = row.options.find((option) => option.field === field)?.domain.values;
					if (!values?.length) continue;
					fields.push(field);
					grid = grid.flatMap((cell) =>
						values.map((value) => ({ ...cell, [field]: value as string | number | boolean })),
					);
				}
				for (const cell of grid)
					if (!named.some((other) => sameCell(fields, other, cell)))
						cellItem({ cell, state: "pending", reason: "not offered by the composer" });
			}
		} else if (key.verified)
			items.push({
				...key,
				slice,
				option: "*",
				state: "pending",
				reason: "page options not yet typed in a descriptor",
			});
		// The operation's tag items (docs-first rule): every item a guard catches, then its own state.
		const own = items.slice(start);
		const family = familyOf(key);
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
		const qualifies = (name: string) =>
			familyClasses(family, qualified, toapisQualified).includes(name);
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
		for (const kind of ["C", "D"] as const) {
			const reason = found[kind];
			if (reason) tag.push({ kind, family, key, reason });
		}
	}
	tag.push(...untested.values());
	for (const [family, kinds] of Object.entries(localKinds))
		for (const name of kinds)
			if (!familyClasses(family, qualified, toapisQualified).includes(name))
				tag.push({
					kind: "B-local",
					family,
					class: name,
					reason: "local-file kind not yet qualified",
				});
	return { items, tag, listed, aliases, ...tally(tag) };
}

/** The tag-blocking count: the sum of the six kinds. */
export function tally(tag: readonly TagItem[]) {
	const blocking = Object.fromEntries(tagKinds.map((kind) => [kind, 0])) as Record<TagKind, number>;
	for (const item of tag) blocking[item.kind]++;
	return { blocking, tagBlocking: tag.length };
}

/** Order by UTF-16 code unit, independent of the host's locale. */
export const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const count = (items: readonly CoverageItem[], test: (item: CoverageItem) => boolean) =>
	items.filter(test).length;

/** Names each family's B and B-local items: `Poyo.ai image: more than one output, oneOf`. */
const byFamily = (tag: readonly TagItem[]) => {
	if (!tag.length) return "none";
	const families = new Map<string, string[]>();
	for (const item of tag)
		families.set(item.family, [...(families.get(item.family) ?? []), item.class as string]);
	return [...families].map(([family, names]) => `${family}: ${names.join(", ")}`).join("; ");
};

export function summary({
	items,
	tag,
	listed,
}: {
	items: readonly CoverageItem[];
	tag: readonly TagItem[];
	listed: readonly ListedGap[];
}) {
	const keys = items.filter((item) => item.option === undefined);
	const options = items.filter((item) => item.option !== undefined && item.option !== "*");
	const placeholders = items.filter((item) => item.option === "*");
	const byProvider = (provider: Provider) => keys.filter((key) => key.provider === provider);
	const verified = (list: CoverageItem[]) => count(list, ({ state }) => state === "verified");
	const engine = count(keys, (key) => /^G\d/.test(key.slice));
	const phase3 = count(keys, (key) => key.slice.startsWith("P3"));
	const questions = count(keys, (key) => key.slice.startsWith("Q"));
	const { blocking, tagBlocking } = tally(tag);
	const states = (list: CoverageItem[]) =>
		coverageStates
			.map((state) => `${state} ${count(list, (item) => item.state === state)}`)
			.join(", ");
	const gaps = Object.entries(listedCategories).map(
		([category, label]) =>
			`${label} ${listed.filter((gap) => gap.category === Number(category)).length}`,
	);
	return [
		`Expanded keys: ${keys.length}, of which Poyo.ai ${byProvider("poyo").length} (${verified(byProvider("poyo"))} verified) and ToAPIs ${byProvider("toapis").length} (${verified(byProvider("toapis"))} verified). Engine slices hold ${engine}, Phase 3 ${phase3} and evidence questions ${questions}. Aliases add no keys. Midjourney \`imagine\` counts on its primary route. The two reviewed ToAPIs Kling image-reference aliases count under first-frame generation. \`catalog:coverage\` names each pending key's reason.`,
		"",
		`Keys: ${states(keys)}. Option obligations of the derived Poyo.ai rows and the typed ToAPIs rows: ${options.length} (Poyo.ai ${count(options, (item) => item.provider === "poyo")}, ToAPIs ${count(options, (item) => item.provider === "toapis")}); ${states(options)}. Fixed values (the D4 \`false\`, a pinned \`n: 1\`, a fixed sentinel) add none.`,
		"",
		...(placeholders.length
			? [
					`Verified operations awaiting typed page options each count as an incomplete composer (C). Pending placeholders: ${placeholders.length}.`,
					"",
				]
			: []),
		`**Tag-blocking count: ${tagBlocking}.** It counts operations, not options: Blocking operations (A) ${blocking.A}; untested classes (B) ${blocking.B}; local-file kinds (B-local) ${blocking["B-local"]}; operations that can queue with an incomplete composer (C) ${blocking.C}; operations that can queue with output Gallery cannot save yet (D) ${blocking.D}; items a guard catches (E) ${blocking.E}.`,
		"",
		`Untested classes: ${byFamily(tag.filter((item) => item.kind === "B"))}. Local-file kinds: ${byFamily(tag.filter((item) => item.kind === "B-local"))}.`,
		"",
		`Listed gaps, which never block: ${gaps.join("; ")}.`,
		"",
		"**D11 deferral for v0.1.0.** Local single-frame GIF input on ToAPIs image models remains unqualified. [Decision and release note](decisions.md#toapis-image-gif-in-v010)",
	].join("\n");
}

function operationsTable(items: readonly CoverageItem[]) {
	const groups = new Map<
		string,
		{ reason: string; provider: Provider; operation: string; keys: number; verified: number }
	>();
	for (const item of items) {
		if (item.option !== undefined) continue;
		const label = item.slice;
		const id = `${label}\n${item.provider}\n${item.operation}`;
		const group = groups.get(id) ?? {
			reason: label,
			provider: item.provider,
			operation: item.operation,
			keys: 0,
			verified: 0,
		};
		group.keys++;
		if (item.state === "verified") group.verified++;
		groups.set(id, group);
	}
	const names = { poyo: "Poyo.ai", toapis: "ToAPIs" };
	// Engine slices in slice order, then evidence questions, then Phase 3 by family.
	const rank = (label: string) => {
		const slice = /^G(\d+)([a-z]?)/.exec(label);
		if (slice) return Number(slice[1]) + (slice[2] ? (slice[2].charCodeAt(0) - 96) / 10 : 0);
		return label.startsWith("Q") ? 100 : 200;
	};
	const ordered = [...groups.values()].sort(
		(a, b) =>
			rank(a.reason) - rank(b.reason) ||
			(rank(a.reason) < 100 ? 0 : byCodeUnit(a.reason, b.reason)) ||
			(a.provider === b.provider ? 0 : a.provider === "poyo" ? -1 : 1) ||
			b.keys - a.keys ||
			byCodeUnit(a.operation, b.operation),
	);
	return [
		"| Assigned to | Provider | Operation | Keys | Verified |",
		"| --- | --- | --- | ---: | ---: |",
		...ordered.map(
			(row) =>
				`| ${row.reason} | ${names[row.provider]} | \`${row.operation}\` | ${row.keys} | ${row.verified || ""} |`,
		),
	].join("\n");
}

/** G11b frame slots are reported separately from the family-level B-local qualification. */
export function toapisFrameAdmissions(items: readonly CoverageItem[]) {
	return items.flatMap((item) => {
		if (
			item.option !== undefined ||
			item.provider !== "toapis" ||
			!isFrameOperation(item.operation)
		)
			return [];
		const { provider, model, route, operation, state } = item;
		const key = { provider, model, route, operation };
		const row = toapisVideoRows.find((candidate) => sameKey(candidate.key, key));
		const local = row && "localFrames" in row && row.localFrames;
		const followOn = sameKey(key, {
			...miniLocalFrameKey,
			operation: "first-and-last-frame-to-video",
		});
		const links = state === "verified" || state === "contract-covered" ? "Queue" : state;
		return operationRoles[operation].map((slot) => ({
			...key,
			slot,
			links,
			files: local ? "Queue (JPEG or PNG)" : followOn ? "Held (follow-on)" : "Held",
		}));
	});
}

function toapisFrameAdmissionsTable(items: readonly CoverageItem[]) {
	return [
		"| Model | Route | Operation | Slot | Public link | Local file |",
		"| --- | --- | --- | --- | --- | --- |",
		...toapisFrameAdmissions(items).map(
			({ model, route, operation, slot, links, files }) =>
				`| \`${model}\` | \`${route}\` | \`${operation}\` | ${slot === "start" ? "Starting frame" : "Ending frame"} | ${links} | ${files} |`,
		),
	].join("\n");
}

/** Each row's option gaps, one line per provider and ID: both providers may list one ID. */
function optionGaps(items: readonly CoverageItem[]) {
	const byModel = new Map<string, Map<string, Set<string>>>();
	for (const item of items) {
		if (
			item.option === undefined ||
			item.option === "*" ||
			item.state === "verified" ||
			item.state === "contract-covered"
		)
			continue;
		if (item.state === "pending" && item.reason === item.slice) continue;
		const id = `${item.provider} ${item.model}`;
		const reasons = byModel.get(id) ?? new Map<string, Set<string>>();
		const reason =
			item.state === "unknown" ? `question ${item.question}: ${item.reason}` : item.reason;
		reasons.set(reason, (reasons.get(reason) ?? new Set()).add(`\`${item.option}\``));
		byModel.set(id, reasons);
	}
	const label = (id: string) => {
		const [provider, model] = id.split(" ");
		return `${providerNames[provider as Provider]} \`${model}\``;
	};
	return [
		"| ID | Options beyond the row's slice |",
		"| --- | --- |",
		...[...byModel.entries()]
			.sort(([a], [b]) => byCodeUnit(a, b))
			.map(
				([id, reasons]) =>
					`| ${label(id)} | ${[...reasons.entries()]
						.map(
							([reason, fields]) => `${[...fields].join(", ")}: ${reason.replaceAll("|", "\\|")}`,
						)
						.join("; ")} |`,
			),
	].join("\n");
}

/** The rows whose prompt or free text states no limit, by provider: one ID may be on both. */
function promptLimits(items: readonly CoverageItem[]) {
	const silent = items.filter((item) => item.question === 10);
	const rows = new Map<string, Set<string>>();
	for (const item of silent) {
		const media = (ledger.providers[item.provider].rows as Row[]).find((row) =>
			row.ids.includes(item.model),
		)?.media;
		const envelope = media === "video" ? "4,000 UTF-8 bytes" : "5,000 code points";
		const id = `${providerNames[item.provider]}\n${envelope}\n${item.option}`;
		rows.set(id, (rows.get(id) ?? new Set()).add(item.model));
	}
	return [
		"| Provider | Envelope | IDs | Field |",
		"| --- | --- | --- | --- |",
		...[...rows.entries()].map(([id, models]) => {
			const [provider, envelope, field] = id.split("\n");
			const sorted = [...models].sort(byCodeUnit).map((model) => `\`${model}\``);
			return `| ${provider} | ${envelope} | ${sorted.join(", ")} | \`${field}\` |`;
		}),
	].join("\n");
}

/** Each combination Poyo.ai's sources dispute, refused and unknown under question 8, with its quotes. */
function disputedCombinations(items: readonly CoverageItem[]) {
	const pairs = items.filter(
		(item) => item.question === 8 && item.state === "unknown" && item.values?.includes(" with "),
	);
	return [
		"| ID | Operation | Refused pair | Quotes |",
		"| --- | --- | --- | --- |",
		...pairs.map(
			(item) =>
				`| \`${item.model}\` | \`${item.operation}\` | ${item.values?.replaceAll("|", "\\|")} | ${(item.evidence ?? "").replaceAll("|", "<br>")} |`,
		),
	].join("\n");
}

/** Listed gap 3: each value an operation that can queue leaves out because no bound is documented. */
function valueGaps(listed: readonly ListedGap[]) {
	return [
		"| Provider | ID | Operation | Left out |",
		"| --- | --- | --- | --- |",
		...listed
			.filter(({ category }) => category === 3)
			.map(
				({ key, reason }) =>
					`| ${providerNames[key.provider]} | \`${key.model}\` | \`${key.operation}\` | ${reason.replaceAll("|", "\\|")} |`,
			),
	].join("\n");
}

/** Each key a provider's own page shows it does not support, with that evidence (S:418). */
function unsupportedPairs(
	items: readonly CoverageItem[],
	aliases: ReturnType<typeof operationAliases>,
) {
	const pairs = items.filter((item) => item.option === undefined && item.state === "unsupported");
	return [
		"| Provider | ID | Operation | Reason | Evidence |",
		"| --- | --- | --- | --- | --- |",
		...pairs.map(
			(item) =>
				`| ${providerNames[item.provider]} | \`${item.model}\` | \`${item.operation}\` | ${item.reason.replaceAll("|", "\\|")} | ${(item.evidence ?? "none").replaceAll("|", "\\|")} |`,
		),
		"",
		"## Operation aliases",
		"",
		"Each alias records a documented input form under the inventory key for its canonical operation.",
		"",
		"| Provider | ID | Route | Alias | Canonical operation | Evidence |",
		"| --- | --- | --- | --- | --- | --- |",
		...aliases.map(
			(record) =>
				`| ${providerNames[record.key.provider]} | \`${record.key.model}\` | \`${record.key.route}\` | \`${record.key.operation}\` | ${providerNames[record.target.provider]} \`${record.target.model}\` \`${record.target.route}\` \`${record.target.operation}\` | ${evidenceText(record).replaceAll("|", "\\|")} |`,
		),
	].join("\n");
}

/** Other admitted Poyo image-reference keys use the G8b all-link request. */
export function poyoLinkOnlyVideoReferences(items: readonly CoverageItem[]) {
	return items
		.filter(
			(item) =>
				item.provider === "poyo" &&
				item.model !== "h3-max" &&
				item.operation === "reference-to-video" &&
				item.option === undefined &&
				(item.state === "contract-covered" || item.state === "verified"),
		)
		.map(({ model }) => model)
		.sort(byCodeUnit);
}

export const inventoryPath = new URL("../../docs/catalog-engine-inventory.md", import.meta.url);

/** The inventory with each generated section replaced by its current output. */
export function renderInventory(current: string, result = coverage()) {
	const { items, aliases, listed } = result;
	const sections: Record<string, string> = {
		summary: summary(result),
		operations: operationsTable(items),
		"reference-formats": referenceFormats(items),
		"toapis-frame-admissions": toapisFrameAdmissionsTable(items),
		"option-gaps": optionGaps(items),
		"prompt-limits": promptLimits(items),
		"disputed-combinations": disputedCombinations(items),
		"value-gaps": valueGaps(listed),
		"unsupported-pairs": unsupportedPairs(items, aliases),
		"link-only-video-references": poyoLinkOnlyVideoReferences(items)
			.map((model) => `- \`${model}\``)
			.join("\n"),
	};
	return current.replace(
		/(<!-- catalog:coverage (\S+) -->\n)[\s\S]*?(\n<!-- \/catalog:coverage -->)/g,
		(_match, open: string, name: string, close: string) => {
			const section = sections[name];
			if (section === undefined) throw new Error(`Unknown inventory section ${name}.`);
			return `${open}${section}${close}`;
		},
	);
}

if (import.meta.main) {
	const result = coverage();
	console.log(summary(result));
	console.table({ poyo: catalogCoverage("poyo"), toapis: catalogCoverage("toapis") });
	if (process.argv.includes("--write")) {
		const current = readFileSync(inventoryPath, "utf8");
		writeFileSync(inventoryPath, renderInventory(current, result));
	}
}
