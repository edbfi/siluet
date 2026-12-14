import type { ProviderId } from "../../../shared/providers/connections";
import type { UploadFile } from "../../providers/file-upload";
import { poyoFileEdit } from "../../providers/poyo/file-edit";
import { toapisFileEdit } from "../../providers/toapis/file-edit";

export const fileProviders = {
	poyo: poyoFileEdit,
	toapis: toapisFileEdit,
} as const satisfies { [P in ProviderId]: { readonly provider: P } };

export function uploadEndpoint(provider: ProviderId, mime: UploadFile["mime"]) {
	return fileProviders[provider].uploadEndpoint(mime);
}
