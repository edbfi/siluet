import type { ProviderId } from "../../../shared/providers/connections";
import type { UploadOutcome } from "../../providers/file-upload";
import { fileProviders } from "./file-providers";

type Deadline = Pick<Extract<UploadOutcome, { kind: "ready" }>, "expiresAt" | "invalidExpiry">;

/** Expiry policy only. The operation must still accept the receipt in each assigned slot. */
export function receiptUse(provider: ProviderId, receipt: Deadline, now: number) {
	const { expiresAt, invalidExpiry } = receipt;
	if (expiresAt !== undefined && Number.isFinite(expiresAt))
		return now >= expiresAt ? "expired" : "reusable";
	return fileProviders[provider].uploadPolicy.reuseWithoutExpiry &&
		!invalidExpiry &&
		expiresAt === undefined
		? "reusable"
		: "first-use-only";
}
