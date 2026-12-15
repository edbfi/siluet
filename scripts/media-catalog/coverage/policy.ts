import type { Key } from "../assignment";
import type { DerivedRow } from "../derive";
import { poyoCoverage } from "../providers/poyo/coverage";
import { toapisCoverage } from "../providers/toapis/coverage";
import type { Provider } from "./keys";

type CoveragePolicy = {
	name: string;
	manyReferencesSlice: string;
	imageClasses(rows: readonly DerivedRow[]): readonly string[];
	videoClasses(): readonly string[];
	localKinds: Record<"image" | "video", readonly string[]>;
	indexRows(rows: readonly DerivedRow[]): (key: Key) => DerivedRow | undefined;
};

export const policies: Record<Provider, CoveragePolicy> = {
	poyo: poyoCoverage,
	toapis: toapisCoverage,
};
// Reports follow policy order even if the source ledger changes its key order.
export const providerOrder = Object.keys(policies) as Provider[];
export const manyReferencesReason = (policy: CoveragePolicy) =>
	`${policy.manyReferencesSlice}: more than 10 references`;

export function policyFor<T>(provider: Provider, registry: Record<Provider, T>) {
	if (!Object.hasOwn(registry, provider)) throw new Error(`No coverage policy for ${provider}.`);
	return registry[provider];
}

export function coverageSource(
	provider: Provider,
	rows: readonly DerivedRow[],
	qualified?: readonly string[],
) {
	const policy = policies[provider];
	return {
		name: policy.name,
		localKinds: policy.localKinds,
		rowFor: policy.indexRows(rows),
		image: qualified ?? policy.imageClasses(rows),
		video: policy.videoClasses(),
	};
}
