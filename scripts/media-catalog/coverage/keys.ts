import ledger from "../../../docs/media-catalog.v1.json";
import type { Key } from "../assignment";
import type { DerivedRow } from "../derive";
import { firstHold, holds } from "../holds";

export type Provider = keyof typeof ledger.providers;
export type Row = (typeof ledger.providers)[Provider]["rows"][number];
const ledgerProviders = Object.keys(ledger.providers) as Provider[];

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

/** Every documented (provider, exact ID, primary route, operation). */
export function expandKeys(): (Key & { verified: boolean })[] {
	return ledgerProviders.flatMap((provider) =>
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

/** Each documented row's media, by provider, exact ID and route. */
const rowMedia = new Map(
	ledgerProviders.flatMap((provider) =>
		(ledger.providers[provider].rows as Row[]).flatMap((row) =>
			row.ids.map((model) => [`${provider} ${model} ${row.route}`, row.media] as const),
		),
	),
);

/** Use the ledger's media even when the key has no derived row. */
export function mediaOf(key: Key) {
	const media = rowMedia.get(`${key.provider} ${key.model} ${key.route}`);
	if (media !== "image" && media !== "video") throw new Error(`Unknown media for ${key.model}.`);
	return media;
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

/** Order by UTF-16 code unit, independent of the host's locale. */
export const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
