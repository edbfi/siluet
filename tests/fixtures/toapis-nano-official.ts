import { toapisContractRow } from "../../scripts/media-catalog/toapis-derive";
import { imageQueueRowFor } from "../../src/lib/shared/media-catalog/image-queue-row";
import { geminiNanoBanana3OfficialPage as page } from "../../src/lib/shared/media-catalog/toapis/gemini-nano-banana-3-official";

/** The December 12 text offer, before the origin hold. Never part of the current projection. */
export function priorOfficialText() {
	const row = toapisContractRow(page, "gemini-nano-banana-3-official");
	const composer = imageQueueRowFor([row], row.key);
	if (!composer) throw new Error("Missing historical Official text row.");
	return composer;
}
