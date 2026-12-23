import type { StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
import { legacyToapisOrigin } from "../../../shared/providers/toapis-origin";
import type { DispatchSlot, FileRequest } from "./request";

type Mac = (...parts: unknown[]) => string;
const stageFields = ({
	draft,
	generation,
	handle,
	digest,
	mime,
	transform,
	size,
	deadline,
}: StagedMediaDescriptor) => ({
	draft,
	...(generation !== undefined && { generation }),
	handle,
	digest,
	mime,
	transform,
	size,
	deadline,
});
/** Each ordered slot as signed: its exact trimmed URL, or its stage with its own draft. */
export const signedSlots = (slots: readonly DispatchSlot[]) =>
	slots.map((slot) => (slot.kind === "url" ? slot.url : stageFields(slot.stage)));

/**
 * The durable binding of an accepted file Review, matched by an identical replay. The
 * token's prefix picks it: `file3.` signs every ordered slot; `file2.` is R1b's single-file
 * binding over its exact inputs, used only to replay a job R1b claimed.
 */
export function acceptedFileBinding(
	mac: Mac,
	owner: string,
	token: string,
	live: FileRequest,
	replay?: "legacy-toapis",
) {
	// Only durable file2/file3 replay needs the original full submit URL.
	const request =
		replay === "legacy-toapis"
			? { ...live.request, url: `${legacyToapisOrigin}/v1/images/generations` }
			: live.request;
	if (token.startsWith("file2.")) {
		const [file] = live.files;
		return mac(
			"file-accepted-owner-v2",
			owner,
			token,
			stageFields(file.stage),
			live.draft,
			request,
			1,
			0,
			live.acceptUnknown,
		);
	}
	return mac(
		"file-accepted-owner-v3",
		owner,
		token,
		signedSlots(live.slots),
		live.draft,
		request,
		1,
		0,
		live.acceptUnknown,
	);
}

/**
 * The durable binding of an accepted derived file Review: what a submit carries, never the
 * request the current row builds, so a claimed job replays after a re-pin removes its row. With
 * the closed-absent acknowledgement it is `derived-file-accepted-d4-v1`, so a claim bound before
 * G6 replays unchanged. A frame request with local frames (G8c) binds the same way; its token's
 * own prefix keeps the binding apart.
 */
export function derivedFileBinding(
	mac: Mac,
	owner: string,
	token: string,
	live: {
		readonly slots: readonly DispatchSlot[];
		readonly acceptUnknown: boolean;
		readonly key: unknown;
		readonly continues?: string;
		readonly draft: unknown;
		readonly acknowledgeD4?: boolean;
	},
) {
	const signed = [
		owner,
		token,
		signedSlots(live.slots),
		live.key,
		live.draft,
		...(live.continues ? [live.continues] : []),
		1,
		0,
		live.acceptUnknown,
	] as const;
	return live.acknowledgeD4
		? mac("derived-file-accepted-d4-v1", ...signed, true)
		: mac("derived-file-accepted-v1", ...signed);
}

/**
 * R1b's first-use signature of a single-file Review. An unused R1b Review that still
 * verifies is `stale` after the upgrade, never a new claim.
 */
export function r1bReviewSignature(
	mac: Mac,
	id: string,
	terms: string,
	owner: string,
	session: string,
	live: FileRequest,
) {
	const [file] = live.files;
	return mac(
		"file-review-v2",
		id,
		terms,
		owner,
		session,
		file.stage.draft,
		stageFields(file.stage),
		live.draft,
		live.request,
		1,
		0,
	);
}
