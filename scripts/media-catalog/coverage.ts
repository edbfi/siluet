// bun run catalog:coverage: expands every documented ledger key and every creator option of
// the derived Poyo.ai rows, gives each exactly one state and prints the tag-blocking count.
// `--write` regenerates the generated sections of docs/catalog-engine-inventory.md.
import { readFileSync, writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { referenceCap } from "../../src/lib/shared/image-studio/references";
import {
	manyReferencesClass,
	qualifiedClasses,
	secondRoleClass,
} from "../../src/lib/shared/media-catalog/eligibility";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { undocumentedTiers } from "../../src/lib/shared/media-catalog/rules";
import type { ToapisPage } from "../../src/lib/shared/media-catalog/toapis/descriptor";
import { toapisPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { type OfferedCells, sameCell } from "../../src/lib/shared/video-studio/cells";
import { referenceOperations } from "../../src/lib/shared/video-studio/poyo-references";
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
import { toapisQueueRows, toapisRows } from "./toapis-derive";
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
		...toapisQueueRows()
			.filter((row) => !verified.some((entry) => sameKey(entry.key, row.key)))
			.map((row) => ({ key: row.key, offered: queueRowOffered(row) })),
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
const frameBearing = new Set(["resolution", "aspect_ratio", "dynamic_range"]);

const sameKey = (a: Omit<Key, "provider"> & { provider: string }, b: typeof a) =>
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
	if (option.kind === "boolean" && domain.values?.length === 1) return [];
	if (
		row.media === "video" &&
		(isFrameOperation(key.operation) || key.operation === "reference-to-video") &&
		domain.values?.length === 1
	)
		return [];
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
		// documented maximum is unknown, and values only one source documents are unknown. An
		// option's gap or its row's pending reasons come first.
		const numbers = domain.values?.filter((value): value is number => typeof value === "number");
		const max = numbers ? Math.max(1, ...numbers) : domain.maximum;
		if (max !== undefined && max <= 1) return disputed;
		const values = `2–${max ?? "…"}`;
		const first = blocked(values);
		if (first) return [first, ...disputed];
		return [
			max === undefined
				? {
						...base,
						values,
						state: "unknown",
						reason: `no documented maximum; counts above 1 are ${p3("multi-output and image sets")}`,
						question: 11,
					}
				: { ...base, values, state: "pending", reason: p3("multi-output and image sets") },
			...disputed,
		];
	}
	const items = [...disputed, ...heldItems];
	const values = range(domain);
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
	if (row.media === "video" && referenceOperations.includes(key.operation))
		items.push(...referenceObligations(key, row, slice, covered));
	const { references } = row;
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
			reason: "provider-unsupported: ToAPIs retired the ID",
			...(verdict.line !== undefined &&
				verdict.quote !== undefined && {
					evidence: `${page.url}.md (sha256 ${page.markdownSha256}) line ${verdict.line}, observed ${verdict.observedOn}: "${verdict.quote}"`,
				}),
		};
	if (verdict.state === "unknown")
		return {
			...key,
			slice: typeof verdict.question === "string" ? q(verdict.question) : slice,
			state: "unknown",
			reason: verdict.reason,
			question: verdict.question,
		};
	return { ...key, slice, state: "pending", reason: `${slice}; ${verdict.reason}` };
}

export function coverage({
	rows = deriveRows(),
	offered = verifiedOptions(rows),
	contract = contractOptions(rows),
	qualified = qualifiedClasses(),
	toapisQualified = qualifiedClasses(undefined, "toapis"),
	pages = toapisPages,
	toapis = toapisRows(),
}: {
	rows?: DerivedRow[];
	/** The image family's qualified classes; tests stand in for a registration. */
	qualified?: readonly string[];
	toapisQualified?: readonly string[];
	offered?: readonly VerifiedOptions[];
	contract?: readonly VerifiedOptions[];
	/** The ToAPIs pages whose key verdicts settle their keys (G10a). */
	pages?: readonly ToapisPage[];
	/** ToAPIs' typed text-to-image rows (G10a); its other keys stay untyped. */
	toapis?: readonly DerivedRow[];
} = {}) {
	const derived = new Map(rows.map((row) => [`poyo ${row.model}`, row]));
	for (const row of toapis)
		for (const operation of row.operations) derived.set(`toapis ${row.model} ${operation}`, row);
	const pageOf = new Map(pages.flatMap((page) => page.models.map((model) => [model, page])));
	const items: CoverageItem[] = [];
	for (const key of expandKeys()) {
		const row =
			key.provider === "toapis"
				? derived.get(`toapis ${key.model} ${key.operation}`)
				: derived.get(`poyo ${key.model}`);
		const slice = assignment(key, row?.d4.d4);
		const page = key.provider === "toapis" ? pageOf.get(key.model) : undefined;
		const verdict = page && !key.verified && verdictItem(key, slice, page);
		if (verdict) {
			items.push(verdict);
			continue;
		}
		const eligible = key.verified ? undefined : contract.find((entry) => sameKey(entry.key, key));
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
		if (withoutPath)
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
			const reasons = row ? keyReasons(row, key.operation) : [];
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
		if (row) {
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
			for (const option of row.options.filter(({ field }) => !excluded.has(field))) {
				const made = optionObligations(key, row, option, choices, slice, covered).filter(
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
				items.push(...cellItems(key, slice, celled));
				const named = [...celled.offered, ...celled.held.map((held) => held.cell)];
				for (const { cell } of frameCells(row, key.operation).cells)
					if (!named.some((other) => sameCell(celled.fields, other, cell)))
						items.push(
							...cellItems(key, slice, {
								...celled,
								held: [{ cell, state: "pending", reason: "not offered by the composer" }],
							}),
						);
			}
		} else if (key.verified)
			items.push({
				...key,
				slice,
				option: "*",
				state: "pending",
				reason: "page options not yet typed in a descriptor",
			});
	}
	return { items, ...tally(items) };
}

/** The five tag-blocking buckets. Each item counts once, in the first bucket it meets. */
export function tally(items: readonly CoverageItem[]) {
	const blocking = {
		envelope: 0,
		pending: 0,
		withoutPath: 0,
		unsupportedWithoutEvidence: 0,
		unknownWithoutQuestion: 0,
	};
	for (const item of items) {
		if (item.state === "verified" || item.state === "contract-covered") continue;
		if (item.state === "unsupported") {
			if (!item.evidence) blocking.unsupportedWithoutEvidence++;
		} else if (item.state === "unknown") {
			if (item.question === undefined) blocking.unknownWithoutQuestion++;
			else blocking.withoutPath++;
		} else if (item.envelope) blocking.envelope++;
		else blocking.pending++;
	}
	const total = Object.values(blocking).reduce((a, b) => a + b, 0);
	return { blocking, tagBlocking: total };
}

/** Order by UTF-16 code unit, independent of the host's locale. */
export const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const count = (items: readonly CoverageItem[], test: (item: CoverageItem) => boolean) =>
	items.filter(test).length;

export function summary(items: readonly CoverageItem[]) {
	const keys = items.filter((item) => item.option === undefined);
	const options = items.filter((item) => item.option !== undefined && item.option !== "*");
	const placeholders = items.filter((item) => item.option === "*");
	const byProvider = (provider: Provider) => keys.filter((key) => key.provider === provider);
	const verified = (list: CoverageItem[]) => count(list, ({ state }) => state === "verified");
	const engine = count(keys, (key) => /^G\d/.test(key.slice));
	const phase3 = count(keys, (key) => key.slice.startsWith("P3"));
	const questions = count(keys, (key) => key.slice.startsWith("Q"));
	const { blocking, tagBlocking } = tally(items);
	const states = (list: CoverageItem[]) =>
		coverageStates
			.map((state) => `${state} ${count(list, (item) => item.state === state)}`)
			.join(", ");
	return [
		`Expanded keys: ${keys.length}, of which Poyo.ai ${byProvider("poyo").length} (${verified(byProvider("poyo"))} verified) and ToAPIs ${byProvider("toapis").length} (${verified(byProvider("toapis"))} verified). Engine slices hold ${engine}, Phase 3 ${phase3} and evidence questions ${questions}. A route alias adds no key: Midjourney \`imagine\` counts once, on its primary route. \`catalog:coverage\` names each pending key's reason.`,
		"",
		`Keys: ${states(keys)}. Option obligations of the derived Poyo.ai rows and the typed ToAPIs rows: ${options.length} (Poyo.ai ${count(options, (item) => item.provider === "poyo")}, ToAPIs ${count(options, (item) => item.provider === "toapis")}); ${states(options)}. Fixed values (the D4 \`false\`, a pinned \`n: 1\`, a fixed sentinel) add none.`,
		"",
		`The ${placeholders.length} verified ToAPIs operations each add one placeholder item until their page descriptors type their options (G10a, G11a). Each is pending and counts as tag-blocking.`,
		"",
		`**Tag-blocking count: ${tagBlocking}.** Pending pairs and options ${blocking.pending}; documented values a Siluet envelope excludes ${blocking.envelope}; options or pairs without a covered path, each with its question, ${blocking.withoutPath}; provider-unsupported pairs without evidence ${blocking.unsupportedWithoutEvidence}; unknown pairs or options without a question ${blocking.unknownWithoutQuestion}.`,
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

const providerNames = { poyo: "Poyo.ai", toapis: "ToAPIs" };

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

/** Each key a provider's own page shows it does not support, with that evidence (S:418). */
function unsupportedPairs(items: readonly CoverageItem[]) {
	const pairs = items.filter((item) => item.option === undefined && item.state === "unsupported");
	return [
		"| Provider | ID | Operation | Evidence |",
		"| --- | --- | --- | --- |",
		...pairs.map(
			(item) =>
				`| ${providerNames[item.provider]} | \`${item.model}\` | \`${item.operation}\` | ${(item.evidence ?? "none").replaceAll("|", "\\|")} |`,
		),
	].join("\n");
}

export const inventoryPath = new URL("../../docs/catalog-engine-inventory.md", import.meta.url);

/** The inventory with each generated section replaced by its current output. */
export function renderInventory(current: string, items = coverage().items) {
	const sections: Record<string, string> = {
		summary: summary(items),
		operations: operationsTable(items),
		"option-gaps": optionGaps(items),
		"prompt-limits": promptLimits(items),
		"disputed-combinations": disputedCombinations(items),
		"unsupported-pairs": unsupportedPairs(items),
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
	console.log(summary(result.items));
	console.table({ poyo: catalogCoverage("poyo"), toapis: catalogCoverage("toapis") });
	if (process.argv.includes("--write")) {
		const current = readFileSync(inventoryPath, "utf8");
		writeFileSync(inventoryPath, renderInventory(current, result.items));
	}
}
