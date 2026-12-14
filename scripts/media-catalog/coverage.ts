// bun run catalog:coverage: expands every documented ledger key and every creator option of
// the derived Poyo.ai rows, gives each exactly one state, and counts the tag-blocking operations,
// classes and kinds on top of those states (docs-first rule).
// `--write` regenerates the generated sections of docs/catalog-engine-inventory.md.

import { readFileSync, writeFileSync } from "node:fs";
import { retiredPoyoVideoPages } from "../../src/lib/server/providers/poyo/retired-video";
import {
	type KlingOperationEvidence,
	klingOperationEvidence,
} from "../../src/lib/server/providers/toapis/kling-operation-evidence";
import { retiredVideoPages } from "../../src/lib/server/providers/toapis/retired-video";
import type { PageEvidence } from "../../src/lib/shared/media-catalog/page-evidence";
import { toapisPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { inventorySections, summary } from "./coverage/inventory";
import { tally } from "./coverage/items";
import { catalogCoverage, expandKeys, type Provider } from "./coverage/keys";
import { contractOptions, operationObligations } from "./coverage/obligations";
import { operationCoverage } from "./coverage/operations";
import { coverageSource, policyFor } from "./coverage/policy";
import { classifyTags } from "./coverage/tags";
import { type DerivedRow, deriveRows } from "./derive";
import { operationAliases, validateKlingEvidence } from "./providers/toapis/kling-coverage";
import { toapisRows } from "./toapis-derive";
import { toapisVideoCoverageRows } from "./toapis-video-coverage";
import { type VerifiedOptions, verifiedOptions } from "./verified";

export { assignment, type Key, sameKey } from "./assignment";
export { cellItems, cellKind } from "./coverage/cells";
export { inputObligations } from "./coverage/inputs";
export { summary } from "./coverage/inventory";
export {
	type CoverageItem,
	type CoverageState,
	coverageStates,
	elementsFamily,
	type ListedGap,
	listedCategories,
	type TagItem,
	type TagKind,
	tagKinds,
	tally,
	untestedClasses,
} from "./coverage/items";
export { byCodeUnit, catalogCoverage, expandKeys, keyReasons, primaryRoute } from "./coverage/keys";
export { contractOptions } from "./coverage/obligations";
export { retiredPageFor } from "./coverage/operations";
export { offerGap } from "./coverage/option-domains";
export { optionObligations } from "./coverage/options";
export { type ItemKind, itemKind } from "./coverage/tags";
export { poyoFrameAdmissions } from "./providers/poyo/happywan-coverage";
export { framesWithReferences, poyoLinkOnlyVideoReferences } from "./providers/poyo/inputs";
export { toapisFrameAdmissions } from "./providers/toapis/frame-admissions";

export function coverage({
	rows = deriveRows(),
	offered = verifiedOptions(rows),
	contract = contractOptions(rows),
	qualified,
	toapisQualified,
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
	pages?: readonly PageEvidence[];
	/** The ToAPIs video pages whose retired IDs' keys are provider unsupported (G11a). */
	retired?: readonly PageEvidence[];
	/** The Poyo.ai docs pages whose retired IDs' keys are provider unsupported. */
	retiredPoyo?: readonly PageEvidence[];
	/** Typed ToAPIs image and video operations. */
	toapis?: readonly DerivedRow[];
} = {}) {
	validateKlingEvidence(klingEvidence);
	const sources = {
		poyo: coverageSource("poyo", rows, qualified),
		toapis: coverageSource("toapis", toapis, toapisQualified),
	} satisfies Record<Provider, ReturnType<typeof coverageSource>>;
	const pageOf = new Map(
		[...pages, ...retired].flatMap((page) => page.models.map((model) => [model, page])),
	);
	const poyoPageOf = new Map(
		retiredPoyo.flatMap((page) => page.models.map((model) => [model, page])),
	);
	const evidence = { toapis: pageOf, poyo: poyoPageOf };
	const keys = expandKeys();
	const aliases = operationAliases(keys, klingEvidence);
	const operations = keys.map((expanded) => {
		const source = policyFor(expanded.provider, sources);
		const operation = operationCoverage(
			expanded,
			source.rowFor(expanded),
			evidence,
			klingEvidence,
			contract,
		);
		return operationObligations(operation, offered, source.image);
	});
	const items = operations.flatMap((operation) => operation.items);
	const { tag, listed } = classifyTags(operations, sources);
	return { items, tag, listed, aliases, ...tally(tag) };
}

export const inventoryPath = new URL("../../docs/catalog-engine-inventory.md", import.meta.url);

/** The inventory with each generated section replaced by its current output. */
export function renderInventory(current: string, result = coverage()) {
	const sections = inventorySections(result);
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
