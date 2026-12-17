import ledger from "../../../docs/media-catalog.v1.json";
import { poyoFrameAdmissions } from "../providers/poyo/happywan-coverage";
import { poyoLinkOnlyVideoReferences } from "../providers/poyo/inputs";
import { toapisFrameAdmissions } from "../providers/toapis/frame-admissions";
import { evidenceText, type operationAliases } from "../providers/toapis/kling-coverage";
import { toapisQuoteLinks } from "../providers/toapis/page-paths";
import { referenceFormats } from "../reference-formats";
import {
	type CoverageItem,
	coverageStates,
	type ListedGap,
	listedCategories,
	type TagItem,
	tally,
} from "./items";
import { byCodeUnit, type Provider, type Row } from "./keys";
import { policies, providerOrder } from "./policy";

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
	const operations = new Set<string>();
	for (const { kind, key } of tag) {
		if (key && (kind === "A" || kind === "C" || kind === "D"))
			operations.add(JSON.stringify([key.provider, key.model, key.route, key.operation]));
	}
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
		`**Tag-blocking count: ${tagBlocking}.** A, C and D affect ${operations.size} distinct operations. A single operation can count under both C and D. Blocking operations (A) ${blocking.A}; untested classes (B) ${blocking.B}; local-file kinds (B-local) ${blocking["B-local"]}; operations that can queue with an incomplete composer (C) ${blocking.C}; operations that can queue with output Gallery cannot save yet (D) ${blocking.D}; items a guard catches (E) ${blocking.E}.`,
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
			providerOrder.indexOf(a.provider) - providerOrder.indexOf(b.provider) ||
			b.keys - a.keys ||
			byCodeUnit(a.operation, b.operation),
	);
	return [
		"| Assigned to | Provider | Operation | Keys | Verified |",
		"| --- | --- | --- | ---: | ---: |",
		...ordered.map(
			(row) =>
				`| ${row.reason} | ${policies[row.provider].name} | \`${row.operation}\` | ${row.keys} | ${row.verified || ""} |`,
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
		return `${policies[provider as Provider].name} \`${model}\``;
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
		const id = `${policies[item.provider].name}\n${envelope}\n${item.option}`;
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
					`| ${policies[key.provider].name} | \`${key.model}\` | \`${key.operation}\` | ${reason.replaceAll("|", "\\|")} |`,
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
		...pairs.map((item) => {
			const evidence = item.evidence ?? "none";
			const display = item.provider === "toapis" ? toapisQuoteLinks(evidence) : evidence;
			return `| ${policies[item.provider].name} | \`${item.model}\` | \`${item.operation}\` | ${item.reason.replaceAll("|", "\\|")} | ${display.replaceAll("|", "\\|")} |`;
		}),
		"",
		"## Operation aliases",
		"",
		"Each alias records a documented input form under the inventory key for its canonical operation.",
		"",
		"| Provider | ID | Route | Alias | Canonical operation | Evidence |",
		"| --- | --- | --- | --- | --- | --- |",
		...aliases.map(
			(record) =>
				`| ${policies[record.key.provider].name} | \`${record.key.model}\` | \`${record.key.route}\` | \`${record.key.operation}\` | ${policies[record.target.provider].name} \`${record.target.model}\` \`${record.target.route}\` \`${record.target.operation}\` | ${evidenceText(record).replaceAll("|", "\\|")} |`,
		),
	].join("\n");
}

export function inventorySections(
	result: Parameters<typeof summary>[0] & { aliases: ReturnType<typeof operationAliases> },
): Record<string, string> {
	const { items, aliases, listed } = result;
	return {
		summary: summary(result),
		operations: operationsTable(items),
		"reference-formats": referenceFormats(items),
		"toapis-frame-admissions": frameAdmissionsTable(toapisFrameAdmissions(items)),
		"poyo-frame-admissions": frameAdmissionsTable(poyoFrameAdmissions(items)),
		"option-gaps": optionGaps(items),
		"prompt-limits": promptLimits(items),
		"disputed-combinations": disputedCombinations(items),
		"value-gaps": valueGaps(listed),
		"unsupported-pairs": unsupportedPairs(items, aliases),
		"link-only-video-references": poyoLinkOnlyVideoReferences(items)
			.map((model) => `- \`${model}\``)
			.join("\n"),
	};
}

function frameAdmissionsTable(
	rows: ReturnType<typeof toapisFrameAdmissions> | ReturnType<typeof poyoFrameAdmissions>,
) {
	return [
		"| Model | Route | Operation | Slot | Public link | Local file |",
		"| --- | --- | --- | --- | --- | --- |",
		...rows.map(
			({ model, route, operation, slot, links, files }) =>
				`| \`${model}\` | \`${route}\` | \`${operation}\` | ${slot === "start" ? "Starting frame" : "Ending frame"} | ${links} | ${files} |`,
		),
	].join("\n");
}
