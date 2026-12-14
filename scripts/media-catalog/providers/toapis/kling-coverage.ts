import {
	assertKlingInventoryPins,
	type KlingOperationEvidence,
	klingEvidenceSetProblems,
} from "../../../../src/lib/server/providers/toapis/kling-operation-evidence";
import { type Key, sameKey } from "../../assignment";
import type { CoverageItem } from "../../coverage/items";
import type { expandKeys } from "../../coverage/keys";

export function validateKlingEvidence(klingEvidence: readonly KlingOperationEvidence[]) {
	assertKlingInventoryPins();
	const evidenceProblems = klingEvidenceSetProblems(klingEvidence);
	if (evidenceProblems.length)
		throw new Error(evidenceProblems.map(({ detail }) => detail).join("; "));
}

export function evidenceText({ source, excerpts }: KlingOperationEvidence) {
	return [
		`${source.url} (sha256 ${source.sha256}), observed ${source.observedOn}`,
		...excerpts.map(({ line, quote }) => `line ${line}: "${quote}"`),
	].join("; ");
}

export function klingVerdictItem(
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
export function operationAliases(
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
