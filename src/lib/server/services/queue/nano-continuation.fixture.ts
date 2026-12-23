import { toapisQueueRows } from "../../../../../scripts/media-catalog/toapis-derive";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { parseDerivedRequest } from "./derived";
import { nanoHarness } from "./toapis-nano.fixture";

export async function completedNano() {
	const model = "gemini-nano-banana-2.1-official";
	const h = await nanoHarness(model);
	try {
		const row = toapisQueueRows().find(
			({ key }) => key.model === model && key.operation === "text-to-image",
		);
		if (!row) throw new Error("Missing Nano offer");
		const draft = createDerivedDraft(row, "A turquoise kite");
		const input = { operationKey: row.key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
		const live = parseDerivedRequest(input);
		if (!live) throw new Error("Invalid Nano offer");
		const queue = await h.queue();
		const review = await queue.review(h.scope.owner, live);
		if (!("token" in review)) throw new Error("Missing Nano Review");
		const click = parseDerivedRequest(
			{ ...input, token: review.token, acceptUnknown: true },
			"submit",
		);
		if (!click) throw new Error("Missing Nano acceptance");
		const claim = await queue.submit(h.scope.owner, click);
		if (!("jobId" in claim)) throw new Error("Missing Nano claim");
		await h.finish(claim.jobId);
		return { h, live, parent: claim.jobId };
	} catch (e) {
		await h.close();
		throw e;
	}
}
