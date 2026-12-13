import type { ProviderId } from "../../../shared/providers/connections";
import type { UploadOutcome } from "../../providers/file-upload";

type Deadline = Pick<Extract<UploadOutcome, { kind: "ready" }>, "expiresAt" | "invalidExpiry">;

/** Expiry policy only. The operation must still accept the receipt in each assigned slot. */
export function receiptUse(provider: ProviderId, receipt: Deadline, now: number) {
	const { expiresAt, invalidExpiry } = receipt;
	if (expiresAt !== undefined && Number.isFinite(expiresAt))
		return now >= expiresAt ? "expired" : "reusable";
	// ToAPIs allows repeated use and gives no minimum lifetime. Do not invent a local deadline.
	return provider === "toapis" && !invalidExpiry && expiresAt === undefined
		? "reusable"
		: "first-use-only";
}
