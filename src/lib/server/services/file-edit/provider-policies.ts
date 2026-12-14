import type { ProviderId } from "../../../shared/providers/connections";
import type { UploadPolicy } from "../../providers/file-upload";
import { poyoUploadPolicy } from "../../providers/poyo/upload";
import { toapisUploadPolicy } from "../../providers/toapis/upload";

// Receipt checks and retry decisions need no transport or installation state.
export const uploadPolicies = {
	poyo: poyoUploadPolicy,
	toapis: toapisUploadPolicy,
} satisfies Record<ProviderId, UploadPolicy>;
