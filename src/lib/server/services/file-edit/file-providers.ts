import type { ProviderId } from "../../../shared/providers/connections";
import {
	nextPoyoUploadStart,
	recordPoyoUploadStart,
	undoPoyoUploadStart,
} from "../../db/poyo-upload-window";
import { poyoFileEdit } from "../../providers/poyo/file-edit";
import { toapisFileEdit } from "../../providers/toapis/file-edit";

// Bind the rolling window here. The provider adapter never touches installation storage.
const poyoWindow = {
	next: nextPoyoUploadStart,
	record: recordPoyoUploadStart,
	undo: undoPoyoUploadStart,
};

export const fileProviders = {
	poyo: { ...poyoFileEdit, uploadWindow: poyoWindow },
	toapis: { ...toapisFileEdit, uploadWindow: null },
} as const satisfies {
	[P in ProviderId]: {
		readonly provider: P;
		readonly uploadWindow: typeof poyoWindow | null;
	};
};
